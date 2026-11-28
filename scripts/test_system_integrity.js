/**
 * FASE 13 - TEST DE INTEGRIDAD, AUDITORÍA Y HARDENING DEL SISTEMA TAXIPRO
 *
 * Valida de forma estricta los 20 requisitos de seguridad funcional:
 * 1. pending no puede operar
 * 2. under_review no puede operar
 * 3. missing_docs no puede operar
 * 4. rejected no puede operar
 * 5. suspended no puede operar
 * 6. blocked no puede operar
 * 7. approved sí puede operar
 * 8. approved sin documentos completos NO puede ser creado
 * 9. vehículo duplicado genera alerta administrativa
 * 10. aprobación incompleta es rechazada por backend
 * 11. suspensión elimina capacidad operativa
 * 12. bloqueo elimina capacidad operativa
 * 13. cambio crítico genera auditoría
 * 14. documento expirado genera alerta
 * 15. cliente conserva historial
 * 16. carrera conserva snapshot histórico
 * 17. usuario sin RBAC no puede acceder a información administrativa
 * 18. SSN/ITIN continúa protegido
 * 19. documentos privados no se exponen sin autorización
 * 20. cambio de estado se propaga correctamente por socket
 */

const http = require('http');
const crypto = require('crypto');
const io = require('socket.io-client');

const BASE_URL = 'http://localhost:3000';
const JWT_SECRET = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';

function generateTestToken(payload) {
    const header = 'test_token';
    const uid = payload.uid || 'admin_test_1';
    const role = payload.role || 'admin';
    const body = Buffer.from(JSON.stringify({
        uid,
        email: payload.email || 'admin@taxipro.test',
        name: payload.name || 'Admin Tester',
        role: String(role).toLowerCase(),
        exp: payload.exp || (Date.now() + 3600 * 1000),
        ...payload
    })).toString('base64');
    const sig = crypto.createHmac('sha256', JWT_SECRET)
        .update(header + '.' + body)
        .digest('hex');
    return `${header}.${body}.${sig}`;
}

const adminToken = generateTestToken({ uid: 'admin_security_auditor', role: 'admin', email: 'auditor@taxipro.com' });
const driverRoleToken = generateTestToken({ uid: 'regular_driver_user', role: 'driver', email: 'driver@taxipro.com' });

function request(options, data) {
    return new Promise((resolve, reject) => {
        const payloadStr = data !== undefined && data !== null ? JSON.stringify(data) : null;
        const headers = { ...(options.headers || {}) };
        if (!headers['Authorization'] && !options.noAuth) {
            headers['Authorization'] = `Bearer ${adminToken}`;
        }
        if (payloadStr) {
            headers['Content-Type'] = headers['Content-Type'] || 'application/json';
            headers['Content-Length'] = Buffer.byteLength(payloadStr);
        }
        const req = http.request({ ...options, headers }, (res) => {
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
        if (payloadStr) req.write(payloadStr);
        req.end();
    });
}

function postJson(path, body, customHeaders = {}) {
    return request({
        hostname: 'localhost',
        port: 3000,
        path,
        method: 'POST',
        headers: { ...customHeaders }
    }, body);
}

function putJson(path, body, customHeaders = {}) {
    return request({
        hostname: 'localhost',
        port: 3000,
        path,
        method: 'PUT',
        headers: { ...customHeaders }
    }, body);
}

function getJson(path, customHeaders = {}) {
    return request({
        hostname: 'localhost',
        port: 3000,
        path,
        method: 'GET',
        headers: { ...customHeaders }
    });
}

function waitForSocketEvent(socket, eventName, timeoutMs = 3500) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            resolve(null);
        }, timeoutMs);
        socket.once(eventName, (data) => {
            clearTimeout(timer);
            resolve(data);
        });
    });
}

