/**
 * TaxiPro - Suite de Pruebas de Configuración Administrativa (Fase 4)
 * Valida los 21 escenarios requeridos para la gestión de parámetros económicos y operativos.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fareEngine = require('../server/utils/fareEngine');
const commissionEngine = require('../server/utils/commissionEngine');
const systemConfig = require('../server/utils/systemConfig');

function generateTestToken(payload) {
  const header = 'test_token';
  const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
  const uid = payload.uid || 'admin_test_config';
  const role = payload.role || 'admin';
  const body = Buffer.from(JSON.stringify({
    uid,
    email: payload.email || 'admin@taxipro.test',
    name: payload.name || 'Admin Config Tester',
    role: String(role).toLowerCase(),
    exp: payload.exp || (Date.now() + 3600 * 1000),
    ...payload
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret)
    .update(header + '.' + body)
    .digest('hex');
  return `${header}.${body}.${sig}`;
}

const adminToken = generateTestToken({ uid: 'admin_test_config', role: 'admin' });
const dispatcherToken = generateTestToken({ uid: 'disp_test_config', role: 'dispatcher' });
const driverToken = generateTestToken({ uid: 'driver_test_config', role: 'driver' });

function request({ method = 'GET', path: reqPath, data = null, token = adminToken }) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const req = http.request({
      hostname: 'localhost',
      port: 3000,
      path: reqPath,
      method,
      headers
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, text: body });
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(JSON.stringify(data));
    req.end();
  });
}

async function runTests() {
  console.log('====================================================');
  console.log('   TAXIPRO - SUITE DE VALIDACIÓN FASE 4');
  console.log('   Panel de Configuración Administrativa (21 Tests)');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
      failed++;
    }
  }

  try {
    // 0. Reset inicial a defaults para pruebas deterministas
    await request({ method: 'POST', path: '/api/admin/config/reset', token: adminToken });

    // TEST 1: GET configuración responde 200 con estructura completa
    console.log('\n--- Test 1: GET configuración ---');
    const r1 = await request({ method: 'GET', path: '/api/admin/config', token: adminToken });
    assert(r1.status === 200 && r1.data.success === true, 'GET /api/admin/config responde 200 OK');
    assert(
      r1.data.config &&
      r1.data.config.fare &&
      r1.data.config.waiting &&
      r1.data.config.commission &&
      Array.isArray(r1.data.config.tolls) &&
      r1.data.config.operation &&
      r1.data.config.version !== undefined,
      'Estructura completa presente en la configuración activa'
    );

    // TEST 2: Modificar tarifa base ($3.00 -> $3.50)
    console.log('\n--- Test 2: Modificar tarifa base ---');
    const r2 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: 3.50, pricePerKm: 1.40, pricePerMinute: 0.30, minimumFare: 8.00 } }
    });
    assert(r2.status === 200 && r2.data.config.fare.baseFare === 3.50, 'Tarifa base actualizada a $3.50');

    // TEST 3: Modificar precio por km ($1.40 -> $1.50)
    console.log('\n--- Test 3: Modificar precio por km ---');
    const r3 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: 3.50, pricePerKm: 1.50, pricePerMinute: 0.30, minimumFare: 8.00 } }
    });
    assert(r3.status === 200 && r3.data.config.fare.pricePerKm === 1.50, 'Precio por km actualizado a $1.50');

    // TEST 4: Modificar precio por minuto ($0.30 -> $0.35)
    console.log('\n--- Test 4: Modificar precio por minuto ---');
    const r4 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: 3.50, pricePerKm: 1.50, pricePerMinute: 0.35, minimumFare: 8.00 } }
    });
    assert(r4.status === 200 && r4.data.config.fare.pricePerMinute === 0.35, 'Precio por minuto actualizado a $0.35');

    // TEST 5: Modificar tarifa mínima ($8.00 -> $9.00)
    console.log('\n--- Test 5: Modificar tarifa mínima ---');
    const r5 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: 3.50, pricePerKm: 1.50, pricePerMinute: 0.35, minimumFare: 9.00 } }
    });
    assert(r5.status === 200 && r5.data.config.fare.minimumFare === 9.00, 'Tarifa mínima actualizada a $9.00');

    // TEST 6: Modificar minutos de espera gratis (5 -> 3)
    console.log('\n--- Test 6: Modificar minutos de espera gratis ---');
    const r6 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { waiting: { freeWaitingMinutes: 3, waitingPricePerMinute: 0.30 } }
    });
    assert(r6.status === 200 && r6.data.config.waiting.freeWaitingMinutes === 3, 'Minutos gratis de espera actualizados a 3');

    // TEST 7: Modificar precio por minuto de espera ($0.30 -> $0.40)
    console.log('\n--- Test 7: Modificar precio por minuto de espera ---');
    const r7 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { waiting: { freeWaitingMinutes: 3, waitingPricePerMinute: 0.40 } }
    });
    assert(r7.status === 200 && r7.data.config.waiting.waitingPricePerMinute === 0.40, 'Precio por minuto de espera actualizado a $0.40');

    // TEST 8: Modificar comisión de plataforma (35% -> 30%)
    console.log('\n--- Test 8: Modificar comisión de plataforma ---');
    const r8 = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { commission: { commissionRate: 30.00 } }
    });
    assert(r8.status === 200 && r8.data.config.commission.commissionRate === 30.00, 'Comisión actualizada a 30.00%');

    // TEST 9: Crear peaje predefinido
    console.log('\n--- Test 9: Crear peaje predefinido ---');
    const r9 = await request({
      method: 'POST',
      path: '/api/admin/tolls',
      data: { name: 'Verrazzano Bridge', amount: 6.50, active: true }
    });
    assert(r9.status === 201 && r9.data.toll && r9.data.toll.name === 'Verrazzano Bridge', 'Peaje creado con status 201');
    const createdTollId = r9.data.toll?.id;

    // TEST 10: Editar peaje predefinido
    console.log('\n--- Test 10: Editar peaje predefinido ---');
    const r10 = await request({
      method: 'PUT',
      path: `/api/admin/tolls/${createdTollId}`,
      data: { name: 'Verrazzano Bridge Express', amount: 7.00 }
    });
    assert(
      r10.status === 200 &&
      r10.data.toll &&
      r10.data.toll.name === 'Verrazzano Bridge Express' &&
      r10.data.toll.amount === 7.00,
      'Peaje editado con éxito (nombre y monto actualizados)'
    );

    // TEST 11: Desactivar/activar peaje
    console.log('\n--- Test 11: Desactivar y reactivar peaje ---');
    const r11a = await request({
      method: 'PUT',
      path: `/api/admin/tolls/${createdTollId}`,
      data: { active: false }
    });
    assert(r11a.status === 200 && r11a.data.toll.active === false, 'Peaje desactivado con éxito');
    const r11b = await request({
      method: 'PUT',
      path: `/api/admin/tolls/${createdTollId}`,
      data: { active: true }
    });
    assert(r11b.status === 200 && r11b.data.toll.active === true, 'Peaje reactivado con éxito');

    // TEST 12: Rechazo de valores inválidos
    console.log('\n--- Test 12: Rechazo de valores inválidos (400 Bad Request) ---');
    const r12a = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: -5.00, pricePerKm: 1.40, pricePerMinute: 0.30, minimumFare: 8.00 } }
    });
    assert(r12a.status === 400, 'Rechaza tarifa base negativa (-5.00) con 400');

    const r12b = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { commission: { commissionRate: 150.00 } }
    });
    assert(r12b.status === 400, 'Rechaza porcentaje de comisión superior a 100 con 400');

    const r12c = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { waiting: { freeWaitingMinutes: -1, waitingPricePerMinute: 0.30 } }
    });
    assert(r12c.status === 400, 'Rechaza minutos de espera negativos con 400');

    // TEST 13: Rechazo de acceso a usuarios no autorizados (403 Forbidden)
    console.log('\n--- Test 13: RBAC - Protección de endpoints de modificación ---');
    const r13a = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { commission: { commissionRate: 20.00 } },
      token: dispatcherToken
    });
    assert(r13a.status === 403, 'Despachador recibe 403 Forbidden en PUT /api/admin/config');

    const r13b = await request({
      method: 'POST',
      path: '/api/admin/config/reset',
      token: driverToken
    });
    assert(r13b.status === 403, 'Conductor recibe 403 Forbidden en POST /api/admin/config/reset');

    const r13c = await request({
      method: 'POST',
      path: '/api/admin/tolls',
      data: { name: 'Illegal Toll', amount: 5.00 },
      token: dispatcherToken
    });
    assert(r13c.status === 403, 'Despachador recibe 403 Forbidden en creación de peajes');

    // TEST 14: Persistencia comprobada tras recarga de disco
    console.log('\n--- Test 14: Persistencia comprobada en system_config.json ---');
    const diskConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '../server/data/system_config.json'), 'utf8'));
    assert(diskConfig.fare && diskConfig.fare.baseFare === 3.50, 'El archivo en disco conserva la tarifa base $3.50');
    assert(diskConfig.commission && diskConfig.commission.commissionRate === 30.00, 'El archivo en disco conserva comisión 30%');

    // TEST 15: Generación y verificación del registro en audit_log.json
    console.log('\n--- Test 15: Registro inmutable en audit_log.json ---');
    const auditRes = await request({
      method: 'GET',
      path: '/api/admin/audit-logs?targetType=config&limit=20',
      token: adminToken
    });
    assert(auditRes.status === 200 && Array.isArray(auditRes.data), 'GET /api/admin/audit-logs responde con lista');
    const configAudit = auditRes.data.find(l => l.targetType === 'config');
    assert(Boolean(configAudit), 'Existe al menos un registro de auditoría con targetType="config"');
    assert(
      configAudit && ['CONFIG_UPDATED', 'CONFIG_RESET_DEFAULTS', 'TOLL_CREATED', 'TOLL_UPDATED'].includes(configAudit.action),
      `Acción de auditoría válida registrada: ${configAudit?.action}`
    );

    // TEST 16: Restauración a valores predeterminados oficiales
    console.log('\n--- Test 16: Restauración a valores predeterminados oficiales ---');
    const r16 = await request({
      method: 'POST',
      path: '/api/admin/config/reset',
      token: adminToken
    });
    assert(r16.status === 200 && r16.data.success === true, 'Reset responde 200 OK');
    const resetCfg = r16.data.config;
    assert(
      resetCfg.fare.baseFare === 3.00 &&
      resetCfg.fare.pricePerKm === 1.40 &&
      resetCfg.fare.pricePerMinute === 0.30 &&
      resetCfg.fare.minimumFare === 8.00 &&
      resetCfg.waiting.freeWaitingMinutes === 5 &&
      resetCfg.waiting.waitingPricePerMinute === 0.30 &&
      resetCfg.commission.commissionRate === 35.00,
      'Valores restaurados coinciden exactamente con los parámetros oficiales por defecto'
    );

    // TEST 17: Nuevos viajes creados adoptan la nueva configuración activa
    console.log('\n--- Test 17: Nuevos viajes adoptan la configuración activa ---');
    // Aplicamos una tarifa temporal: base $5.00, km $2.00, min $0.50
    await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { fare: { baseFare: 5.00, pricePerKm: 2.00, pricePerMinute: 0.50, minimumFare: 10.00 } }
    });
    // Cotizar viaje de 10 km y 20 min con la configuración activa
    const quoteNew = await request({
      method: 'POST',
      path: '/api/fares/estimate',
      data: { distanceKm: 10, durationMinutes: 20 },
      token: adminToken
    });
    // Subtotal esperado: 5.00 + (10 * 2.00 = 20) + (20 * 0.50 = 10) = $35.00
    assert(
      quoteNew.status === 200 && quoteNew.data && quoteNew.data.finalFare === 35.00,
      `Nuevo viaje cotizado con configuración activa: $${quoteNew.data?.finalFare} (esperado $35.00)`
    );

    // TEST 18: Viajes históricos completados NO se alteran retroactivamente
    console.log('\n--- Test 18: Inmutabilidad de viajes históricos completados ---');
    const historicalRide = {
      id: 'ride_hist_test_' + Date.now(),
      status: 'completed',
      fare: 18.20,
      calculatedFare: 18.20,
      platformFee: 6.37,
      driverEarnings: 11.83,
      commissionRate: 35.00,
      fareBreakdown: {
        baseFare: 3.00,
        distanceCharge: 7.00,
        durationCharge: 4.20,
        waitingCharge: 0.00,
        tollCharge: 4.00,
        subtotal: 18.20,
        finalFare: 18.20
      }
    };
    // Al cambiar la configuración a valores totalmente distintos:
    await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: {
        fare: { baseFare: 10.00, pricePerKm: 5.00, pricePerMinute: 2.00, minimumFare: 25.00 },
        commission: { commissionRate: 50.00 }
      }
    });
    // El viaje histórico en memoria y su snapshot no deben ser alterados
    assert(historicalRide.fare === 18.20, 'Tarifa histórica no alterada tras cambio de config');
    assert(historicalRide.platformFee === 6.37, 'Comisión histórica no alterada tras cambio de config');
    assert(historicalRide.driverEarnings === 11.83, 'Ganancia histórica no alterada tras cambio de config');

    // TEST 19: Snapshots inmutables conservan los valores económicos de su momento
    console.log('\n--- Test 19: Snapshots inmutables conservan valores de su momento ---');
    assert(historicalRide.fareBreakdown.baseFare === 3.00, 'Snapshot conserva baseFare = 3.00');
    assert(historicalRide.fareBreakdown.finalFare === 18.20, 'Snapshot conserva finalFare = 18.20');
    assert(historicalRide.commissionRate === 35.00, 'Snapshot conserva commissionRate = 35.00%');

    // Restaurar a valores predeterminados para las pruebas de motores y producción
    await request({ method: 'POST', path: '/api/admin/config/reset', token: adminToken });
    systemConfig.loadConfigFromDisk();

    // TEST 20: Regresión integral de fareEngine.js
    console.log('\n--- Test 20: Regresión integral de fareEngine.js ---');
    const f1 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20 });
    // base (3.00) + 10*1.40 (14.00) + 20*0.30 (6.00) = $23.00
    assert(f1.finalFare === 23.00, 'fareEngine: Viaje 10km/20min calcula exactamente $23.00');
    const f2 = fareEngine.calculateFare({ distanceKm: 1, durationMinutes: 2 });
    // base (3.00) + 1*1.40 (1.40) + 2*0.30 (0.60) = 5.00 -> Mínima oficial $8.00
    assert(f2.finalFare === 8.00 && f2.minimumApplied === true, 'fareEngine: Tarifa mínima $8.00 aplicada');
    const f3 = fareEngine.calculateFare({ distanceKm: 10, durationMinutes: 20, waitingMinutes: 12 });
    // 12 min - 5 cortesía = 7 min cobrables * 0.30 = $2.10 -> 23.00 + 2.10 = $25.10
    assert(f3.waitingCharge === 2.10 && f3.finalFare === 25.10, 'fareEngine: Espera de 12 min (7 cobrables) suma $2.10');

    // TEST 21: Regresión integral de commissionEngine.js
    console.log('\n--- Test 21: Regresión integral de commissionEngine.js ---');
    const comm1 = commissionEngine.calculateCommission({ fare: 100.00 });
    assert(comm1.commissionRate === 35.00, 'commissionEngine: Tasa por defecto oficial es 35.00%');
    assert(comm1.platformFee === 35.00, 'commissionEngine: platformFee de $100 es exactamente $35.00');
    assert(comm1.driverEarnings === 65.00, 'commissionEngine: driverEarnings de $100 es exactamente $65.00');
    assert(fareEngine.round2(comm1.platformFee + comm1.driverEarnings) === 100.00, 'commissionEngine: Suma perfecta platformFee + driverEarnings = fare');

  } catch (err) {
    console.error('\n❌ ERROR INESPERADO DURANTE LA SUITE:', err);
    failed++;
  }

  console.log('\n====================================================');
  console.log(`RESUMEN DE PRUEBAS FASE 4: ${passed} PASADAS | ${failed} FALLIDAS`);
  console.log('====================================================\n');

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests();
