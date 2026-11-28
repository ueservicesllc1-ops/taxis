const http = require('http');
const crypto = require('crypto');

function generateTestToken(payload) {
    const header = 'test_token';
    const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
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
    const sig = crypto.createHmac('sha256', secret)
        .update(header + '.' + body)
        .digest('hex');
    return `${header}.${body}.${sig}`;
}

const adminToken = generateTestToken({ uid: 'admin_qa', role: 'admin' });

function request(options, data) {
    return new Promise((resolve, reject) => {
        const headers = { ...(options.headers || {}) };
        if (!headers['Authorization']) {
            headers['Authorization'] = `Bearer ${adminToken}`;
        }

        const req = http.request({ ...options, headers }, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(body);
                    resolve({ status: res.statusCode, data: parsed });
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
    console.log('=== INICIANDO VALIDACIÓN DEL SISTEMA DE CONDUCTORES Y CLIENTES ===\n');

    let passed = 0;
    let failed = 0;

    // 1. GET /api/admin/drivers
    try {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: '/api/admin/drivers',
            method: 'GET'
        });
        const driversList = Array.isArray(res.data) ? res.data : (res.data?.drivers || []);
        if (res.status === 200 && Array.isArray(driversList)) {
            console.log(`✅ [1/6] GET /api/admin/drivers responde 200 OK (${driversList.length} conductores retornados)`);
            passed++;
        } else {
            console.error(`❌ [1/6] Falló GET /api/admin/drivers: status ${res.status}`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [1/6] Error:', e.message);
        failed++;
    }

    // 2. GET /api/admin/clients
    try {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: '/api/admin/clients',
            method: 'GET'
        });
        const clientsList = Array.isArray(res.data) ? res.data : (res.data?.clients || []);
        if (res.status === 200 && Array.isArray(clientsList) && clientsList.length > 0) {
            console.log(`✅ [2/6] GET /api/admin/clients responde 200 OK (${clientsList.length} clientes indexados desde caché)`);
            passed++;
        } else {
            console.error(`❌ [2/6] Falló GET /api/admin/clients: status ${res.status}`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [2/6] Error:', e.message);
        failed++;
    }

    // 3. POST /api/admin/clients (Crear nuevo cliente)
    let testClientId = 'client_test_' + Date.now();
    try {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: '/api/admin/clients',
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        }, {
            name: 'Cliente de Prueba Automatizada',
            phone: '9735559999',
            address: '150 Market St, Paterson, NJ',
            notes: 'Cliente registrado en pruebas unitarias',
            status: 'vip'
        });

        if (res.status === 201 && res.data && res.data.client) {
            testClientId = res.data.client.id;
            console.log(`✅ [3/6] POST /api/admin/clients creó cliente exitosamente (ID: ${testClientId}, Status: ${res.data.client.status})`);
            passed++;
        } else {
            console.error(`❌ [3/6] Falló POST /api/admin/clients: status ${res.status}`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [3/6] Error:', e.message);
        failed++;
    }

    // 4. PUT /api/admin/clients/:clientId (Actualizar notas y status)
    try {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: `/api/admin/clients/${testClientId}`,
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' }
        }, {
            notes: 'Notas actualizadas por el operador en despacho',
            status: 'vip'
        });

        if (res.status === 200 && res.data && res.data.client && res.data.client.notes.includes('actualizadas')) {
            console.log(`✅ [4/6] PUT /api/admin/clients/:clientId actualizó notas de cliente correctamente`);
            passed++;
        } else {
            console.error(`❌ [4/6] Falló PUT /api/admin/clients/:clientId: status ${res.status}`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [4/6] Error:', e.message);
        failed++;
    }

    // 5. PUT /api/admin/drivers/:driverId/status (Ciclo de verificación de estados)
    const testDriverId = 'test_driver_qa_' + Date.now();
    try {
        // A. Poner en under_review
        const resReview = await request({
            hostname: 'localhost',
            port: 3000,
            path: `/api/admin/drivers/${testDriverId}/status`,
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' }
        }, {
            status: 'under_review',
            notes: 'Documentos bajo revisión técnica'
        });

        // B. Poner en missing_docs
        const resMissing = await request({
            hostname: 'localhost',
            port: 3000,
            path: `/api/admin/drivers/${testDriverId}/status`,
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' }
        }, {
            status: 'missing_docs',
            notes: 'Falta foto trasera del vehículo y póliza de seguro'
        });

        // C. Aprobar conductor
        const resApproved = await request({
            hostname: 'localhost',
            port: 3000,
            path: `/api/admin/drivers/${testDriverId}/status`,
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' }
        }, {
            status: 'approved',
            notes: 'Documentación completa y verificada con éxito'
        });

        if (resReview.status === 200 && resMissing.status === 200 && resApproved.status === 200) {
            console.log(`✅ [5/6] PUT /api/admin/drivers/:driverId/status procesó ciclo de estados (under_review -> missing_docs -> approved)`);
            passed++;
        } else {
            console.error(`❌ [5/6] Falló ciclo de estados de conductor`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [5/6] Error:', e.message);
        failed++;
    }

    // 6. GET /api/admin/drivers/:driverId (Consultar expediente individual)
    try {
        const res = await request({
            hostname: 'localhost',
            port: 3000,
            path: `/api/admin/drivers/${testDriverId}`,
            method: 'GET'
        });

        const driver = res.data?.driver || res.data;
        if (res.status === 200 && driver && (driver.approvalStatus === 'approved' || driver.status === 'approved' || driver.verificationStatus === 'approved')) {
            console.log(`✅ [6/6] GET /api/admin/drivers/:driverId retornó expediente verificado (approvalStatus: ${driver.approvalStatus || driver.status})`);
            passed++;
        } else {
            console.error(`❌ [6/6] Falló GET /api/admin/drivers/:driverId: status ${res.status}`);
            failed++;
        }
    } catch (e) {
        console.error('❌ [6/6] Error:', e.message);
        failed++;
    }

    console.log(`\n========================================`);
    console.log(`RESULTADOS: ${passed} PASADOS, ${failed} FALLIDOS`);
    console.log(`========================================\n`);

    if (failed > 0) process.exit(1);
}

runTests();