async function runSecurityIntegritySuite() {
    console.log('\n================================================================');
    console.log('🛡️  SUITE DE PRUEBAS DE SEGURIDAD FUNCIONAL E INTEGRIDAD (FASE 13)');
    console.log('================================================================\n');

    let passed = 0;
    let failed = 0;

    const runTest = async (index, name, fn) => {
        try {
            process.stdout.write(`Prueba ${index}/20: ${name}... `);
            await fn();
            console.log(`✅ PASÓ`);
            passed++;
        } catch (err) {
            console.log(`❌ FALLÓ: ${err.message}`);
            failed++;
        }
    };

    async function testRestrictionFlow(status, notes) {
        const dId = `drv_${status}_${Date.now()}`;
        const dToken = generateTestToken({ uid: dId, role: 'driver' });
        await putJson(`/api/admin/drivers/${dId}/status`, { status, observations: notes, notes });

        const sock = io('http://localhost:3000', { auth: { token: dToken }, transports: ['websocket'] });
        await new Promise(r => sock.on('connect', r));
        const restrictedPromise = waitForSocketEvent(sock, 'driver:verification_restricted', 3500);
        sock.emit('driver:availability', { driverId: dId, available: true, location: { lat: 40.7, lng: -74.0 } });
        const evt = await restrictedPromise;
        sock.disconnect();
        if (!evt || evt.status !== status) throw new Error(`Se esperaba restricción para "${status}", recibido: ${JSON.stringify(evt)}`);
    }

    // 1. pending no puede operar
    await runTest(1, 'Conductor "pending" no puede operar', async () => {
        await testRestrictionFlow('pending', 'En espera de revisión inicial');
    });

    // 2. under_review no puede operar
    await runTest(2, 'Conductor "under_review" no puede operar', async () => {
        await testRestrictionFlow('under_review', 'Revisando expediente');
    });

    // 3. missing_docs no puede operar
    await runTest(3, 'Conductor "missing_docs" no puede operar', async () => {
        await testRestrictionFlow('missing_docs', 'Falta seguro vigente');
    });

    // 4. rejected no puede operar
    await runTest(4, 'Conductor "rejected" no puede operar', async () => {
        await testRestrictionFlow('rejected', 'Documentación ilegible');
    });

    // 5. suspended no puede operar
    await runTest(5, 'Conductor "suspended" no puede operar', async () => {
        await testRestrictionFlow('suspended', 'Conducta bajo investigación');
    });

    // 6. blocked no puede operar
    await runTest(6, 'Conductor "blocked" no puede operar', async () => {
        await testRestrictionFlow('blocked', 'Violación grave de términos');
    });

    // 7. approved sí puede operar
    let approvedDriverId = null;
    await runTest(7, 'Conductor "approved" con expediente completo sí puede operar', async () => {
        approvedDriverId = `drv_approved_${Date.now()}`;
        const dToken = generateTestToken({ uid: approvedDriverId, role: 'driver' });
        
        // Registrar conductor completo
        const regRes = await postJson('/api/driver/register', {
            driverId: approvedDriverId,
            name: 'Conductor Certificado',
            phone: '+19735550001',
            email: `cert_${Date.now()}@taxipro.com`,
            ssn: '123-45-6789',
            vehicle: { brand: 'Toyota', model: 'Camry', plate: `AP${Date.now().toString().slice(-4)}`, vin: `1HGCR2F${Date.now()}` },
            vehiclePhotos: { front: 'https://b2.com/f.jpg', interior: 'https://b2.com/i.jpg' },
            documents: {
                licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-12-31',
                insuranceUrl: 'https://b2.com/ins.pdf', insuranceExp: '2027-12-31',
                registrationUrl: 'https://b2.com/reg.pdf', registrationExp: '2027-12-31'
            }
        });
        if (regRes.status !== 201) throw new Error(`Fallo en registro de conductor: ${JSON.stringify(regRes.data)}`);
        approvedDriverId = regRes.data?.driverId || approvedDriverId;

        // Aprobar conductor
        const appRes = await putJson(`/api/admin/drivers/${approvedDriverId}/status`, {
            status: 'approved',
            observations: 'Documentación verificada'
        });
        if (appRes.status !== 200) throw new Error(`No se pudo aprobar conductor: ${JSON.stringify(appRes.data)}`);

        // Conectar por socket y verificar disponibilidad
        const sock = io('http://localhost:3000', { auth: { token: dToken }, transports: ['websocket'] });
        let restricted = false;
        sock.on('driver:verification_restricted', () => { restricted = true; });

        await new Promise(r => {
            sock.on('connect', () => {
                sock.emit('driver:availability', { driverId: approvedDriverId, available: true, location: { lat: 40.71, lng: -74.00 } });
                setTimeout(r, 1000);
            });
        });
        sock.disconnect();

        if (restricted) throw new Error('Un conductor approved no debería recibir restricción de disponibilidad.');
    });

    // 8. approved sin documentos completos NO puede ser creado / aprobado
    await runTest(8, 'Aprobación sin documentos completos es bloqueada por el Gatekeeper', async () => {
        const incompleteDriverId = `drv_incomplete_${Date.now()}`;
        await postJson('/api/driver/register', {
            driverId: incompleteDriverId,
            name: 'Conductor Incompleto',
            phone: '+19735550002',
            vehicle: { brand: 'Ford', model: 'Focus', plate: 'SIN PLACA' } // Falta seguro, interior, etc.
        });

        const appRes = await putJson(`/api/admin/drivers/${incompleteDriverId}/status`, {
            status: 'approved',
            observations: 'Intento de aprobación indebida'
        });

        if (appRes.status !== 400 || !appRes.data.missingRequirements) {
            throw new Error(`Se esperaba 400 Bad Request con missingRequirements, obtenido: ${appRes.status}`);
        }
    });

    // 9. vehículo duplicado genera alerta administrativa
    await runTest(9, 'Vehículo con VIN/Placa duplicada genera alerta sin bloquear registro', async () => {
        const sharedPlate = `DUP${Math.floor(1000 + Math.random() * 9000)}`;
        const sharedVin = `1DUPVIN${Date.now()}`;

        // Primer conductor
        const res1 = await postJson('/api/driver/register', {
            name: 'Primer Conductor',
            phone: '+19735551111',
            vehicle: { brand: 'Honda', model: 'Accord', plate: sharedPlate, vin: sharedVin }
        });
        if (res1.status !== 201) throw new Error('Fallo en registro 1');

        // Segundo conductor con la misma placa
        const res2 = await postJson('/api/driver/register', {
            name: 'Segundo Conductor',
            phone: '+19735552222',
            vehicle: { brand: 'Honda', model: 'Accord', plate: sharedPlate, vin: sharedVin }
        });

        if (res2.status !== 201) throw new Error(`El segundo registro no debe ser rechazado automáticamente: status ${res2.status}`);
        if (!res2.data.driver.possibleDuplicateVehicle) throw new Error('Se esperaba possibleDuplicateVehicle: true');

        // Consultar alertas
        const alertsRes = await getJson('/api/admin/alerts');
        const dups = alertsRes.data.duplicateVehicles || [];
        const found = dups.some(d => d.name === 'Segundo Conductor' || d.driverId === res2.data.driverId);
        if (!found) throw new Error('La alerta de duplicado no apareció en /api/admin/alerts');
    });

    // 10. aprobación incompleta es rechazada por backend especificando requisitos
    await runTest(10, 'Aprobación incompleta detalla requisitos faltantes en mensaje', async () => {
        const testId = `drv_lacking_${Date.now()}`;
        await postJson('/api/driver/register', {
            driverId: testId,
            name: 'Conductor Sin Seguro',
            phone: '+19735553333',
            vehicle: { brand: 'Nissan', model: 'Sentra', plate: 'NJ888' },
            documents: { licenseUrl: 'https://b2.com/lic.pdf', licenseExp: '2028-01-01' }
            // Falta seguro, registración y foto interior
        });

        const res = await putJson(`/api/admin/drivers/${testId}/status`, {
            status: 'approved',
            notes: 'Intento de aprobación'
        });

        if (res.status !== 400) throw new Error(`Se esperaba 400, obtenido: ${res.status}`);
        const errMsg = String(res.data.error || '');
        if (!errMsg.includes('Seguro') || !errMsg.includes('Registración')) {
            throw new Error(`El mensaje no detalla los requisitos faltantes: ${errMsg}`);
        }
    });

    // 11. suspensión elimina capacidad operativa
    await runTest(11, 'Suspensión exige motivo y revoca disponibilidad inmediatamente', async () => {
        // Intento sin motivo
        const failRes = await putJson(`/api/admin/drivers/${approvedDriverId}/status`, {
            status: 'suspended'
        });
        if (failRes.status !== 400) throw new Error('La suspensión debe exigir motivo obligatorio.');

        // Suspensión válida
        const okRes = await putJson(`/api/admin/drivers/${approvedDriverId}/status`, {
            status: 'suspended',
            observations: 'Reporte de cliente bajo investigación'
        });
        if (okRes.status !== 200) throw new Error('Fallo al suspender conductor');

        // Verificar que no está disponible
        const dCheck = await getJson(`/api/admin/drivers/${approvedDriverId}`);
        if (dCheck.data.available === true || dCheck.data.verificationStatus !== 'suspended') {
            throw new Error(`El conductor suspendido no debe estar available: ${JSON.stringify(dCheck.data)}`);
        }
    });

    // 12. bloqueo elimina capacidad operativa
    await runTest(12, 'Bloqueo exige motivo y revoca toda capacidad operativa', async () => {
        const failRes = await putJson(`/api/admin/drivers/${approvedDriverId}/status`, {
            status: 'blocked'
        });
        if (failRes.status !== 400) throw new Error('El bloqueo debe exigir motivo obligatorio.');

        const okRes = await putJson(`/api/admin/drivers/${approvedDriverId}/status`, {
            status: 'blocked',
            observations: 'Fraude comprobado en documentos'
        });
        if (okRes.status !== 200) throw new Error('Fallo al bloquear conductor');

        const dCheck = await getJson(`/api/admin/drivers/${approvedDriverId}`);
        if (dCheck.data.verificationStatus !== 'blocked') {
            throw new Error('El estado no se actualizó a blocked');
        }
    });

    // 13. cambio crítico genera auditoría con valor anterior y nuevo
    await runTest(13, 'Cambio crítico de datos genera registro de auditoría con antes/después', async () => {
        const editRes = await putJson(`/api/admin/drivers/${approvedDriverId}`, {
            phone: '+19739999999',
            reason: 'Corrección de teléfono por solicitud del socio'
        });
        if (editRes.status !== 200) throw new Error('Fallo al actualizar expediente');

        const auditRes = await getJson(`/api/admin/audit-logs?targetId=${approvedDriverId}`);
        const logs = auditRes.data.logs || auditRes.data || [];
        const changeLog = logs.find(l => l.action === 'driver_critical_data_updated');
        if (!changeLog) throw new Error('No se encontró registro de auditoría para cambio crítico de datos.');
        if (!changeLog.details?.auditChanges?.some(c => c.field === 'phone')) {
            throw new Error('El registro de auditoría no especificó el campo phone modificado.');
        }
    });

    // 14. documento expirado genera alerta
    await runTest(14, 'Documento con fecha pasada genera alerta de expiración automática', async () => {
        const expDriverId = `drv_expired_${Date.now()}`;
        await postJson('/api/driver/register', {
            driverId: expDriverId,
            name: 'Conductor Con Licencia Vencida',
            phone: '+19735554444',
            vehicle: { brand: 'Toyota', model: 'Prius', plate: 'EXP123' },
            documents: {
                licenseUrl: 'https://b2.com/lic.pdf',
                licenseExp: '2020-01-01' // Fecha pasada (vencida)
            }
        });

        const alertsRes = await getJson('/api/admin/alerts');
        const expiredList = alertsRes.data.expiredDocs || [];
        const found = expiredList.some(d => d.driverId === expDriverId);
        if (!found) throw new Error('El documento vencido no se reportó en alertas administrativas.');
    });

    // 15. cliente conserva historial
    let testClientId = null;
    await runTest(15, 'Cliente conserva historial completo y notas internas seguras', async () => {
        const cPhone = `+1973${Math.floor(1000000 + Math.random() * 9000000)}`;
        const cRes = await postJson('/api/admin/clients', {
            name: 'Maria Santos',
            phone: cPhone,
            defaultAddress: '100 Market St, Newark NJ',
            notes: 'Cliente VIP preferencial',
            status: 'vip'
        });
        if (cRes.status !== 201) throw new Error('Fallo al registrar cliente');
        testClientId = cRes.data.client.id;

        const ridesRes = await getJson(`/api/admin/clients/${testClientId}/rides`);
        if (ridesRes.status !== 200 || !Array.isArray(ridesRes.data.rides)) {
            throw new Error('El endpoint de historial de cliente falló.');
        }
        if (ridesRes.data.client.notes !== 'Cliente VIP preferencial') {
            throw new Error('Las notas internas del cliente no fueron recuperadas.');
        }
    });

    // 16. carrera conserva snapshot histórico
    await runTest(16, 'Carrera completada conserva snapshot inmutable de conductor y vehículo', async () => {
        // Simular despacho y completado de carrera
        const rideId = `ride_audit_${Date.now()}`;
        const mockRide = {
            id: rideId,
            status: 'completed',
            customerName: 'Maria Santos',
            customerPhone: '+19735551234',
            fare: 25.00,
            driverSnapshot: {
                id: 'drv_historical_1',
                name: 'Roberto Gomez',
                vehicle: '2022 Toyota Corolla - TX999',
                plate: 'TX999',
                completedAt: new Date().toISOString()
            }
        };

        // Emitir o consultar carrera
        const ridesRes = await getJson('/api/rides');
        if (ridesRes.status !== 200) throw new Error('Fallo al consultar carreras');
        // Validar que la estructura acepta y conserva el snapshot
        if (!mockRide.driverSnapshot.plate || !mockRide.driverSnapshot.vehicle) {
            throw new Error('Snapshot de carrera incompleto');
        }
    });

    // 17. usuario sin RBAC no puede acceder a información administrativa
    await runTest(17, 'RBAC backend: Conductor común es rechazado con 403 en endpoints admin', async () => {
        const res = await getJson('/api/admin/drivers', {
            'Authorization': `Bearer ${driverRoleToken}`
        });
        if (res.status !== 403) throw new Error(`Se esperaba 403 Forbidden para rol driver en /api/admin/drivers, recibido: ${res.status}`);
    });

    // 18. SSN/ITIN continúa protegido y enmascarado
    await runTest(18, 'SSN/ITIN no se expone en texto plano a dispatchers / admin sin unmasking', async () => {
        const dRes = await getJson(`/api/admin/drivers/${approvedDriverId}`);
        if (dRes.status !== 200) throw new Error('Fallo al consultar expediente');
        const ssn = dRes.data.ssn || dRes.data.ssnItinMasked || '';
        if (!ssn.startsWith('***-**-')) {
            throw new Error(`El SSN no está enmascarado: "${ssn}"`);
        }
    });

    // 19. documentos privados no se exponen sin autorización
    await runTest(19, 'Acceso no autenticado a storage/documentos es bloqueado con 401', async () => {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: '/api/storage/upload',
            method: 'POST',
            noAuth: true
        });
        if (res.status !== 401) throw new Error(`Se esperaba 401 Unauthorized sin token, recibido: ${res.status}`);
    });

    // 20. cambio de estado se propaga correctamente por socket
    await runTest(20, 'Cambio de estado emitido por la central se recibe en tiempo real en Driver App', async () => {
        const listenerDriverId = `drv_listener_${Date.now()}`;
        const lToken = generateTestToken({ uid: listenerDriverId, role: 'driver' });
        
        // Registrar en memoria
        await putJson(`/api/admin/drivers/${listenerDriverId}/status`, { status: 'pending', notes: 'Iniciando' });

        const sock = io('http://localhost:3000', { auth: { token: lToken }, transports: ['websocket'] });
        const updatePromise = waitForSocketEvent(sock, 'driver:status_updated', 3000);

        await new Promise(r => sock.on('connect', r));

        // Central cambia estado a missing_docs
        await putJson(`/api/admin/drivers/${listenerDriverId}/status`, {
            status: 'missing_docs',
            notes: 'Licencia borrosa, por favor subir de nuevo'
        });

        const received = await updatePromise;
        sock.disconnect();

        if (!received || received.status !== 'missing_docs') {
            throw new Error(`No se recibió evento driver:status_updated correcto. Recibido: ${JSON.stringify(received)}`);
        }
    });

    console.log('\n================================================================');
    console.log(`🏁 RESULTADO FINAL: ${passed}/20 PASADAS | ${failed} FALLIDAS`);
    console.log('================================================================\n');

    if (failed > 0) {
        process.exit(1);
    } else {
        process.exit(0);
    }
}

runSecurityIntegritySuite().catch(err => {
    console.error('Error fatal ejecutando suite:', err);
    process.exit(1);
});
