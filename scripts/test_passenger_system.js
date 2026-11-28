/**
 * Test Suite: TAXIPRO — FASE 7
 * MÓDULO COMPLETO DEL PASAJERO
 * 
 * Comprehensive Verification of:
 * - Passenger authentication and profile management
 * - Strict RBAC (403 on admin/dispatch endpoints)
 * - Cross-passenger isolation & privacy
 * - Authoritative fare estimation & manipulation rejection
 * - Immediate ride creation and dispatch queue integration
 * - Driver assignment, live tracking & status state machine
 * - Cancellation rules (allowed when pending/assigned, rejected when in_progress/completed)
 * - Scheduled reservations lifecycle
 * - Sanitization (no platformFee/driverEarnings exposed)
 * - Socket.io real-time notifications
 * - Platform & client directory integrity
 */

const { io } = require('socket.io-client');
const fareEngine = require('../server/utils/fareEngine');
const commissionEngine = require('../server/utils/commissionEngine');

const BASE_URL = 'http://localhost:3000';
let passToken1 = null;
let passToken2 = null;
let adminToken = null;
let driverToken = null;

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    testsPassed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    testsFailed++;
  }
}

async function api(path, options = {}, token = null) {
  const headers = options.headers || {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, body: json };
}

async function runTests() {
  console.log('====================================================');
  console.log('🚀 INICIANDO SUITE DE PRUEBAS: FASE 7 - PASAJERO');
  console.log('====================================================\n');

  let adminSocket = null;
  let driverSocket = null;
  let pSocket = null;

  try {
    // 1. Setup Tokens
    const tAdmin = await api('/api/auth/demo-token?role=admin&uid=admin_test_p7');
    adminToken = tAdmin.body.token;

    const testDriverId = `drv_p7_${Date.now()}`;
    const tDriver = await api(`/api/auth/demo-token?role=driver&uid=${testDriverId}`);
    driverToken = tDriver.body.token;

    const tPass1 = await api('/api/auth/demo-token?role=passenger&uid=passenger_test_1');
    passToken1 = tPass1.body.token;

    // Custom second passenger token for cross-passenger isolation test
    const tPass2 = await api('/api/auth/demo-token?role=passenger&uid=passenger_test_2');
    passToken2 = tPass2.body.token;

    console.log('--- GRUPO 1: AUTENTICACIÓN Y PERFIL DE PASAJERO ---');

    // Test 1: Passenger Auth Token Verification
    assert(passToken1 && passToken1.length > 20, 'Test 1: Generación válida de token JWT con rol passenger');

    // Test 2: Profile Retrieval
    const pProfile = await api('/api/passenger/profile', {}, passToken1);
    assert(
      pProfile.status === 200 && pProfile.body.role === 'passenger',
      `Test 2: GET /api/passenger/profile devuelve datos válidos de pasajero (uid=${pProfile.body.uid})`
    );

    // Test 3: Profile Update
    const updatedName = 'Carlos Mendoza Pasajero';
    const updatedPhone = '7875559090';
    const pUpdate = await api(
      '/api/passenger/profile',
      {
        method: 'PUT',
        body: JSON.stringify({ name: updatedName, phone: updatedPhone, email: 'carlos.m@example.com' }),
      },
      passToken1
    );
    assert(
      pUpdate.status === 200 && pUpdate.body.passenger && pUpdate.body.passenger.name === updatedName,
      'Test 3: PUT /api/passenger/profile actualiza correctamente nombre y teléfono del pasajero'
    );

    // Test 4: Passenger RBAC - 403 Forbidden on Admin Routes
    const adminCheck1 = await api('/api/admin/users', {}, passToken1);
    const adminCheck2 = await api('/api/admin/config', {}, passToken1);
    const adminCheck3 = await api('/api/reports/summary', {}, passToken1);
    assert(
      adminCheck1.status === 403 && adminCheck2.status === 403 && adminCheck3.status === 403,
      'Test 4: RBAC estricto: Pasajero recibe HTTP 403 en endpoints administrativos (/admin/users, /admin/config, /reports/summary)'
    );

    // Test 5: Profile Data Isolation
    const pProfileCheck = await api('/api/passenger/profile', {}, passToken1);
    assert(
      pProfileCheck.body.name === updatedName,
      'Test 5: Persistencia y coherencia del perfil del pasajero autenticado'
    );

    console.log('\n--- GRUPO 2: MOTOR DE TARIFAS Y PREVENCIÓN DE MANIPULACIÓN ---');

    // Test 6: Authoritative Fare Estimation
    const estRes = await api('/api/passenger/estimate?pickupLat=18.4655&pickupLng=-66.1057&destLat=18.3985&destLng=-66.1557', {}, passToken1);
    assert(
      estRes.status === 200 && Number(estRes.body.fare) >= 8.00 && estRes.body.distanceKm > 0,
      `Test 6: GET /api/passenger/estimate calcula tarifa autoritativa ($${estRes.body.fare}, ${estRes.body.distanceKm} km)`
    );

    // Test 7: Minimum Fare Enforcement on Short Trips
    const shortEst = await api('/api/passenger/estimate?pickupLat=18.4655&pickupLng=-66.1057&destLat=18.4660&destLng=-66.1060', {}, passToken1);
    assert(
      shortEst.status === 200 && Number(shortEst.body.fare) === 8.00,
      'Test 7: Estimado para viaje corto respeta la tarifa mínima ($8.00)'
    );

    // Test 8: Client-Side Fare Tampering Rejection
    const tamperedPayload = {
      pickup: 'Plaza Las Americas',
      dropoff: 'Aeropuerto SJU',
      pickupLocation: { lat: 18.4235, lng: -66.0754 },
      dropoffLocation: { lat: 18.4394, lng: -66.0018 },
      fare: 1.00, // Intentional client-side tampering
      calculatedFare: 1.00,
      platformFee: 0.10,
      driverEarnings: 0.90,
      passengerName: 'Carlos Mendoza',
      passengerPhone: '7875559090',
    };
    const tamperedCreate = await api('/api/passenger/rides', { method: 'POST', body: JSON.stringify(tamperedPayload) }, passToken1);
    assert(
      tamperedCreate.status === 201 && Number(tamperedCreate.body.ride.fare) > 10.00,
      `Test 8: Backend ignora tarifa alterada por cliente ($1.00) y calcula autoritativamente ($${tamperedCreate.body.ride.fare})`
    );
    const createdRideId1 = tamperedCreate.body.ride.id;

    console.log('\n--- GRUPO 3: CREACIÓN Y FLUJO DE DISPATCH DE VIAJES ---');

    // Test 9: Immediate Ride enters Dispatch Queue
    assert(
      tamperedCreate.body.ride.status === 'pending' && tamperedCreate.body.ride.isScheduled === false,
      'Test 9: Viaje inmediato creado con estado "pending" y listo para asignación a la flota'
    );

    // Test 10: Economic Privacy Enforcement (No platformFee or driverEarnings in response)
    const rideObj = tamperedCreate.body.ride;
    assert(
      rideObj.platformFee === undefined && rideObj.driverEarnings === undefined && rideObj.commissionRate === undefined,
      'Test 10: Privacidad económica: Objeto ride retornado al pasajero NO expone platformFee, driverEarnings ni comisiones'
    );

    // Register approved driver for testing state transitions
    await api('/api/driver/register', {
      method: 'POST',
      body: JSON.stringify({
        driverId: testDriverId,
        name: 'Juan Pérez Conductor',
        phone: '7875551234',
        email: `juan_${Date.now()}@taxipro.test`,
        ssn: '123-45-6789',
        vehicle: { brand: 'Toyota', model: 'Prius Blanco', plate: 'TX-9988', year: 2023, vin: `1HGCR2F${Date.now()}` },
        vehiclePhotos: { front: 'https://b2.com/front.jpg', interior: 'https://b2.com/interior.jpg' },
        documents: {
          licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-12-31',
          insuranceUrl: 'https://b2.com/ins.pdf', insuranceExp: '2027-12-31',
          registrationUrl: 'https://b2.com/reg.pdf', registrationExp: '2027-12-31'
        }
      }),
    });
    await api(`/api/admin/drivers/${testDriverId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status: 'approved', observations: 'Aprobado para prueba Fase 7' }),
    }, adminToken);

    // Test 11: Real-Time Socket Connection for Passenger
    let socketConnected = false;
    pSocket = io(BASE_URL, {
      auth: { token: passToken1 },
      transports: ['websocket'],
      forceNew: true,
      timeout: 3000,
    });
    await new Promise((resolve) => {
      pSocket.on('connect', () => {
        socketConnected = true;
        pSocket.emit('register:passenger', { passengerId: pProfile.body.uid, phone: updatedPhone });
        resolve();
      });
      setTimeout(resolve, 2000);
    });
    assert(socketConnected, 'Test 11: Conexión WebSocket del pasajero exitosa y registro con register:passenger');

    // Setup Admin Socket & Driver Socket
    adminSocket = io(BASE_URL, {
      auth: { token: adminToken },
      transports: ['websocket'],
      forceNew: true,
      timeout: 3000,
    });
    driverSocket = io(BASE_URL, {
      auth: { token: driverToken },
      transports: ['websocket'],
      forceNew: true,
      timeout: 3000,
    });

    await Promise.all([
      new Promise((res) => adminSocket.on('connect', res)),
      new Promise((res) => driverSocket.on('connect', res)),
    ]);

    await new Promise((resolve) => {
      driverSocket.once('registered', resolve);
      driverSocket.emit('register:driver', {
        driverId: testDriverId,
        name: 'Juan Pérez Conductor',
        vehicle: 'Toyota Prius Blanco',
        plate: 'TX-9988'
      });
      setTimeout(resolve, 800);
    });

    // Test 12: Driver Assignment & Status Change to assigned
    const assignPromise = new Promise((resolve) => {
      pSocket.once('ride:update', (r) => {
        if (r.id === createdRideId1 && (r.status === 'assigned' || r.status === 'offered')) {
          resolve(r);
        }
      });
      setTimeout(resolve, 2000);
    });

    adminSocket.emit('ride:assign', { rideId: createdRideId1, driverId: testDriverId });
    const assignedRideEvent = await assignPromise;

    const passRideCheck = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken1);
    assert(
      passRideCheck.status === 200 &&
      (passRideCheck.body.status === 'assigned' || passRideCheck.body.status === 'offered'),
      'Test 12: Asignación de conductor actualiza estado del viaje a "assigned" / "offered"'
    );

    // Test 13: Passenger Views Driver Information
    assert(
      passRideCheck.body.driverName === 'Juan Pérez Conductor' ||
      (passRideCheck.body.assignedDriver && passRideCheck.body.assignedDriver.name === 'Juan Pérez Conductor'),
      'Test 13: Pasajero consulta detalle de viaje y visualiza nombre del conductor asignado'
    );

    // Driver accepts ride
    driverSocket.emit('ride:accept', { rideId: createdRideId1 });
    await new Promise((r) => setTimeout(r, 400));

    // Test 14: Driver Location Live GPS Event
    let locationReceived = false;
    pSocket.on('driver:location_update', (data) => {
      if (data.driverId === testDriverId) {
        locationReceived = true;
      }
    });

    driverSocket.emit('driver:location', {
      lat: 18.424,
      lng: -66.074,
      heading: 90
    });
    await new Promise((r) => setTimeout(r, 600));
    assert(locationReceived, 'Test 14: Pasajero recibe evento WebSocket "driver:location_update" en tiempo real con lat/lng/heading');

    // Test 15: State Transition to 'arrived_at_pickup'
    driverSocket.emit('ride:arrived_at_pickup', { rideId: createdRideId1 });
    await new Promise((r) => setTimeout(r, 400));
    const arrivedRide = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken1);
    assert(
      arrivedRide.status === 200 && arrivedRide.body.status === 'arrived_at_pickup',
      'Test 15: Conductor notifica llegada: estado cambia a "arrived_at_pickup"'
    );

    // Test 16: State Transition to 'in_progress'
    driverSocket.emit('ride:picked_up', { rideId: createdRideId1 });
    await new Promise((r) => setTimeout(r, 400));
    const inProgressRide = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken1);
    assert(
      inProgressRide.status === 200 && inProgressRide.body.status === 'in_progress',
      'Test 16: Inicio de viaje: estado cambia a "in_progress"'
    );

    // Test 17: Invalid Cancellation Rejection (Cannot cancel when in_progress)
    const cancelInProgress = await api(
      `/api/passenger/rides/${createdRideId1}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason: 'Quiero cancelar ahora' }) },
      passToken1
    );
    assert(
      cancelInProgress.status === 400 && cancelInProgress.body.error.includes('en curso'),
      'Test 17: Regla de cancelación: Pasajero NO puede cancelar un viaje "in_progress" (HTTP 400 rechazado)'
    );

    // Test 18: Trip Completion
    driverSocket.emit('ride:complete', { rideId: createdRideId1 });
    await new Promise((r) => setTimeout(r, 500));
    const completedRide = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken1);
    assert(
      completedRide.status === 200 && completedRide.body.status === 'completed',
      'Test 18: Conductor completa el viaje exitosamente: estado "completed"'
    );

    // Test 19: Invalid Cancellation Rejection (Cannot cancel when completed)
    const cancelCompleted = await api(
      `/api/passenger/rides/${createdRideId1}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason: 'Cancelar terminado' }) },
      passToken1
    );
    assert(
      cancelCompleted.status === 400 && cancelCompleted.body.error.includes('completado'),
      'Test 19: Regla de cancelación: Pasajero NO puede cancelar un viaje "completed" (HTTP 400 rechazado)'
    );

    console.log('\n--- GRUPO 4: CANCELACIÓN VÁLIDA Y LIBERACIÓN DE CONDUCTOR ---');

    // Test 20: Create second ride to test valid cancellation while pending/assigned
    const rideToCancelRes = await api(
      '/api/passenger/rides',
      {
        method: 'POST',
        body: JSON.stringify({
          pickup: 'Condado Vanderbilt',
          dropoff: 'Old San Juan',
          pickupLocation: { lat: 18.457, lng: -66.077 },
          dropoffLocation: { lat: 18.466, lng: -66.116 },
        }),
      },
      passToken1
    );
    const rideToCancelId = rideToCancelRes.body.ride.id;

    // Assign driver to it
    adminSocket.emit('ride:assign', { rideId: rideToCancelId, driverId: testDriverId });
    await new Promise((r) => setTimeout(r, 400));

    // Cancel while assigned
    const validCancelRes = await api(
      `/api/passenger/rides/${rideToCancelId}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason: 'Cambio de planes' }) },
      passToken1
    );
    assert(
      validCancelRes.status === 200 &&
      validCancelRes.body.ride.status === 'cancelled',
      'Test 20: Cancelación válida: Pasajero cancela viaje asignado exitosamente (status=cancelled)'
    );

    console.log('\n--- GRUPO 5: HISTORIAL Y AISLAMIENTO DE DATOS ---');

    // Test 21: Passenger Ride History
    const historyRes = await api('/api/passenger/rides', {}, passToken1);
    assert(
      historyRes.status === 200 && Array.isArray(historyRes.body) && historyRes.body.length >= 2,
      `Test 21: GET /api/passenger/rides devuelve historial filtrado del pasajero (${historyRes.body.length} viajes)`
    );

    // Test 22: Historical Detail with Immutable Fare & Privacy
    const detailRes = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken1);
    assert(
      detailRes.status === 200 &&
      detailRes.body.fare !== undefined &&
      detailRes.body.platformFee === undefined &&
      detailRes.body.driverEarnings === undefined,
      'Test 22: Detalle histórico preserva tarifa original sin exponer platformFee ni driverEarnings'
    );

    // Test 23: Cross-Passenger Ride Detail Isolation (HTTP 403)
    const crossAccess = await api(`/api/passenger/rides/${createdRideId1}`, {}, passToken2);
    assert(
      crossAccess.status === 403,
      'Test 23: Seguridad y aislamiento: Pasajero 2 recibe HTTP 403 al intentar acceder al viaje del Pasajero 1'
    );

    console.log('\n--- GRUPO 6: RESERVAS PROGRAMADAS (SCHEDULED RIDES) ---');

    // Test 24: Create Scheduled Reservation
    const futureTime = new Date(Date.now() + 2 * 3600 * 1000).toISOString(); // 2 hours in future
    const schedCreate = await api(
      '/api/passenger/rides',
      {
        method: 'POST',
        body: JSON.stringify({
          pickup: 'Hotel Caribe Hilton',
          dropoff: 'Aeropuerto Isla Grande',
          pickupLocation: { lat: 18.463, lng: -66.084 },
          dropoffLocation: { lat: 18.456, lng: -66.098 },
          isScheduled: true,
          scheduledAt: futureTime,
          notes: 'Vuelo a Vieques a las 3 PM',
        }),
      },
      passToken1
    );
    assert(
      schedCreate.status === 201 &&
      schedCreate.body.ride.isScheduled === true &&
      schedCreate.body.ride.scheduledAt === futureTime,
      `Test 24: POST /api/passenger/rides agenda reserva futura exitosamente (${futureTime})`
    );
    const schedId = schedCreate.body.ride.id;

    // Test 25: List Reservations & Cancel Reservation
    const schedList = await api('/api/passenger/reservations', {}, passToken1);
    const hasSched = Array.isArray(schedList.body) && schedList.body.some((r) => r.id === schedId);

    const cancelSched = await api(
      `/api/passenger/rides/${schedId}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason: 'Vuelo reprogramado' }) },
      passToken1
    );
    assert(
      schedList.status === 200 && hasSched && cancelSched.status === 200 && cancelSched.body.ride.status === 'cancelled',
      'Test 25: Listado de reservas activas y cancelación exitosa de reserva programada'
    );

    console.log('\n--- GRUPO 7: INTEGRIDAD DE LA PLATAFORMA Y CLIENTES ---');

    // Test 26: Client Directory Linking & Platform Integrity
    const clientsRes = await api('/api/admin/clients', {}, adminToken);
    const linkedClient = Array.isArray(clientsRes.body) ? clientsRes.body.find((c) => c.phone && c.phone.includes('7875559090')) : null;
    assert(
      clientsRes.status === 200 && linkedClient !== null,
      `Test 26: Directorio de clientes sincronizado sin duplicación para el pasajero (${linkedClient ? linkedClient.name : 'N/A'})`
    );

    // Clean up sockets
    if (pSocket) pSocket.disconnect();
    if (adminSocket) adminSocket.disconnect();
    if (driverSocket) driverSocket.disconnect();

    console.log('\n====================================================');
    console.log(`📊 RESULTADOS: ${testsPassed} APROBADOS, ${testsFailed} FALLIDOS`);
    console.log('====================================================');

    if (testsFailed > 0) {
      process.exit(1);
    } else {
      process.exit(0);
    }
  } catch (error) {
    if (pSocket) pSocket.disconnect();
    if (adminSocket) adminSocket.disconnect();
    if (driverSocket) driverSocket.disconnect();
    console.error('Error fatal en ejecución de pruebas:', error);
    process.exit(1);
  }
}

runTests();
