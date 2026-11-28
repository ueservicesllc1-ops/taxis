/**
 * TaxiPro - Suite de Pruebas: Motor de Tarifas Backend Autoritativo (Fase 1)
 * Valida los 12 casos obligatorios requeridos por la especificación oficial.
 */

const http = require('http');
const io = require('socket.io-client');
const fareEngine = require('../server/utils/fareEngine');
const { createTestToken } = require('../test_auth_helper');

const SERVER_PORT = process.env.PORT || 3000;
const SERVER_URL = `http://localhost:${SERVER_PORT}`;

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const payloadStr = body ? JSON.stringify(body) : null;
    const url = new URL(path, SERVER_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method,
      headers: {
        'Content-Type': 'application/json'
      }
    };
    if (token) options.headers['Authorization'] = `Bearer ${token}`;
    if (payloadStr) options.headers['Content-Length'] = Buffer.byteLength(payloadStr);

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
        } catch (e) {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });

    req.on('error', reject);
    if (payloadStr) req.write(payloadStr);
    req.end();
  });
}

async function runFareEngineTests() {
  console.log('\n================================================================');
  console.log('🚕  SUITE DE PRUEBAS DEL MOTOR DE TARIFAS AUTORITATIVO (FASE 1)');
  console.log('================================================================\n');

  let passedCount = 0;
  let failedCount = 0;

  function assertTest(number, title, condition, details = '') {
    if (condition) {
      console.log(`TEST ${number} — ${title}... ✅ PASÓ ${details ? '(' + details + ')' : ''}`);
      passedCount++;
    } else {
      console.error(`TEST ${number} — ${title}... ❌ FALLÓ ${details ? '(' + details + ')' : ''}`);
      failedCount++;
    }
  }

  // ----------------------------------------------------
  // TEST 1 — CÁLCULO NORMAL
  // $3.00 + (10 km * $1.40 = 14.00) + (20 min * $0.30 = 6.00) = $23.00
  // ----------------------------------------------------
  const res1 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20 });
  assertTest(1, 'Cálculo normal ($3 + 10km*$1.40 + 20min*$0.30)', 
    res1.baseFare === 3.00 &&
    res1.distanceCharge === 14.00 &&
    res1.durationCharge === 6.00 &&
    res1.subtotal === 23.00 &&
    res1.finalFare === 23.00,
    `Subtotal: $${res1.subtotal}, Final: $${res1.finalFare}`
  );

  // ----------------------------------------------------
  // TEST 2 — TARIFA MÍNIMA
  // Si el cálculo produce $5.00, el resultado debe ser $8.00
  // ----------------------------------------------------
  const res2 = fareEngine.calculateFare({ distanceKm: 1, durationMinutes: 2 });
  // $3.00 + (1 * 1.40 = 1.40) + (2 * 0.30 = 0.60) = $5.00 -> Mínimo $8.00
  assertTest(2, 'Tarifa mínima aplicada cuando cálculo da $5.00 -> $8.00',
    res2.subtotal === 5.00 && res2.minimumFare === 8.00 && res2.finalFare === 8.00,
    `Subtotal: $${res2.subtotal}, Final: $${res2.finalFare} (Mínimo: $${res2.minimumFare})`
  );

  // ----------------------------------------------------
  // TEST 3 — VALORES DECIMALES
  // Verificar que los resultados monetarios tengan dos decimales sin floating point errors
  // ----------------------------------------------------
  const res3 = fareEngine.calculateFare({ distanceKm: 7.3333, durationMinutes: 11.7777 });
  const is2Dec = (n) => Number.isFinite(n) && Number(n.toFixed(2)) === n;
  assertTest(3, 'Valores monetarios normalizados a dos decimales',
    is2Dec(res3.baseFare) &&
    is2Dec(res3.distanceCharge) &&
    is2Dec(res3.durationCharge) &&
    is2Dec(res3.subtotal) &&
    is2Dec(res3.finalFare),
    `DistanceCharge: ${res3.distanceCharge}, Subtotal: ${res3.subtotal}, Final: ${res3.finalFare}`
  );

  // ----------------------------------------------------
  // TEST 4 — DISTANCIA CERO
  // $3.00 + 0 + 20 min * $0.30 (6.00) = $9.00
  // ----------------------------------------------------
  const res4 = fareEngine.calculateFare({ distanceKm: 0, durationMinutes: 20 });
  assertTest(4, 'Distancia cero con duración ($3 + 0 + 20min*$0.30 = $9.00)',
    res4.distanceKm === 0 && res4.distanceCharge === 0 && res4.subtotal === 9.00 && res4.finalFare === 9.00,
    `Final: $${res4.finalFare}`
  );

  // ----------------------------------------------------
  // TEST 5 — DURACIÓN CERO
  // $3.00 + 10 km * $1.40 (14.00) + 0 = $17.00
  // Y caso extremo 0 km y 0 min -> mínimo $8.00
  // ----------------------------------------------------
  const res5a = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 0 });
  const res5b = fareEngine.calculateFare({ distanceKm: 0, durationMinutes: 0 });
  assertTest(5, 'Duración cero ($17.00) y cero total aplica mínimo ($8.00)',
    res5a.finalFare === 17.00 && res5b.finalFare === 8.00 && res5b.subtotal === 3.00,
    `10km/0min: $${res5a.finalFare}, 0km/0min: $${res5b.finalFare}`
  );

  // ----------------------------------------------------
  // CONEXIÓN SOCKET Y PRUEBAS DE INTEGRACIÓN EN BACKEND
  // ----------------------------------------------------
  const dispatcherToken = createTestToken({
    uid: 'dispatcher_fare_test_1',
    email: 'dispatcher.fare@taxipro.com',
    role: 'dispatcher'
  });

  const driverPlate = `FR${Date.now().toString().slice(-4)}`;
  const driverUid = `drv_approved_fare_${Date.now()}`;
  const driverToken = createTestToken({
    uid: driverUid,
    email: 'driver.fare@taxipro.com',
    role: 'driver'
  });

  // Registrar conductor completo
  await request('POST', '/api/driver/register', {
    driverId: driverUid,
    name: 'Carlos Conductor QA',
    phone: '+19735550001',
    email: `fare_${Date.now()}@taxipro.com`,
    ssn: '123-45-6789',
    vehicle: { brand: 'Toyota', model: 'Camry', plate: driverPlate, vin: `1HGCR2F${Date.now()}` },
    vehiclePhotos: { front: 'https://b2.com/f.jpg', interior: 'https://b2.com/i.jpg' },
    documents: {
      licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-12-31',
      insuranceUrl: 'https://b2.com/ins.pdf', insuranceExp: '2027-12-31',
      registrationUrl: 'https://b2.com/reg.pdf', registrationExp: '2027-12-31'
    }
  });

  // Aprobar conductor con rol admin
  const adminToken = createTestToken({ uid: 'superadmin_fare', role: 'admin' });
  await request('PUT', `/api/admin/drivers/${driverUid}/status`, {
    status: 'approved',
    observations: 'Aprobado para prueba de tarifas'
  }, adminToken);

  const dispatcherSocket = io(SERVER_URL, {
    auth: { token: dispatcherToken },
    transports: ['websocket']
  });

  const driverSocket = io(SERVER_URL, {
    auth: { token: driverToken },
    transports: ['websocket']
  });

  await Promise.all([
    new Promise(r => dispatcherSocket.on('connect', r)),
    new Promise(r => driverSocket.on('connect', r))
  ]);

  driverSocket.emit('register:driver', {
    driverId: driverUid,
    name: 'Carlos Conductor QA',
    vehicle: { plate: driverPlate, make: 'Toyota', model: 'Camry', year: 2023 }
  });
  await new Promise(r => setTimeout(r, 200));

  // TEST 6 — TARIFA MANUAL
  // Establece finalFare = $30.00 sin eliminar el cálculo original
  const manualRideCreated = await new Promise(resolve => {
    dispatcherSocket.emit('ride:create', {
      customerName: 'Cliente Tarifa Manual Test',
      customerPhone: '9735558888',
      pickup: { address: 'Origen Manual 100', lat: 40.71, lng: -74.00 },
      destination: { address: 'Destino Manual 200', lat: 40.75, lng: -73.98 },
      distance: 15.0,
      duration: 15,
      isManualFare: true,
      manualFare: 30.00
    });
    dispatcherSocket.once('ride:created', resolve);
  });

  assertTest(6, 'Tarifa manual autorizada ($30.00) preserva calculatedFare',
    manualRideCreated.isManualFare === true &&
    manualRideCreated.manualFare === 30.00 &&
    manualRideCreated.fare === 30.00 &&
    typeof manualRideCreated.calculatedFare === 'number' &&
    manualRideCreated.calculatedFare > 0,
    `manualFare: $${manualRideCreated.manualFare}, calculatedFare: $${manualRideCreated.calculatedFare}, fare: $${manualRideCreated.fare}`
  );

  // TEST 7 — MANIPULACIÓN DESDE FRONTEND
  // Frontend envía tarifa arbitraria fare: 99.00 para 10 km y 20 min -> backend impone $23.00 oficial
  const manipulatedRide = await new Promise(resolve => {
    dispatcherSocket.emit('ride:create', {
      customerName: 'Cliente Manipulación Frontend',
      customerPhone: '9735557777',
      pickup: { address: 'Calle 10', lat: 40.71, lng: -74.00 },
      destination: { address: 'Calle 20', lat: 40.75, lng: -73.98 },
      distance: 10.0,
      duration: 20,
      isManualFare: false,
      fare: 99.00 // Intento de manipulación
    });
    dispatcherSocket.once('ride:created', resolve);
  });

  assertTest(7, 'Manipulación desde frontend es neutralizada por el backend (impone $23.00 oficial)',
    manipulatedRide.fare === 23.00 &&
    manipulatedRide.calculatedFare === 23.00 &&
    manipulatedRide.isManualFare === false,
    `Enviado por frontend: $99.00 -> Asignado por backend: $${manipulatedRide.fare}`
  );

  // TEST 8 — VIAJE PROGRAMADO
  // Reserva futura utiliza exactamente el mismo motor oficial
  const schedTime = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const scheduledRide = await new Promise(resolve => {
    dispatcherSocket.emit('ride:create', {
      customerName: 'Cliente Reserva Programada Tarifa',
      customerPhone: '9735556666',
      pickup: { address: 'Terminal A', lat: 40.71, lng: -74.00 },
      destination: { address: 'Terminal B', lat: 40.75, lng: -73.98 },
      isScheduled: true,
      scheduledAt: schedTime,
      dispatchLeadTime: 15,
      distance: 10.0,
      duration: 20
    });
    dispatcherSocket.once('ride:created', resolve);
  });

  assertTest(8, 'Viaje programado (reserva) utiliza el mismo motor oficial ($23.00)',
    scheduledRide.isScheduled === true &&
    scheduledRide.fare === 23.00 &&
    scheduledRide.calculatedFare === 23.00 &&
    scheduledRide.fareBreakdown &&
    scheduledRide.fareBreakdown.finalFare === 23.00,
    `Reserva status: ${scheduledRide.status}, fare: $${scheduledRide.fare}`
  );

  // TEST 9 — FINALIZACIÓN DE VIAJE
  // Completar viaje registra tarifa autoritativa y ganancia del conductor
  const rideToComplete = await new Promise(resolve => {
    dispatcherSocket.emit('ride:create', {
      customerName: 'Cliente Finalización Viaje',
      customerPhone: '9735555555',
      pickup: { address: 'Origen Viaje', lat: 40.71, lng: -74.00 },
      destination: { address: 'Destino Viaje', lat: 40.75, lng: -73.98 },
      assignedDriverId: driverUid,
      distance: 10.0,
      duration: 20
    });
    dispatcherSocket.once('ride:created', resolve);
  });

  // Aceptar viaje
  driverSocket.emit('ride:accept', rideToComplete.id);
  await new Promise(r => setTimeout(r, 200));

  // Completar viaje y esperar earning
  const earningUpdated = await new Promise(resolve => {
    driverSocket.once('driver:earning_updated', resolve);
    driverSocket.emit('ride:complete', { rideId: rideToComplete.id });
  });

  assertTest(9, 'Finalización de viaje valida y registra tarifa autoritativa ($23.00)',
    earningUpdated.fare === 23.00 && (earningUpdated.driverEarnings === 23.00 || earningUpdated.driverEarnings === 14.95),
    `Tarifa registrada: $${earningUpdated.fare}, Ganancia: $${earningUpdated.driverEarnings}`
  );

  // TEST 10 — SNAPSHOT HISTÓRICO
  // Historical ride snapshot conserva valores finales reales
  const ridesRes = await request('GET', '/api/rides', null, dispatcherToken);
  const completedRideRecord = (ridesRes.body || []).find(r => r.id === rideToComplete.id);

  assertTest(10, 'Historical ride snapshot conserva valores finales y snapshot inmutable',
    completedRideRecord &&
    completedRideRecord.status === 'completed' &&
    completedRideRecord.fare === 23.00 &&
    completedRideRecord.driverSnapshot &&
    completedRideRecord.driverSnapshot.fare === 23.00 &&
    completedRideRecord.driverSnapshot.plate === driverPlate,
    `Snapshot fare: $${completedRideRecord?.driverSnapshot?.fare}, Snapshot plate: ${completedRideRecord?.driverSnapshot?.plate}`
  );

  // TEST 11 — TARIFA EXACTAMENTE EN EL MÍNIMO
  // $3.00 + (2.5 km * $1.40 = 3.50) + (5 min * $0.30 = 1.50) = $8.00 exactos
  const res11 = fareEngine.calculateFare({ distanceKm: 2.5, durationMinutes: 5 });
  assertTest(11, 'Tarifa exactamente en el mínimo produce $8.00',
    res11.subtotal === 8.00 && res11.minimumFare === 8.00 && res11.finalFare === 8.00,
    `Subtotal: $${res11.subtotal}, Minimum: $${res11.minimumFare}, Final: $${res11.finalFare}`
  );

  // TEST 12 — TARIFA POR DEBAJO DEL MÍNIMO
  // Subtotal $4.50 -> finalFare = $8.00
  // $3.00 + (1 km * $1.40 = 1.40) + (0.333 min * 0.30 = 0.10) = $4.50
  const res12 = fareEngine.calculateFare({ distanceKm: 1.0, durationMinutes: 0.333 });
  assertTest(12, 'Tarifa por debajo del mínimo ($4.50) eleva automáticamente a $8.00',
    res12.subtotal === 4.50 && res12.finalFare === 8.00,
    `Subtotal: $${res12.subtotal}, Final: $${res12.finalFare}`
  );

  // TEST EXTRA — ENDPOINT DE ESTIMACIÓN / COTIZACIÓN
  const estimateRes = await request('POST', '/api/fares/estimate', {
    distanceKm: 10,
    durationMinutes: 20
  });

  const isEstimateOk = estimateRes.status === 200 &&
                       estimateRes.body.success === true &&
                       estimateRes.body.finalFare === 23.00 &&
                       estimateRes.body.minimumFare === 8.00;
  console.log(`EXTRA — Endpoint REST /api/fares/estimate... ${isEstimateOk ? '✅ PASÓ' : '❌ FALLÓ'} (FinalFare: $${estimateRes.body.finalFare})`);

  dispatcherSocket.disconnect();
  driverSocket.disconnect();

  console.log('\n================================================================');
  console.log(`🏁 RESULTADO FINAL: ${passedCount}/12 PASADAS | ${failedCount} FALLIDAS`);
  console.log('================================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runFareEngineTests().catch(err => {
  console.error('Error ejecutando suite test_fare_engine:', err);
  process.exit(1);
});
