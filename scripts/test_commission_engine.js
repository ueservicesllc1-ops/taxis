/**
 * TaxiPro - Suite de Pruebas: Motor de Comisión de Plataforma + Ganancia del Conductor (Fase 2)
 * Valida los 12 requerimientos especificados en la FASE 2.
 */

const io = require('socket.io-client');
const http = require('http');
const { createTestToken } = require('../test_auth_helper');
const commissionEngine = require('../server/utils/commissionEngine');
const fareEngine = require('../server/utils/fareEngine');

const SERVER_URL = 'http://localhost:3000';
let passedTests = 0;
let totalTests = 0;

function assertTest(num, name, condition, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`TEST ${num} — ${name}... ✅ PASÓ ${details ? `(${details})` : ''}`);
  } else {
    console.error(`TEST ${num} — ${name}... ❌ FALLÓ ${details ? `(${details})` : ''}`);
    process.exitCode = 1;
  }
}

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, SERVER_URL);
    const options = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: {
        'Content-Type': 'application/json'
      }
    };
    if (token) options.headers['Authorization'] = `Bearer ${token}`;

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        } catch (e) {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function run() {
  console.log('================================================================');
  console.log('🚕  SUITE DE PRUEBAS DEL MOTOR DE COMISIÓN (FASE 2)');
  console.log('================================================================\n');

  // TEST 1 — COMISIÓN BASE 35%
  // fare = $30, commission = 35% -> platformFee = $10.50, driverEarnings = $19.50
  const c1 = commissionEngine.calculateCommission({ fare: 30.00, commissionRate: 35.00 });
  assertTest(1, 'Cálculo de comisión estándar al 35% ($30 -> Fee: $10.50, Ganancia: $19.50)',
    c1.fare === 30.00 && c1.commissionRate === 35.00 && c1.platformFee === 10.50 && c1.driverEarnings === 19.50,
    `platformFee: $${c1.platformFee}, driverEarnings: $${c1.driverEarnings}`
  );

  // TEST 2 — COMISIÓN 0%
  // fare = $30, commission = 0% -> platformFee = $0, driverEarnings = $30
  const c2 = commissionEngine.calculateCommission({ fare: 30.00, commissionRate: 0 });
  assertTest(2, 'Comisión 0% permite que el conductor reciba el 100% de la tarifa',
    c2.fare === 30.00 && c2.commissionRate === 0 && c2.platformFee === 0.00 && c2.driverEarnings === 30.00,
    `platformFee: $${c2.platformFee}, driverEarnings: $${c2.driverEarnings}`
  );

  // TEST 3 — COMISIÓN 100%
  // fare = $30, commission = 100% -> platformFee = $30, driverEarnings = $0
  const c3 = commissionEngine.calculateCommission({ fare: 30.00, commissionRate: 100 });
  assertTest(3, 'Comisión 100% asigna toda la tarifa a la plataforma',
    c3.fare === 30.00 && c3.commissionRate === 100 && c3.platformFee === 30.00 && c3.driverEarnings === 0.00,
    `platformFee: $${c3.platformFee}, driverEarnings: $${c3.driverEarnings}`
  );

  // TEST 4 — PRECISIÓN MONETARIA Y REDONDEO DECIMAL
  // fare = $16.79, commission = 35%
  // 16.79 * 0.35 = 5.8765 -> $5.88
  // driverEarnings = 16.79 - 5.88 = $10.91 (suma exacta: $16.79)
  const c4 = commissionEngine.calculateCommission({ fare: 16.79, commissionRate: 35 });
  const sum4 = fareEngine.round2(c4.platformFee + c4.driverEarnings);
  assertTest(4, 'Valores normalizados a dos decimales sin discrepancia de centavos',
    c4.platformFee === 5.88 && c4.driverEarnings === 10.91 && sum4 === 16.79,
    `Fee: $${c4.platformFee}, Earnings: $${c4.driverEarnings}, Suma: $${sum4}`
  );

  // TEST 5 — TARIFA MÍNIMA
  // fare = $8, commission = 35% -> platformFee = $2.80, driverEarnings = $5.20
  const c5 = commissionEngine.calculateCommission({ fare: 8.00, commissionRate: 35 });
  assertTest(5, 'Comisión sobre tarifa mínima oficial ($8.00 -> Fee: $2.80, Earnings: $5.20)',
    c5.fare === 8.00 && c5.platformFee === 2.80 && c5.driverEarnings === 5.20,
    `Fee: $${c5.platformFee}, Earnings: $${c5.driverEarnings}`
  );

  // TEST 6 — TARIFA MANUAL
  // calculatedFare = $28.00, manualFare = $30.00 -> finalFare = $30.00
  // La comisión debe calcularse sobre finalFare ($30.00), produciendo Fee: $10.50 y Earnings: $19.50
  const manualFinalFare = 30.00;
  const c6 = commissionEngine.calculateCommission({ fare: manualFinalFare });
  assertTest(6, 'Tarifa manual autorizada calcula comisión sobre la tarifa final efectiva ($30.00)',
    c6.fare === 30.00 && c6.platformFee === 10.50 && c6.driverEarnings === 19.50,
    `Base final: $${c6.fare}, Fee: $${c6.platformFee}, Earnings: $${c6.driverEarnings}`
  );

  // Conectar sockets para validación de integración en tiempo real
  const dispatcherToken = createTestToken({
    uid: 'disp_comm_f2',
    email: 'dispatcher.comm@taxipro.com',
    role: 'dispatcher'
  });

  const driverPlate = `COMM${Date.now().toString().slice(-4)}`;
  const driverUid = `drv_comm_${Date.now()}`;
  const driverToken = createTestToken({
    uid: driverUid,
    email: 'driver.comm@taxipro.com',
    role: 'driver'
  });

  // Registrar conductor completo
  await request('POST', '/api/driver/register', {
    driverId: driverUid,
    name: 'Conductor Comisión QA',
    phone: '+15550007777',
    email: `comm_${Date.now()}@taxipro.com`,
    ssn: '123-45-6789',
    vehicle: { brand: 'Toyota', model: 'Camry', plate: driverPlate, vin: `1HGCOMM${Date.now()}` },
    vehiclePhotos: { front: 'https://b2.com/f.jpg', interior: 'https://b2.com/i.jpg' },
    documents: {
      licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-12-31',
      insuranceUrl: 'https://b2.com/ins.pdf', insuranceExp: '2027-12-31',
      registrationUrl: 'https://b2.com/reg.pdf', registrationExp: '2027-12-31'
    }
  });

  // Aprobar conductor con rol admin
  const adminToken = createTestToken({ uid: 'superadmin_comm', role: 'admin' });
  await request('PUT', `/api/admin/drivers/${driverUid}/status`, {
    status: 'approved',
    observations: 'Aprobado para prueba de comisiones'
  }, adminToken);

  const dispatcherSocket = io(SERVER_URL, {
    auth: { token: dispatcherToken },
    transports: ['websocket'],
    forceNew: true
  });

  const driverSocket = io(SERVER_URL, {
    auth: { token: driverToken },
    transports: ['websocket'],
    forceNew: true
  });

  await Promise.all([
    new Promise(r => dispatcherSocket.on('connect', r)),
    new Promise(r => driverSocket.on('connect', r))
  ]);

  driverSocket.emit('register:driver', {
    name: 'Conductor Comisión',
    phone: '+15550007777',
    vehicle: 'Toyota Camry - COMM-35'
  });
  await new Promise(r => setTimeout(r, 200));

  // TEST 7 — PROTECCIÓN CONTRA MANIPULACIÓN DEL CLIENTE
  // El cliente intenta enviar platformFee = 0, driverEarnings = 30 para evitar comisión
  let rideManipulated = null;
  const p7 = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });

  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Calle 100', lat: 40.71, lng: -74.00 },
    destination: { address: 'Calle 200', lat: 40.75, lng: -73.98 },
    customerName: 'Cliente Seguridad',
    distance: 10.0,
    duration: 20,
    // Intento malicioso de manipulación:
    platformFee: 0.00,
    driverEarnings: 30.00,
    commissionRate: 0
  });

  rideManipulated = await p7;
  assertTest(7, 'Backend neutraliza manipulación de platformFee/driverEarnings del frontend',
    rideManipulated.fare === 23.00 &&
    rideManipulated.commissionRate === 35.00 &&
    rideManipulated.platformFee === 8.05 && // $23 * 0.35 = $8.05
    rideManipulated.driverEarnings === 14.95, // $23 - $8.05 = $14.95
    `Enviado: fee=0/earn=30 -> Backend impuso: fee=$${rideManipulated.platformFee}, earn=$${rideManipulated.driverEarnings}`
  );

  // TEST 8 — EDICIÓN DE VIAJE RECALCULA COMISIÓN Y GANANCIA
  const p8Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });
  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Origen Edicion', lat: 40.71, lng: -74.00 },
    destination: { address: 'Destino Edicion', lat: 40.75, lng: -73.98 },
    customerName: 'Cliente Edicion Comision',
    distance: 10.0,
    duration: 20,
    isScheduled: true,
    scheduledAt: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
    leadTimeMinutes: 20
  });
  const rideToEdit = await p8Create;

  const p8Edit = new Promise(resolve => {
    dispatcherSocket.once('ride:edited', resolve);
  });

  dispatcherSocket.emit('ride:edit', {
    rideId: rideToEdit.id,
    changes: {
      isManualFare: true,
      manualFare: 30.00
    }
  });

  const rideEdited = await p8Edit;
  assertTest(8, 'Edición de tarifa ($30.00) recalcula automáticamente comisión y ganancia',
    rideEdited.fare === 30.00 &&
    rideEdited.commissionRate === 35.00 &&
    rideEdited.platformFee === 10.50 &&
    rideEdited.driverEarnings === 19.50,
    `fare=$${rideEdited.fare}, platformFee=$${rideEdited.platformFee}, driverEarnings=$${rideEdited.driverEarnings}`
  );

  // TEST 9 — VIAJES PROGRAMADOS (RESERVAS)
  const futureDate = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const p9 = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });

  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Aeropuerto JFK', lat: 40.64, lng: -73.77 },
    destination: { address: 'Manhattan Central', lat: 40.75, lng: -73.98 },
    customerName: 'Pasajero Reserva Comisión',
    distance: 10.0,
    duration: 20,
    isScheduled: true,
    scheduledAt: futureDate,
    leadTimeMinutes: 30
  });

  const scheduledRide = await p9;
  assertTest(9, 'Viajes programados (reservas) calculan y persisten comisión y ganancia',
    scheduledRide.isScheduled === true &&
    scheduledRide.fare === 23.00 &&
    scheduledRide.commissionRate === 35.00 &&
    scheduledRide.platformFee === 8.05 &&
    scheduledRide.driverEarnings === 14.95,
    `Status: ${scheduledRide.status}, fare=$${scheduledRide.fare}, fee=$${scheduledRide.platformFee}, earn=$${scheduledRide.driverEarnings}`
  );

  // TEST 10 — FINALIZACIÓN DE VIAJE (ride:complete)
  // Crear un viaje específico asignado al conductor para completarlo
  let rideToComplete = null;
  const p10Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });

  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Origen Finalizar', lat: 40.71, lng: -74.00 },
    destination: { address: 'Destino Finalizar', lat: 40.75, lng: -73.98 },
    customerName: 'Pasajero Fin Comisión',
    distance: 10.0,
    duration: 20,
    assignedDriverId: driverSocket.id
  });
  rideToComplete = await p10Create;

  driverSocket.emit('ride:accept', rideToComplete.id);
  await new Promise(r => setTimeout(r, 200));

  // Completar y esperar driver:earning_updated
  const earningUpdated = await new Promise(resolve => {
    driverSocket.once('driver:earning_updated', resolve);
    driverSocket.emit('ride:complete', { rideId: rideToComplete.id });
  });

  assertTest(10, 'ride:complete emite y registra fare, commissionRate, platformFee y driverEarnings',
    earningUpdated &&
    earningUpdated.fare === 23.00 &&
    earningUpdated.commissionRate === 35.00 &&
    earningUpdated.platformFee === 8.05 &&
    earningUpdated.driverEarnings === 14.95,
    `Tarifa: $${earningUpdated.fare}, Comisión [${earningUpdated.commissionRate}%]: $${earningUpdated.platformFee}, Ganancia: $${earningUpdated.driverEarnings}`
  );

  // TEST 11 — SNAPSHOT HISTÓRICO CONSERVA VALORES ECONÓMICOS DEFINITIVOS
  const ridesRes = await request('GET', '/api/rides', null, dispatcherToken);
  const completedRideRecord = (ridesRes.body || []).find(r => r.id === rideToComplete.id);

  assertTest(11, 'Snapshot histórico (driverSnapshot y completed ride) conserva valores económicos inmutables',
    completedRideRecord &&
    completedRideRecord.status === 'completed' &&
    completedRideRecord.fare === 23.00 &&
    completedRideRecord.commissionRate === 35.00 &&
    completedRideRecord.platformFee === 8.05 &&
    completedRideRecord.driverEarnings === 14.95 &&
    completedRideRecord.driverSnapshot &&
    completedRideRecord.driverSnapshot.commissionRate === 35.00 &&
    completedRideRecord.driverSnapshot.platformFee === 8.05 &&
    completedRideRecord.driverSnapshot.driverEarnings === 14.95,
    `driverSnapshot: fare=$${completedRideRecord?.driverSnapshot?.fare}, fee=$${completedRideRecord?.driverSnapshot?.platformFee}, earn=$${completedRideRecord?.driverSnapshot?.driverEarnings}`
  );

  // TEST 12 — VALIDACIÓN Y RECHAZO SEGURO DE PORCENTAJES INVÁLIDOS
  let invalidCount = 0;
  const invalidInputs = [-1, 101, NaN, Infinity, -Infinity, 'invalido', '', null];
  
  invalidInputs.forEach(input => {
    try {
      commissionEngine.validateCommissionRate(input);
    } catch (e) {
      invalidCount++;
    }
  });

  assertTest(12, 'Rechazo seguro de porcentajes de comisión inválidos (-1, 101, NaN, Infinity, no numéricos)',
    invalidCount === invalidInputs.length,
    `${invalidCount}/${invalidInputs.length} entradas inválidas rechazadas correctamente`
  );

  // TEST EXTRA — ESTIMACIÓN REST (/api/fares/estimate)
  const estimateRes = await request('POST', '/api/fares/estimate', {
    distanceKm: 10.0,
    durationMinutes: 20
  });

  assertTest('EXTRA', 'Endpoint REST /api/fares/estimate retorna desglose completo con comisión y ganancia',
    estimateRes.status === 200 &&
    estimateRes.body.finalFare === 23.00 &&
    estimateRes.body.commissionRate === 35.00 &&
    estimateRes.body.platformFee === 8.05 &&
    estimateRes.body.driverEarnings === 14.95,
    `REST finalFare: $${estimateRes.body?.finalFare}, fee: $${estimateRes.body?.platformFee}, earn: $${estimateRes.body?.driverEarnings}`
  );

  dispatcherSocket.disconnect();
  driverSocket.disconnect();

  console.log('\n================================================================');
  console.log(`🏁 RESULTADO: ${passedTests}/${totalTests} TESTS PASADOS`);
  console.log('================================================================');

  if (passedTests === totalTests) {
    console.log('🎉 TODAS LAS PRUEBAS DE LA FASE 2 PASARON EXITOSAMENTE\n');
    process.exit(0);
  } else {
    console.error('💥 ALGUNAS PRUEBAS FALLARON\n');
    process.exit(1);
  }
}

run().catch(err => {
  console.error('Error fatal en ejecución de tests:', err);
  process.exit(1);
});
