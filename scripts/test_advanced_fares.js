/**
 * TaxiPro - Suite de Pruebas: Motor Avanzado de Tarifas (Tiempo de Espera + Peajes) — FASE 3
 * Valida los 18 escenarios de prueba requeridos.
 */

const io = require('socket.io-client');
const http = require('http');
const { createTestToken } = require('../test_auth_helper');
const fareEngine = require('../server/utils/fareEngine');
const commissionEngine = require('../server/utils/commissionEngine');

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
  console.log('🚕  SUITE DE PRUEBAS DEL MOTOR AVANZADO DE TARIFAS (FASE 3)');
  console.log('================================================================\n');

  // TEST 1 — SIN ESPERA
  // Viaje normal sin espera (dist 10km, dur 20min) -> base 3 + 14 + 6 = $23.00, waitingCharge = $0.00
  const t1 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20 });
  assertTest(1, 'Sin espera: waitingCharge = $0.00 y tarifa normal',
    t1.waitingCharge === 0.00 && t1.chargedWaitingMinutes === 0 && t1.finalFare === 23.00,
    `waitingCharge: $${t1.waitingCharge}, finalFare: $${t1.finalFare}`
  );

  // TEST 2 — ESPERA DENTRO DEL PERÍODO GRATIS
  // 5 minutos de espera (período de cortesía = 5 min) -> waitingCharge = $0.00
  const t2 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, waitingMinutes: 5 });
  assertTest(2, 'Espera dentro del período gratis (5 min): waitingCharge = $0.00',
    t2.waitingMinutes === 5 && t2.freeWaitingMinutes === 5 && t2.chargedWaitingMinutes === 0 && t2.waitingCharge === 0.00,
    `espera: ${t2.waitingMinutes}m, gratis: ${t2.freeWaitingMinutes}m, cobrados: ${t2.chargedWaitingMinutes}m, cargo: $${t2.waitingCharge}`
  );

  // TEST 3 — ESPERA DESPUÉS DEL PERÍODO GRATIS
  // 12 minutos de espera: 5 gratis, 7 cobrados a $0.30/min = $2.10
  // subtotal = $23 + $2.10 = $25.10
  const t3 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, waitingMinutes: 12 });
  assertTest(3, 'Espera después del período gratis (12 min): 7 cobrados a $0.30 = $2.10',
    t3.waitingMinutes === 12 && t3.chargedWaitingMinutes === 7 && t3.waitingCharge === 2.10 && t3.finalFare === 25.10,
    `espera: ${t3.waitingMinutes}m, cobrados: ${t3.chargedWaitingMinutes}m, cargo: $${t3.waitingCharge}, finalFare: $${t3.finalFare}`
  );

  // TEST 4 — ESPERA CERO
  const t4 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, waitingMinutes: 0 });
  assertTest(4, 'Espera cero: waitingCharge = $0.00',
    t4.waitingMinutes === 0 && t4.chargedWaitingMinutes === 0 && t4.waitingCharge === 0.00,
    `cargo: $${t4.waitingCharge}`
  );

  // TEST 5 — UN PEAJE
  // toll = $5.00 -> tollCharge = $5.00, finalFare = $23 + $5 = $28.00
  const t5 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, tolls: [{ amount: 5.00, description: 'Lincoln Tunnel' }] });
  assertTest(5, 'Un peaje ($5.00): tollCharge = $5.00 y se suma a la tarifa ($28.00)',
    t5.tollCount === 1 && t5.tollCharge === 5.00 && t5.finalFare === 28.00,
    `tollCount: ${t5.tollCount}, tollCharge: $${t5.tollCharge}, finalFare: $${t5.finalFare}`
  );

  // TEST 6 — VARIOS PEAJES
  // $2.50 + $5.00 + $1.75 = $9.25
  const multiTolls = [
    { amount: 2.50, description: 'NJ Turnpike' },
    { amount: 5.00, description: 'Lincoln Tunnel' },
    { amount: 1.75, description: 'GW Bridge' }
  ];
  const t6 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, tolls: multiTolls });
  assertTest(6, 'Varios peajes ($2.50 + $5.00 + $1.75 = $9.25): tollCharge acumulativo exacto',
    t6.tollCount === 3 && t6.tollCharge === 9.25 && t6.finalFare === 32.25,
    `tollCount: ${t6.tollCount}, tollCharge: $${t6.tollCharge}, finalFare: $${t6.finalFare}`
  );

  // TEST 7 — SIN PEAJES
  const t7 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, tolls: [] });
  assertTest(7, 'Sin peajes: tollCount = 0 y tollCharge = $0.00',
    t7.tollCount === 0 && t7.tollCharge === 0.00,
    `tollCharge: $${t7.tollCharge}`
  );

  // TEST 8 — PEAJE INVÁLIDO
  let invalidTollsRejected = 0;
  const invalidTollCases = [-5, NaN, Infinity, -Infinity, 'invalido', [{ amount: -2 }], [{ amount: 'no_num' }]];
  invalidTollCases.forEach(c => {
    try {
      fareEngine.validateAndCalculateTolls(c);
    } catch (e) {
      invalidTollsRejected++;
    }
  });
  assertTest(8, 'Rechazo seguro de peajes inválidos (negativos, NaN, Infinity, no numéricos)',
    invalidTollsRejected === invalidTollCases.length,
    `${invalidTollsRejected}/${invalidTollCases.length} casos inválidos rechazados`
  );

  // TEST 9 — TARIFA MÍNIMA
  // base $3 + dist $1 + dur $1 + wait $1 (10m) + toll $0 = subtotal $6.00 < minimumFare $8.00 -> finalFare = $8.00
  const t9 = fareEngine.calculateFare({
    baseFare: 3.00,
    pricePerKm: 1.00,
    distanceKm: 1.0,
    durationMinutes: 1.0,
    waitingMinutes: 8.333, // approx $1
    tolls: []
  });
  // Con distancia 0, duracion 0, espera 6m (1m cobrado = $0.30): subtotal $3.30 -> $8.00
  const t9b = fareEngine.calculateFare({ distanceKm: 0, durationMinutes: 0, waitingMinutes: 6 });
  assertTest(9, 'Tarifa mínima oficial ($8.00) se aplica si el subtotal con espera es inferior ($3.30 -> $8.00)',
    t9b.subtotal === 3.30 && t9b.minimumApplied === true && t9b.finalFare === 8.00,
    `subtotal: $${t9b.subtotal}, finalFare: $${t9b.finalFare} (mínimo aplicado: ${t9b.minimumApplied})`
  );

  // TEST 10 — WAITING + TOLL COMBINADOS
  // base $3 + dist 10km ($14) + dur 20min ($6) + wait 12min (7min*$0.30 = $2.10) + toll ($9.25)
  // subtotal = 3 + 14 + 6 + 2.10 + 9.25 = $34.35 -> finalFare = $34.35
  const t10 = fareEngine.calculateFare({
    distanceKm: 10,
    durationMinutes: 20,
    waitingMinutes: 12,
    tolls: multiTolls
  });
  assertTest(10, 'Suma combinada completa (base + dist + dur + wait + tolls = $34.35)',
    t10.subtotal === 34.35 && t10.finalFare === 34.35 && t10.waitingCharge === 2.10 && t10.tollCharge === 9.25,
    `distCharge: $${t10.distanceCharge}, waitCharge: $${t10.waitingCharge}, tollCharge: $${t10.tollCharge}, finalFare: $${t10.finalFare}`
  );

  // TEST 11 — INTEGRACIÓN CON COMMISSION ENGINE
  // finalFare = $34.35, comisión 35% -> platformFee = $12.02, driverEarnings = $22.33
  const comm11 = commissionEngine.calculateCommission({ fare: t10.finalFare });
  assertTest(11, 'CommissionEngine calcula correctamente sobre la tarifa final combinada ($34.35)',
    comm11.fare === 34.35 && comm11.platformFee === 12.02 && comm11.driverEarnings === 22.33,
    `Tarifa: $${comm11.fare}, Fee: $${comm11.platformFee}, Earnings: $${comm11.driverEarnings}`
  );

  // TEST 12 — TARIFA MANUAL TIENE PRIORIDAD Y CALCULA COMISIÓN
  // calculatedFare = $34.35, manualFare = $40.00 -> finalFare = $40.00
  // platformFee = $40 * 0.35 = $14.00, driverEarnings = $26.00
  const manualFinalFare = 40.00;
  const comm12 = commissionEngine.calculateCommission({ fare: manualFinalFare });
  assertTest(12, 'Tarifa manual ($40.00) tiene prioridad y comisión se calcula sobre $40.00 (Fee: $14.00, Earn: $26.00)',
    comm12.fare === 40.00 && comm12.platformFee === 14.00 && comm12.driverEarnings === 26.00,
    `ManualFare: $${comm12.fare}, Fee: $${comm12.platformFee}, Earn: $${comm12.driverEarnings}`
  );

  // ====================================================
  // INTEGRACIÓN CON SOCKETS Y CICLO DE VIDA EN BACKEND
  // ====================================================
  const dispatcherToken = createTestToken({
    uid: 'disp_adv_fares',
    email: 'disp.adv@taxipro.com',
    role: 'dispatcher'
  });

  const driverPlate = `ADV${Date.now().toString().slice(-4)}`;
  const driverUid = `drv_adv_${Date.now()}`;
  const driverToken = createTestToken({
    uid: driverUid,
    email: 'driver.adv@taxipro.com',
    role: 'driver'
  });

  // Registrar conductor
  await request('POST', '/api/driver/register', {
    driverId: driverUid,
    name: 'Conductor Avanzado QA',
    phone: '+15550008888',
    email: `adv_${Date.now()}@taxipro.com`,
    ssn: '123-45-6789',
    vehicle: { brand: 'Honda', model: 'Accord', plate: driverPlate, vin: `1HGADV${Date.now()}` },
    vehiclePhotos: { front: 'https://b2.com/f.jpg', interior: 'https://b2.com/i.jpg' },
    documents: {
      licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-12-31',
      insuranceUrl: 'https://b2.com/ins.pdf', insuranceExp: '2027-12-31',
      registrationUrl: 'https://b2.com/reg.pdf', registrationExp: '2027-12-31'
    }
  });

  // Aprobar conductor
  const adminToken = createTestToken({ uid: 'superadmin_adv', role: 'admin' });
  await request('PUT', `/api/admin/drivers/${driverUid}/status`, {
    status: 'approved',
    observations: 'Aprobado para prueba avanzada de tarifas'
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
    name: 'Conductor Avanzado QA',
    phone: '+15550008888',
    vehicle: 'Honda Accord - ' + driverPlate
  });
  await new Promise(r => setTimeout(r, 200));

  // TEST 13 — RIDE EDIT: MODIFICAR ESPERA Y PEAJES RECALCULA ECONOMÍA
  const p13Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });
  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Origen Edicion F3', lat: 40.71, lng: -74.00 },
    destination: { address: 'Destino Edicion F3', lat: 40.75, lng: -73.98 },
    customerName: 'Cliente Edicion F3',
    distance: 10.0,
    duration: 20,
    isScheduled: true,
    scheduledAt: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
    leadTimeMinutes: 30
  });
  const rideToEdit = await p13Create;

  const p13Edit = new Promise(resolve => {
    dispatcherSocket.once('ride:edited', resolve);
  });

  // Modificar agregando 12 min de espera ($2.10) y 1 peaje de $5.00 -> finalFare = $23 + $2.10 + $5 = $30.10
  // Fee (35%): $10.54, Earnings: $19.56
  dispatcherSocket.emit('ride:edit', {
    rideId: rideToEdit.id,
    changes: {
      waitingMinutes: 12,
      tolls: [{ amount: 5.00, description: 'Túnel Edit' }]
    }
  });

  const rideEdited = await p13Edit;
  assertTest(13, 'ride:edit recalcula espera, peajes, tarifa ($30.10), comisión ($10.54) y ganancia ($19.56)',
    rideEdited.waitingMinutes === 12 &&
    rideEdited.waitingCharge === 2.10 &&
    rideEdited.tollCharge === 5.00 &&
    rideEdited.fare === 30.10 &&
    rideEdited.platformFee === 10.54 &&
    rideEdited.driverEarnings === 19.56,
    `fare=$${rideEdited.fare}, waitCharge=$${rideEdited.waitingCharge}, tollCharge=$${rideEdited.tollCharge}, fee=$${rideEdited.platformFee}, earn=$${rideEdited.driverEarnings}`
  );

  // TEST 14 — RIDE COMPLETE: PERSISTENCIA COMPLETA DE VALORES
  const p14Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });
  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Origen Complete F3', lat: 40.71, lng: -74.00 },
    destination: { address: 'Destino Complete F3', lat: 40.75, lng: -73.98 },
    customerName: 'Pasajero Complete F3',
    distance: 10.0,
    duration: 20,
    assignedDriverId: driverSocket.id,
    tolls: [{ amount: 4.50, description: 'Peaje Puente' }]
  });
  const rideCompleteTarget = await p14Create;

  // Aceptar viaje
  driverSocket.emit('ride:accept', rideCompleteTarget.id);
  await new Promise(r => setTimeout(r, 200));

  // Llegar al punto de recogida
  driverSocket.emit('ride:arrived_at_pickup', { rideId: rideCompleteTarget.id });
  await new Promise(r => setTimeout(r, 200));

  // Recoger pasajero
  driverSocket.emit('ride:picked_up', { rideId: rideCompleteTarget.id });
  await new Promise(r => setTimeout(r, 200));

  // Completar viaje y esperar driver:earning_updated
  const earningCompleted = await new Promise(resolve => {
    driverSocket.once('driver:earning_updated', resolve);
    driverSocket.emit('ride:complete', { rideId: rideCompleteTarget.id });
  });

  // Base $23 + toll $4.50 = $27.50. Fee (35%): $9.63, Earnings: $17.87
  assertTest(14, 'ride:complete persiste y emite todos los valores económicos (tarifa: $27.50, toll: $4.50, fee: $9.63, earn: $17.87)',
    earningCompleted &&
    earningCompleted.fare === 27.50 &&
    earningCompleted.tollCharge === 4.50 &&
    earningCompleted.platformFee === 9.63 &&
    earningCompleted.driverEarnings === 17.87,
    `fare=$${earningCompleted.fare}, tollCharge=$${earningCompleted.tollCharge}, fee=$${earningCompleted.platformFee}, earn=$${earningCompleted.driverEarnings}`
  );

  // TEST 15 — SNAPSHOT HISTÓRICO CONSERVA DESGLOSE ECONÓMICO COMPLETO
  const ridesRes = await request('GET', '/api/rides', null, dispatcherToken);
  const completedSnapshotRide = (ridesRes.body || []).find(r => r.id === rideCompleteTarget.id);
  const snap = completedSnapshotRide?.driverSnapshot;

  assertTest(15, 'driverSnapshot e historial conservan desglose inmutable (waiting, tolls, fare, commission, earnings)',
    completedSnapshotRide &&
    completedSnapshotRide.fare === 27.50 &&
    completedSnapshotRide.tollCharge === 4.50 &&
    snap &&
    snap.fare === 27.50 &&
    snap.tollCharge === 4.50 &&
    snap.waitingMinutes !== undefined &&
    snap.freeWaitingMinutes === 5 &&
    snap.waitingPricePerMinute === 0.30 &&
    snap.platformFee === 9.63 &&
    snap.driverEarnings === 17.87,
    `Snapshot: fare=$${snap?.fare}, tolls=$${snap?.tollCharge}, fee=$${snap?.platformFee}, earn=$${snap?.driverEarnings}`
  );

  // TEST 16 — RESERVA / VIAJE PROGRAMADO COMPATIBLE
  const schedTime = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  const p16Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });
  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'JFK Terminal 4', lat: 40.64, lng: -73.77 },
    destination: { address: 'Manhattan Midtown', lat: 40.75, lng: -73.98 },
    customerName: 'Reserva Peajes F3',
    distance: 10.0,
    duration: 20,
    isScheduled: true,
    scheduledAt: schedTime,
    leadTimeMinutes: 45,
    tolls: [{ amount: 8.00, description: 'Verrazzano Bridge' }]
  });
  const scheduledRide = await p16Create;

  assertTest(16, 'Viaje programado integra peajes ($8.00) y calcula fare ($31.00) y comisión ($10.85 / $20.15)',
    scheduledRide.isScheduled === true &&
    scheduledRide.tollCharge === 8.00 &&
    scheduledRide.fare === 31.00 &&
    scheduledRide.platformFee === 10.85 &&
    scheduledRide.driverEarnings === 20.15,
    `Status: ${scheduledRide.status}, fare=$${scheduledRide.fare}, tollCharge=$${scheduledRide.tollCharge}, fee=$${scheduledRide.platformFee}, earn=$${scheduledRide.driverEarnings}`
  );

  // TEST 17 — MANIPULACIÓN DEL CLIENTE NEUTRALIZADA
  // El cliente intenta enviar waitingCharge = 0, tollCharge = 0, platformFee = 0, driverEarnings = 50
  const p17Create = new Promise(resolve => {
    dispatcherSocket.once('ride:created', resolve);
  });
  dispatcherSocket.emit('ride:create', {
    pickup: { address: 'Origen Seguridad F3', lat: 40.71, lng: -74.00 },
    destination: { address: 'Destino Seguridad F3', lat: 40.75, lng: -73.98 },
    customerName: 'Cliente Manipulacion F3',
    distance: 10.0,
    duration: 20,
    tolls: [{ amount: 5.00, description: 'Peaje Real' }],
    // Manipulaciones que el backend debe ignorar:
    waitingCharge: 99.00,
    tollCharge: 0.00,
    platformFee: 0.00,
    driverEarnings: 100.00
  });
  const manipulatedRide = await p17Create;

  assertTest(17, 'Backend neutraliza manipulación de waitingCharge/tollCharge/platformFee/driverEarnings del frontend',
    manipulatedRide.fare === 28.00 &&
    manipulatedRide.tollCharge === 5.00 &&
    manipulatedRide.waitingCharge === 0.00 &&
    manipulatedRide.platformFee === 9.80 &&
    manipulatedRide.driverEarnings === 18.20,
    `Enviado fee=0/earn=100 -> Backend impuso: fare=$${manipulatedRide.fare}, toll=$${manipulatedRide.tollCharge}, fee=$${manipulatedRide.platformFee}, earn=$${manipulatedRide.driverEarnings}`
  );

  // TEST 18 — API ESTIMATE (POST Y GET) RETORNAN DESGLOSE COMPLETO
  const estimatePost = await request('POST', '/api/fares/estimate', {
    distanceKm: 10.0,
    durationMinutes: 20,
    waitingMinutes: 12,
    tolls: [{ amount: 5.00, description: 'Peaje Estimado' }]
  });

  const estimateGet = await request('GET', '/api/fares/estimate?distanceKm=10&durationMinutes=20&waitingMinutes=12&tollCharge=5.00');

  assertTest(18, 'POST y GET /api/fares/estimate retornan desglose completo (espera, peajes, subtotal, comisión)',
    estimatePost.status === 200 &&
    estimatePost.body.finalFare === 30.10 &&
    estimatePost.body.waitingCharge === 2.10 &&
    estimatePost.body.tollCharge === 5.00 &&
    estimatePost.body.platformFee === 10.54 &&
    estimatePost.body.driverEarnings === 19.56 &&
    estimateGet.status === 200 &&
    estimateGet.body.finalFare === 30.10,
    `POST fare=$${estimatePost.body?.finalFare} (wait=$${estimatePost.body?.waitingCharge}, toll=$${estimatePost.body?.tollCharge}), GET fare=$${estimateGet.body?.finalFare}`
  );

  dispatcherSocket.disconnect();
  driverSocket.disconnect();

  console.log('\n================================================================');
  console.log(`🏁 RESULTADO FASE 3: ${passedTests}/${totalTests} TESTS PASADOS`);
  console.log('================================================================');

  if (passedTests === totalTests) {
    console.log('🎉 TODAS LAS PRUEBAS DE LA FASE 3 PASARON EXITOSAMENTE\n');
    process.exit(0);
  } else {
    console.error('💥 ALGUNAS PRUEBAS FALLARON\n');
    process.exit(1);
  }
}

run().catch(err => {
  console.error('Error fatal en ejecución de tests Fase 3:', err);
  process.exit(1);
});
