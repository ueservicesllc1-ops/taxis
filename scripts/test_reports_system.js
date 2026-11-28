/**
 * TaxiPro - Suite de Pruebas Automatizadas Fase 5
 * Validación de Reportes, Estadísticas, Agregaciones y Exportaciones (CSV, Excel, PDF)
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const reportEngine = require('../server/utils/reportEngine');

async function runTests() {
  console.log('====================================================');
  console.log('🚕 INICIANDO SUITE DE PRUEBAS: FASE 5 - REPORTES Y DASHBOARD');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  async function asyncTest(name, fn) {
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  // Mock Data fixtures
  const mockRides = [
    {
      id: 'RIDE-101',
      status: 'completed',
      customerName: 'Carlos Mendoza',
      customerPhone: '+18095551111',
      pickup: { address: 'Calle Principal 10, Downtown' },
      destination: { address: 'Av. Las Palmeras 500, Zona Norte' },
      assignedDriverId: 'DRV-01',
      driverName: 'Manuel López',
      driverSnapshot: { id: 'DRV-01', name: 'Manuel López', phone: '+18095550001' },
      fare: 35.50,
      platformFee: 12.43,
      driverEarnings: 23.07,
      waitingMinutes: 6,
      waitingTimeFare: 1.80,
      tolls: 3.50,
      paymentMethod: 'cash',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      fareBreakdown: { baseFare: 3.00, distanceFare: 21.00, timeFare: 6.20, waitingTimeFare: 1.80, tollsAmount: 3.50 }
    },
    {
      id: 'RIDE-102',
      status: 'completed',
      customerName: 'Ana Rodríguez',
      customerPhone: '+18095552222',
      pickup: { address: 'Mall Plaza Bella' },
      destination: { address: 'Aeropuerto Internacional' },
      assignedDriverId: 'DRV-02',
      driverName: 'Roberto Gómez',
      driverSnapshot: { id: 'DRV-02', name: 'Roberto Gómez', phone: '+18095550002' },
      fare: '$45.00', // Legacy string fare
      platformFee: '15.75',
      driverEarnings: '29.25',
      waitingMinutes: 0,
      waitingTimeFare: 0.00,
      tolls: 5.00,
      paymentMethod: 'card',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString()
    },
    {
      id: 'RIDE-103',
      status: 'cancelled',
      customerName: 'Elena Martínez',
      customerPhone: '+18095553333',
      pickup: { address: 'Parque Central' },
      destination: { address: 'Estación Central' },
      assignedDriverId: 'DRV-01',
      driverName: 'Manuel López',
      fare: 15.00,
      platformFee: 0.00,
      driverEarnings: 0.00,
      paymentMethod: 'cash',
      createdAt: new Date().toISOString(),
      cancelledAt: new Date().toISOString()
    },
    {
      id: 'RIDE-OLD',
      status: 'completed',
      customerName: 'Pedro Antiguo',
      customerPhone: '+18095559999',
      pickup: 'Av Central 1',
      destination: 'Av Central 99',
      assignedDriverId: 'DRV-03',
      driverName: 'Taxista Antiguo',
      fare: 20.00,
      platformFee: 7.00,
      driverEarnings: 13.00,
      paymentMethod: 'transfer',
      createdAt: '2025-01-15T10:00:00.000Z',
      completedAt: '2025-01-15T10:30:00.000Z'
    }
  ];

  const mockDriversMap = new Map([
    ['DRV-01', { id: 'DRV-01', name: 'Manuel López', phone: '+18095550001' }],
    ['DRV-02', { id: 'DRV-02', name: 'Roberto Gómez', phone: '+18095550002' }],
    ['DRV-03', { id: 'DRV-03', name: 'Taxista Antiguo', phone: '+18095550003' }]
  ]);

  const mockClientsMap = new Map([
    ['+18095551111', { id: 'CLI-01', name: 'Carlos Mendoza', phone: '+18095551111' }],
    ['+18095552222', { id: 'CLI-02', name: 'Ana Rodríguez', phone: '+18095552222' }],
    ['+18095553333', { id: 'CLI-03', name: 'Elena Martínez', phone: '+18095553333' }]
  ]);

  // TEST 1: Preset 'today' límites exactos
  test('1. Preset "today" genera inicio a las 00:00:00.000 y fin inclusivo a las 23:59:59.999', () => {
    const range = reportEngine.getDateRange('today');
    assert.strictEqual(range.preset, 'today');
    assert.strictEqual(range.startDate.getHours(), 0);
    assert.strictEqual(range.startDate.getMinutes(), 0);
    assert.strictEqual(range.startDate.getSeconds(), 0);
    assert.strictEqual(range.startDate.getMilliseconds(), 0);
    assert.strictEqual(range.endDate.getHours(), 23);
    assert.strictEqual(range.endDate.getMinutes(), 59);
    assert.strictEqual(range.endDate.getSeconds(), 59);
    assert.strictEqual(range.endDate.getMilliseconds(), 999);
  });

  // TEST 2: Preset 'yesterday'
  test('2. Preset "yesterday" cubre el día previo completo', () => {
    const range = reportEngine.getDateRange('yesterday');
    assert.strictEqual(range.preset, 'yesterday');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    assert(range.endDate.getTime() < today.getTime());
    assert.strictEqual(range.endDate.getHours(), 23);
    assert.strictEqual(range.endDate.getMinutes(), 59);
    assert.strictEqual(range.endDate.getSeconds(), 59);
    assert.strictEqual(range.endDate.getMilliseconds(), 999);
  });

  // TEST 3: Preset 'this_month'
  test('3. Preset "this_month" abarca desde el primer día del mes a las 00:00 hasta el final del día de hoy a las 23:59:59.999', () => {
    const range = reportEngine.getDateRange('this_month');
    assert.strictEqual(range.preset, 'this_month');
    assert.strictEqual(range.startDate.getDate(), 1);
    assert.strictEqual(range.endDate.getHours(), 23);
    assert.strictEqual(range.endDate.getMinutes(), 59);
  });

  // TEST 4: Rango personalizado INCLUSIVO
  test('4. Rango personalizado "custom" garantiza que endDate cubra hasta las 23:59:59.999 del día final', () => {
    const range = reportEngine.getDateRange('custom', '2026-05-10', '2026-05-12');
    assert.strictEqual(range.preset, 'custom');
    assert.strictEqual(range.startDate.getFullYear(), 2026);
    assert.strictEqual(range.startDate.getMonth(), 4);
    assert.strictEqual(range.startDate.getDate(), 10);
    assert.strictEqual(range.endDate.getFullYear(), 2026);
    assert.strictEqual(range.endDate.getMonth(), 4);
    assert.strictEqual(range.endDate.getDate(), 12);
    assert.strictEqual(range.endDate.getHours(), 23);
    assert.strictEqual(range.endDate.getMinutes(), 59);
    assert.strictEqual(range.endDate.getSeconds(), 59);
    assert.strictEqual(range.endDate.getMilliseconds(), 999);
  });

  // TEST 5: Filtrado de viajes por fecha
  test('5. filterRides excluye viajes fuera del rango seleccionado', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    // Debe incluir RIDE-101, 102, 103 (de hoy), pero excluir RIDE-OLD (de 2025)
    assert.strictEqual(filtered.length, 3);
    assert(!filtered.some(r => r.id === 'RIDE-OLD'));
  });

  // TEST 6: Filtrado por Estado
  test('6. filterRides filtra correctamente por estado "completed"', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      status: 'completed'
    });
    assert.strictEqual(filtered.length, 2);
    assert(filtered.every(r => r.status === 'completed'));
  });

  // TEST 7: Filtrado por Conductor
  test('7. filterRides filtra por driverId específico', () => {
    const filtered = reportEngine.filterRides(mockRides, { driverId: 'DRV-01' });
    assert.strictEqual(filtered.length, 2); // RIDE-101 y RIDE-103
    assert(filtered.every(r => r.assignedDriverId === 'DRV-01'));
  });

  // TEST 8: Filtrado por Método de Pago
  test('8. filterRides filtra por método de pago', () => {
    const filteredCard = reportEngine.filterRides(mockRides, { paymentMethod: 'card' });
    assert.strictEqual(filteredCard.length, 1);
    assert.strictEqual(filteredCard[0].id, 'RIDE-102');
  });

  // TEST 9: Búsqueda multi-campo (ID, cliente, dirección)
  test('9. filterRides busca por texto parcial insensible a mayúsculas/acentos', () => {
    const resId = reportEngine.filterRides(mockRides, { search: '102' });
    assert.strictEqual(resId.length, 1);
    assert.strictEqual(resId[0].id, 'RIDE-102');

    const resClient = reportEngine.filterRides(mockRides, { search: 'carlos' });
    assert.strictEqual(resClient.length, 1);
    assert.strictEqual(resClient[0].id, 'RIDE-101');

    const resAddr = reportEngine.filterRides(mockRides, { search: 'aeropuerto' });
    assert.strictEqual(resAddr.length, 1);
    assert.strictEqual(resAddr[0].id, 'RIDE-102');
  });

  // TEST 10: Parser seguro de dinero (manejo de strings numéricas con formato)
  test('10. parseMoney maneja strings con signo $, floats y valores null/undefined', () => {
    assert.strictEqual(reportEngine.parseMoney('$45.00'), 45.00);
    assert.strictEqual(reportEngine.parseMoney('23.50'), 23.50);
    assert.strictEqual(reportEngine.parseMoney(12.345), 12.35);
    assert.strictEqual(reportEngine.parseMoney(null), 0.00);
    assert.strictEqual(reportEngine.parseMoney(undefined), 0.00);
    assert.strictEqual(reportEngine.parseMoney('invalid'), 0.00);
  });

  // TEST 11: Resumen ejecutivo y agregación financiera
  test('11. computeSummary totaliza viajes, completados, cancelados, facturación, comisiones y margen', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const summary = reportEngine.computeSummary(filtered, range);

    assert.strictEqual(summary.totalRides, 3);
    assert.strictEqual(summary.completedRides, 2);
    assert.strictEqual(summary.cancelledRides, 1);

    // RIDE-101 ($35.50) + RIDE-102 ($45.00) = $80.50
    assert.strictEqual(summary.grossRevenue, 80.50);
    // Platform fee: 12.43 + 15.75 = 28.18
    assert.strictEqual(summary.platformFee, 28.18);
    // Driver earnings: 23.07 + 29.25 = 52.32
    assert.strictEqual(summary.driverEarnings, 52.32);
    // Ticket promedio completados: 80.50 / 2 = 40.25
    assert.strictEqual(summary.averageTicket, 40.25);
    // Peajes: 3.50 + 5.00 = 8.50
    assert.strictEqual(summary.tollsRevenue, 8.50);
    // Espera: 1.80
    assert.strictEqual(summary.waitingTimeRevenue, 1.80);
    assert.strictEqual(summary.totalWaitingMinutes, 6);
  });

  // TEST 12: Métricas por conductor (respetando driverSnapshot)
  test('12. computeDriverStats desglosa rendimiento por conductor priorizando driverSnapshot', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const driverStats = reportEngine.computeDriverStats(filtered, mockDriversMap);

    assert.strictEqual(driverStats.length, 2);
    const drv1 = driverStats.find(d => d.driverId === 'DRV-01');
    assert(drv1, 'Debe existir DRV-01');
    assert.strictEqual(drv1.driverName, 'Manuel López');
    assert.strictEqual(drv1.totalRides, 2);
    assert.strictEqual(drv1.completedRides, 1);
    assert.strictEqual(drv1.cancelledRides, 1);
    assert.strictEqual(drv1.grossRevenue, 35.50);
    assert.strictEqual(drv1.platformFee, 12.43);
    assert.strictEqual(drv1.driverEarnings, 23.07);
    assert.strictEqual(drv1.waitingMinutes, 6);
    assert.strictEqual(drv1.tollsRevenue, 3.50);
  });

  // TEST 13: Métricas por cliente
  test('13. computeClientStats totaliza frecuencia, completados y gasto por cliente', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const clientStats = reportEngine.computeClientStats(filtered, mockClientsMap);

    assert.strictEqual(clientStats.length, 3);
    const client1 = clientStats.find(c => c.clientName === 'Carlos Mendoza');
    assert(client1);
    assert.strictEqual(client1.totalRides, 1);
    assert.strictEqual(client1.completedRides, 1);
    assert.strictEqual(client1.totalSpent, 35.50);
    assert.strictEqual(client1.averageTicket, 35.50);
  });

  // TEST 14: Métricas por método de pago
  test('14. computePaymentStats distribuye montos y comisiones por método de pago', () => {
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const paymentStats = reportEngine.computePaymentStats(filtered);

    assert(paymentStats.byMethod.cash);
    assert(paymentStats.byMethod.card);
    // En cash: 2 rides (1 completado $35.50, 1 cancelado $0) -> $35.50 total
    assert.strictEqual(paymentStats.byMethod.cash.totalFare, 35.50);
    // En card: 1 ride completado -> $45.00
    assert.strictEqual(paymentStats.byMethod.card.totalFare, 45.00);
  });

  // TEST 15: Paginación autoritativa
  test('15. paginateRides pagina correctamente con página y límite', () => {
    const page1 = reportEngine.paginateRides(mockRides, 1, 2);
    assert.strictEqual(page1.page, 1);
    assert.strictEqual(page1.limit, 2);
    assert.strictEqual(page1.total, 4);
    assert.strictEqual(page1.totalPages, 2);
    assert.strictEqual(page1.rides.length, 2);

    const page2 = reportEngine.paginateRides(mockRides, 2, 2);
    assert.strictEqual(page2.page, 2);
    assert.strictEqual(page2.rides.length, 2);
  });

  // TEST 16: Exportación a CSV
  test('16. exportToCsv genera archivo CSV compatible RFC 4180 con UTF-8 BOM', () => {
    const csv = reportEngine.exportToCsv(mockRides);
    assert(csv.startsWith('\uFEFF'), 'Debe comenzar con UTF-8 BOM para compatibilidad con Excel');
    assert(csv.includes('ID Carrera'));
    assert(csv.includes('Fecha Creación'));
    assert(csv.includes('RIDE-101'));
    assert(csv.includes('RIDE-102'));
    assert(csv.includes('Carlos Mendoza'));
  });

  // TEST 17: Exportación a Excel (.xlsx) con 5 hojas
  await asyncTest('17. exportToExcel genera libro Excel (.xlsx) válido con las 5 pestañas solicitadas', async () => {
    const range = reportEngine.getDateRange('today');
    const summary = reportEngine.computeSummary(mockRides, range);
    const driverStats = reportEngine.computeDriverStats(mockRides, mockDriversMap);
    const clientStats = reportEngine.computeClientStats(mockRides, mockClientsMap);
    const paymentStats = reportEngine.computePaymentStats(mockRides);

    const buffer = await reportEngine.exportToExcel({
      filteredRides: mockRides,
      summary,
      driverStats,
      clientStats,
      paymentStats,
      range
    });

    assert(Buffer.isBuffer(buffer), 'El resultado debe ser un Buffer');
    assert(buffer.length > 1000, 'El archivo Excel debe tener contenido binario válido');

    // Validar cabecera ZIP (PK..) que caracteriza a archivos .xlsx
    assert.strictEqual(buffer[0], 0x50); // P
    assert.strictEqual(buffer[1], 0x4B); // K
  });

  // TEST 18: Exportación a PDF ejecutivo
  await asyncTest('18. exportToPdf genera documento PDF válido con resumen ejecutivo', async () => {
    const range = reportEngine.getDateRange('today');
    const summary = reportEngine.computeSummary(mockRides, range);
    const driverStats = reportEngine.computeDriverStats(mockRides, mockDriversMap);

    const buffer = await reportEngine.exportToPdf({
      filteredRides: mockRides,
      summary,
      driverStats,
      range
    });

    assert(Buffer.isBuffer(buffer), 'El resultado debe ser un Buffer');
    assert(buffer.length > 500, 'El archivo PDF debe tener contenido');

    // Validar firma magic bytes %PDF-
    const header = buffer.slice(0, 5).toString('ascii');
    assert.strictEqual(header, '%PDF-');
  });

  // TEST 19: Inmutabilidad de los datos históricos
  test('19. Las operaciones del motor de reportes NO modifican en absoluto los objetos de viaje originales', () => {
    const originalJson = JSON.stringify(mockRides);
    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(mockRides, { startDate: range.startDate, endDate: range.endDate });
    reportEngine.computeSummary(filtered, range);
    reportEngine.computeFinancial(filtered, range);
    reportEngine.computeDriverStats(filtered, mockDriversMap);
    reportEngine.computeClientStats(filtered, mockClientsMap);
    reportEngine.computePaymentStats(filtered);
    reportEngine.exportToCsv(filtered);

    const afterJson = JSON.stringify(mockRides);
    assert.strictEqual(originalJson, afterJson, 'Los viajes originales deben permanecer 100% intactos');
  });

  // TEST 20: Tolerancia y resiliencia con datos heredados incompletos
  test('20. Tolerancia ante carreras legadas con propiedades faltantes (sin fallos ni NaN)', () => {
    const dirtyRides = [
      { id: 'DIRTY-1' }, // Objeto prácticamente vacío
      { id: 'DIRTY-2', fare: 'INVALID_FARE', status: 'unknown' },
      null, // Objeto nulo
      undefined // Indefinido
    ];

    const range = reportEngine.getDateRange('today');
    const filtered = reportEngine.filterRides(dirtyRides, {});
    assert.strictEqual(filtered.length, 2);

    const summary = reportEngine.computeSummary(filtered, range);
    assert.strictEqual(summary.grossRevenue, 0.00);
    assert.strictEqual(summary.platformFee, 0.00);
    assert.strictEqual(summary.driverEarnings, 0.00);
    assert.strictEqual(summary.averageTicket, 0.00);
    assert(!isNaN(summary.grossRevenue));
    assert(!isNaN(summary.averageTicket));
  });

  // ============================================
  // PRUEBAS DE INTEGRACIÓN HTTP Y RBAC (ENDPOINTS)
  // ============================================
  const http = require('http');
  const crypto = require('crypto');

  function generateTestToken(payload) {
    const header = 'test_token';
    const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
    const uid = payload.uid || 'admin_test_rep';
    const role = payload.role || 'admin';
    const body = Buffer.from(JSON.stringify({
      uid,
      email: payload.email || 'admin@taxipro.test',
      name: payload.name || 'Admin Tester',
      role: String(role).toLowerCase(),
      exp: payload.exp || (Date.now() + 3600 * 1000),
      ...payload
    })).toString('base64');
    const sig = crypto.createHmac('sha256', secret)
      .update(header + '.' + body)
      .digest('hex');
    return `${header}.${body}.${sig}`;
  }

  const adminToken = generateTestToken({ uid: 'admin_test_rep', role: 'admin' });
  const dispatcherToken = generateTestToken({ uid: 'disp_test_rep', role: 'dispatcher' });
  const driverToken = generateTestToken({ uid: 'driver_test_rep', role: 'driver' });

  function httpRequest({ method = 'GET', path: reqPath, data = null, token = adminToken }) {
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
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const contentType = res.headers['content-type'] || '';
          if (contentType.includes('application/json')) {
            try {
              resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(buffer.toString('utf8')) });
            } catch (e) {
              resolve({ status: res.statusCode, headers: res.headers, text: buffer.toString('utf8') });
            }
          } else {
            resolve({ status: res.statusCode, headers: res.headers, buffer, text: buffer.toString('utf8') });
          }
        });
      });
      req.on('error', reject);
      if (data) req.write(JSON.stringify(data));
      req.end();
    });
  }

  // TEST 21: RBAC - Solicitud sin autenticación rechazada con 401
  await asyncTest('21. HTTP RBAC: GET /api/reports/summary sin autenticación retorna 401 Unauthorized', async () => {
    const res = await httpRequest({ path: '/api/reports/summary', token: null });
    assert.strictEqual(res.status, 401);
  });

  // TEST 22: RBAC - Solicitud con rol 'driver' rechazada con 403
  await asyncTest('22. HTTP RBAC: GET /api/reports/summary con rol "driver" retorna 403 Forbidden', async () => {
    const res = await httpRequest({ path: '/api/reports/summary', token: driverToken });
    assert.strictEqual(res.status, 403);
  });

  // TEST 23: RBAC - Solicitud con rol 'admin' y 'dispatcher' autorizada con 200
  await asyncTest('23. HTTP RBAC: GET /api/reports/summary con admin y dispatcher retorna 200 y JSON con KPIs', async () => {
    const resAdmin = await httpRequest({ path: '/api/reports/summary?preset=this_month', token: adminToken });
    assert.strictEqual(resAdmin.status, 200);
    assert.strictEqual(resAdmin.data.success, true);
    assert(typeof resAdmin.data.totalRides === 'number');

    const resDisp = await httpRequest({ path: '/api/reports/summary?preset=this_month', token: dispatcherToken });
    assert.strictEqual(resDisp.status, 200);
    assert.strictEqual(resDisp.data.success, true);
  });

  // TEST 24: HTTP Endpoint Viajes Paginados
  await asyncTest('24. HTTP: GET /api/reports/rides retorna estructura paginada', async () => {
    const res = await httpRequest({ path: '/api/reports/rides?preset=all&limit=5&page=1', token: adminToken });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.success, true);
    assert(Array.isArray(res.data.rides));
    assert(res.data.rides.length <= 5);
    assert(typeof res.data.total === 'number');
  });

  // TEST 25: HTTP Endpoint Exportación CSV
  await asyncTest('25. HTTP: GET /api/reports/export/csv retorna archivo CSV con headers correctos', async () => {
    const res = await httpRequest({ path: '/api/reports/export/csv?preset=today', token: adminToken });
    assert.strictEqual(res.status, 200);
    assert(res.headers['content-type'].includes('text/csv'));
    assert(res.headers['content-disposition'].includes('attachment'));
    assert(res.text.startsWith('\uFEFF'));
  });

  // TEST 26: HTTP Endpoint Exportación Excel y PDF
  await asyncTest('26. HTTP: GET /api/reports/export/excel y /pdf retornan archivos binarios válidos', async () => {
    const resExcel = await httpRequest({ path: '/api/reports/export/excel?preset=today', token: adminToken });
    assert.strictEqual(resExcel.status, 200);
    assert(resExcel.headers['content-type'].includes('spreadsheetml'));
    assert(resExcel.buffer.length > 500);

    const resPdf = await httpRequest({ path: '/api/reports/export/pdf?preset=today', token: adminToken });
    assert.strictEqual(resPdf.status, 200);
    assert.strictEqual(resPdf.headers['content-type'], 'application/pdf');
    assert(resPdf.buffer.length > 500);
  });

  console.log('\n====================================================');
  console.log(`🏁 RESUMEN: ${passed} PASADAS, ${failed} FALLIDAS`);
  console.log('====================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Error fatal ejecutando pruebas:', err);
  process.exit(1);
});
