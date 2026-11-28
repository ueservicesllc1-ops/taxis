const io = require('socket.io-client');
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

const adminToken = generateTestToken({ uid: 'admin_gatekeeper', role: 'admin' });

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

async function testRestriction() {
    console.log('=== TEST GATEKEEPER DE VERIFICACIÓN DE CONDUCTORES ===\n');

    const testDriverId = 'restricted_driver_' + Date.now();
    const driverToken = generateTestToken({ uid: testDriverId, role: 'driver' });

    // 1. Establecer conductor como missing_docs
    await request({
        hostname: 'localhost',
        port: 3000,
        path: `/api/admin/drivers/${testDriverId}/status`,
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' }
    }, {
        status: 'missing_docs',
        notes: 'Falta licencia vigente'
    });

    console.log(`1. Conductor ${testDriverId} configurado como "missing_docs" en backend.`);

    // 2. Conectar por socket como conductor no aprobado e intentar conectarse
    const socket = io('http://localhost:3000', {
        auth: { token: driverToken },
        transports: ['websocket']
    });

    let restrictedReceived = false;

    socket.on('connect', () => {
        console.log('2. Conductor conectado por socket, intentando colocarse AVAILABLE...');
        socket.emit('driver:availability', {
            driverId: testDriverId,
            available: true,
            location: { lat: 40.7128, lng: -74.0060 }
        });
    });

    socket.on('driver:verification_restricted', (data) => {
        console.log(`✅ Evento recibido: driver:verification_restricted -> "${data.message}" (Status: ${data.status})`);
        restrictedReceived = true;
        socket.disconnect();
    });

    // Esperar hasta 4 segundos para el evento
    await new Promise(r => setTimeout(r, 3500));

    if (restrictedReceived) {
        console.log('\n========================================');
        console.log('✅ TEST DE RESTRICCIÓN SUPERADO EXITOSAMENTE');
        console.log('========================================\n');
        process.exit(0);
    } else {
        console.error('\n❌ ERROR: No se recibió driver:verification_restricted');
        socket.disconnect();
        process.exit(1);
    }
}

testRestriction();
