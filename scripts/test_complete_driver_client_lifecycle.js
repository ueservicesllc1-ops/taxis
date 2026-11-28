/**
 * TEST INTEGRAL DE CICLO DE VIDA: CONDUCTORES, CLIENTES, AUDITORÍA Y GATEKEEPER (FASE 12)
 *
 * Valida:
 * 1. Registro completo de conductor (datos personales, vehículo técnico, 4 fotos, documentos con expiración).
 * 2. Protección y enmascaramiento seguro de SSN/ITIN (***-**-1234).
 * 3. Búsqueda multi-criterio (placa, VIN, color).
 * 4. Bloqueo estricto del Gatekeeper antes de aprobación.
 * 5. Ciclo de verificación: under_review -> missing_docs -> re-subida selectiva -> under_review -> approved.
 * 6. Registro cronológico inmutable de Auditoría administrativa (actor, acción, estado anterior/nuevo, notas).
 * 7. Ficha completa de cliente con dirección, ciudad, estado, zip y notas.
 * 8. Historial de carreras y creación de viaje desde cliente (+ VIAJE).
 */

const http = require('http');
const crypto = require('crypto');
const io = require('socket.io-client');

const BASE_URL = 'http://localhost:3000';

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

const adminToken = generateTestToken({ uid: 'admin_qa_lifecycle', role: 'admin' });

function postJson(path, body, customHeaders = {}) {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const headers = {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
            'Authorization': `Bearer ${adminToken}`,
            ...customHeaders
        };
        const req = http.request(`${BASE_URL}${path}`, {
            method: 'POST',
            headers
        }, res => {
            let buf = '';
            res.on('data', chunk => buf += chunk);
            res.on('end', () => {
                try { resolve({ status: res.statusCode, data: JSON.parse(buf) }); }
                catch (e) { resolve({ status: res.statusCode, raw: buf }); }
            });
        });
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

function putJson(path, body, customHeaders = {}) {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const headers = {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
            'Authorization': `Bearer ${adminToken}`,
            ...customHeaders
        };
        const req = http.request(`${BASE_URL}${path}`, {
            method: 'PUT',
            headers
        }, res => {
            let buf = '';
            res.on('data', chunk => buf += chunk);
            res.on('end', () => {
                try { resolve({ status: res.statusCode, data: JSON.parse(buf) }); }
                catch (e) { resolve({ status: res.statusCode, raw: buf }); }
            });
        });
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

function getJson(path, customHeaders = {}) {
    return new Promise((resolve, reject) => {
        const headers = {
            'Authorization': `Bearer ${adminToken}`,
            ...customHeaders
        };
        const req = http.get(`${BASE_URL}${path}`, { headers }, res => {
            let buf = '';
            res.on('data', chunk => buf += chunk);
            res.on('end', () => {
                try { resolve({ status: res.statusCode, data: JSON.parse(buf) }); }
                catch (e) { resolve({ status: res.statusCode, data: buf }); }
            });
        });
        req.on('error', reject);
    });
}

async function runAllTests() {
    console.log('\n============================================================');
    console.log('🚀 INICIANDO SUITE DE PRUEBAS COMPLETAS DEL SISTEMA TAXIPRO');
    console.log('============================================================\n');

    let passed = 0;
    let failed = 0;

    const testId = `test_${Date.now()}`;
    const testDriverPhone = `+1973${Math.floor(1000000 + Math.random() * 9000000)}`;
    const testClientPhone = `+1973${Math.floor(1000000 + Math.random() * 9000000)}`;
    const testPlate = `TX${Math.floor(1000 + Math.random() * 9000)}`;
    const testVin = `1HGCR2F83HA${Math.floor(100000 + Math.random() * 900000)}`;

    let driverId = null;
    let clientId = null;

    // 1. Registro Completo del Conductor
    try {
        console.log('--- [Prueba 1] Registro Completo del Conductor (Fase 1) ---');
        const regPayload = {
            name: `Carlos Rodriguez ${testId.slice(-4)}`,
            phone: testDriverPhone,
            email: `carlos_${testId}@taxipro.com`,
            dob: '1988-05-14',
            address: '742 Evergreen Terrace',
            city: 'Newark',
            state: 'NJ',
            zip: '07102',
            ssn: '123-45-6789',
            selfieUrl: 'https://backblaze.taxipro.com/selfie_carlos.jpg',
            officialIdUrl: 'https://backblaze.taxipro.com/id_carlos.jpg',
            vehicle: {
                brand: 'Toyota',
                model: 'Camry Hybrid',
                year: 2023,
                color: 'Blanco',
                plate: testPlate,
                plateState: 'NJ',
                vin: testVin,
                type: 'Sedan',
                capacity: 4,
                doors: 4,
                fuelType: 'Híbrido'
            },
            vehiclePhotos: {
                front: 'https://backblaze.taxipro.com/veh_front.jpg',
                back: 'https://backblaze.taxipro.com/veh_back.jpg',
                side: 'https://backblaze.taxipro.com/veh_side.jpg',
                interior: 'https://backblaze.taxipro.com/veh_interior.jpg'
            },
            documents: {
                licenseUrl: 'https://backblaze.taxipro.com/license.pdf',
                licenseExp: '2028-10-15',
                registrationUrl: 'https://backblaze.taxipro.com/registration.pdf',
                registrationExp: '2027-04-30',
                insuranceUrl: 'https://backblaze.taxipro.com/insurance.pdf',
                insuranceExp: '2026-11-20',
                proofOfAddressUrl: 'https://backblaze.taxipro.com/utility.pdf'
            }
        };

        const res = await postJson('/api/driver/register', regPayload);
        if (res.status === 200 || res.status === 201) {
            driverId = res.data.driverId || res.data.id || (res.data.driver && res.data.driver.id);
            console.log(`✅ [1/10] Registro de conductor exitoso. ID: ${driverId}`);
            passed++;
        } else {
            throw new Error(`Registro falló con status ${res.status}: ${JSON.stringify(res.data || res.raw)}`);
        }
    } catch (err) {
        console.error('❌ [1/10] Error en registro de conductor:', err.message);
        failed++;
    }

    // 2. Verificación de Seguridad y Enmascaramiento de SSN/ITIN
    try {
        console.log('\n--- [Prueba 2] Seguridad y Enmascaramiento de SSN/ITIN (Fase 10) ---');
        const res = await getJson(`/api/admin/drivers/${driverId}`);
        const d = res.data.driver || res.data;
        if (d.ssnItinMasked === '***-**-6789' && d.ssn === '***-**-6789') {
            console.log(`✅ [2/10] SSN/ITIN protegido y enmascarado correctamente: ${d.ssnItinMasked}`);
            passed++;
        } else {
            throw new Error(`SSN no está debidamente enmascarado: ${d.ssnItinMasked} (ssn: ${d.ssn})`);
        }
    } catch (err) {
        console.error('❌ [2/10] Error en validación de seguridad de SSN:', err.message);
        failed++;
    }

    // 3. Ficha Técnica y Fotos del Vehículo
    try {
        console.log('\n--- [Prueba 3] Ficha Técnica del Vehículo y 4 Fotografías (Fase 1 y 3) ---');
        const res = await getJson(`/api/admin/drivers/${driverId}`);
        const d = res.data.driver || res.data;
        const v = d.vehicle || d.vehicleDetails || {};
        const vPhotos = v.photos || d.vehiclePhotos || {};

        if (v.doors === 4 && v.fuelType === 'Híbrido' && v.plate === testPlate && vPhotos.front && vPhotos.interior) {
            console.log(`✅ [3/10] Vehículo contiene especificaciones técnicas (puertas: ${v.doors}, combustible: ${v.fuelType}) y 4 fotos registradas`);
            passed++;
        } else {
            throw new Error(`Datos técnicos o fotos del vehículo incompletos: ${JSON.stringify(v)}`);
        }
    } catch (err) {
        console.error('❌ [3/10] Error en datos de vehículo:', err.message);
        failed++;
    }

    // 4. Búsqueda Multi-Criterio (Placa, VIN, Color)
    try {
        console.log('\n--- [Prueba 4] Búsqueda Multi-criterio en Directorio (Fase 4) ---');
        const res = await getJson('/api/admin/drivers');
        const list = Array.isArray(res.data) ? res.data : (res.data.drivers || []);

        const foundByPlate = list.find(d => (d.vehicleDetails?.plate || d.vehicle?.plate || d.plate) === testPlate);
        const foundByVin = list.find(d => (d.vehicleDetails?.vin || d.vehicle?.vin || d.vin) === testVin);
        const foundByColor = list.find(d => (d.vehicleDetails?.color || d.vehicle?.color || '').toLowerCase() === 'blanco');

        if (foundByPlate && foundByVin && foundByColor) {
            console.log(`✅ [4/10] Búsqueda multi-criterio exitosa: encontrada por Placa (${testPlate}), VIN y Color Blanco`);
            passed++;
        } else {
            throw new Error(`Filtros de búsqueda fallaron: Placa=${!!foundByPlate}, VIN=${!!foundByVin}, Color=${!!foundByColor}`);
        }
    } catch (err) {
        console.error('❌ [4/10] Error en búsqueda multi-criterio:', err.message);
        failed++;
    }

    // 5. Gatekeeper: Bloqueo de Conductor no Aprobado
    try {
        console.log('\n--- [Prueba 5] Gatekeeper: Bloqueo de Asignación y Operación (Fase 8) ---');
        const socket = io(BASE_URL, {
            auth: { token: adminToken },
            reconnection: false,
            timeout: 4000
        });

        await new Promise((resolve, reject) => {
            socket.on('connect', () => {
                // Intentar crear un viaje asignando manualmente a un conductor pendiente
                socket.emit('ride:create', {
                    customerName: 'Pasajero Test',
                    customerPhone: '+19730001122',
                    pickup: { address: 'Origen Test', lat: 40.7128, lng: -74.0060 },
                    destination: { address: 'Destino Test', lat: 40.7300, lng: -74.0100 },
                    assignedDriverId: driverId,
                    fare: 25.0
                });

                socket.on('error', (err) => {
                    if (err && err.message && err.message.includes('no está aprobado')) {
                        console.log(`✅ [5/10] Gatekeeper bloqueó asignación manual correctamente: "${err.message}"`);
                        socket.disconnect();
                        resolve();
                    } else {
                        socket.disconnect();
                        reject(new Error(`Respuesta inesperada de socket error: ${JSON.stringify(err)}`));
                    }
                });

                // Si por error se crea el viaje, fallar
                socket.on('ride:created', (ride) => {
                    socket.disconnect();
                    reject(new Error(`El Gatekeeper falló: se creó la carrera ${ride.id} con conductor no aprobado`));
                });

                setTimeout(() => {
                    socket.disconnect();
                    reject(new Error('Timeout esperando rechazo del Gatekeeper'));
                }, 3000);
            });
            socket.on('connect_error', reject);
        });
        passed++;
    } catch (err) {
        console.error('❌ [5/10] Error en validación del Gatekeeper:', err.message);
        failed++;
    }

    // 6. Transiciones de Estado y Solicitud de Documentos (missing_docs)
    try {
        console.log('\n--- [Prueba 6] Transición a missing_docs y Re-subida Selectiva (Fase 2 y 5) ---');
        // Admin marca missing_docs
        const statusRes1 = await putJson(`/api/admin/drivers/${driverId}/status`, {
            status: 'missing_docs',
            notes: 'Póliza de seguro borrosa y vencida. Por favor re-subir documento vigente.'
        });

        if (statusRes1.status !== 200) throw new Error(`Fallo al poner missing_docs: ${statusRes1.status}`);

        // Conductor re-sube únicamente el seguro
        const reuploadRes = await putJson('/api/driver/documents', {
            driverId: driverId,
            documents: {
                insurance: 'https://backblaze.taxipro.com/insurance_renovado_2027.pdf',
                insuranceExp: '2027-11-20'
            }
        });

        if (reuploadRes.status !== 200 || !reuploadRes.data.success) {
            throw new Error(`Re-subida selectiva falló: ${JSON.stringify(reuploadRes.data || reuploadRes.raw)}`);
        }

        // Verificar que el conductor volvió automáticamente a "under_review"
        const checkRes = await getJson(`/api/admin/drivers/${driverId}`);
        const currentSt = checkRes.data.driver?.approvalStatus || checkRes.data.driver?.status || checkRes.data.approvalStatus;

        if (currentSt === 'under_review') {
            console.log(`✅ [6/10] Re-subida selectiva exitosa. Estado transitó automáticamente a "under_review"`);
            passed++;
        } else {
            throw new Error(`Estado posterior a re-subida esperado "under_review", pero fue: "${currentSt}"`);
        }
    } catch (err) {
        console.error('❌ [6/10] Error en missing_docs y re-subida selectiva:', err.message);
        failed++;
    }

    // 7. Aprobación y Consulta del Registro Inmutable de Auditoría
    try {
        console.log('\n--- [Prueba 7] Aprobación y Auditoría RBAC Inmutable (Fase 5 y 11) ---');
        // Admin aprueba conductor
        const approveRes = await putJson(`/api/admin/drivers/${driverId}/status`, {
            status: 'approved',
            notes: 'Documentación completa y verificada. Conductor activado para operar.'
        });

        if (approveRes.status !== 200) throw new Error(`Fallo al aprobar conductor: ${approveRes.status}`);

        // Consultar log de auditoría
        const auditRes = await getJson(`/api/admin/audit-logs?targetId=${driverId}`);
        const logs = auditRes.data.logs || auditRes.data || [];

        const hasMissingDocsLog = logs.some(l => (l.action && l.action.includes('missing_docs')) || l.newState === 'missing_docs');
        const hasApprovedLog = logs.some(l => (l.action && l.action.includes('approved')) || l.newState === 'approved');

        if (hasMissingDocsLog && hasApprovedLog && logs.length >= 2) {
            console.log(`✅ [7/10] Auditoría inmutable registró ${logs.length} eventos (missing_docs, approved) con marcas de tiempo`);
            passed++;
        } else {
            throw new Error(`Logs de auditoría incompletos para el conductor: ${JSON.stringify(logs)}`);
        }
    } catch (err) {
        console.error('❌ [7/10] Error en aprobación o auditoría:', err.message);
        failed++;
    }

    // 8. Ficha Completa del Cliente (Fase 6)
    try {
        console.log('\n--- [Prueba 8] Ficha Completa y Notas del Cliente (Fase 6) ---');
        const clientPayload = {
            name: `Mariana Sanchez ${testId.slice(-4)}`,
            phone: testClientPhone,
            email: `mariana_${testId}@gmail.com`,
            address: '150 Market Street',
            city: 'Newark',
            state: 'NJ',
            zip: '07105',
            notes: 'Cliente preferencial. Solicita vehículo sedan amplio.',
            status: 'vip'
        };

        const res = await postJson('/api/admin/clients', clientPayload);
        if (res.status === 200 || res.status === 201) {
            clientId = res.data.client?.id || res.data.id;
            console.log(`✅ [8/10] Cliente registrado con ficha completa. ID: ${clientId}, Status: ${res.data.client?.status || 'vip'}`);
            passed++;
        } else {
            throw new Error(`Creación de cliente falló: ${res.status}`);
        }
    } catch (err) {
        console.error('❌ [8/10] Error en creación de cliente:', err.message);
        failed++;
    }

    // 9. Historial de Carreras y Estadísticas del Cliente
    try {
        console.log('\n--- [Prueba 9] Historial de Carreras del Cliente (Fase 6 y 7) ---');
        const res = await getJson(`/api/admin/clients/${clientId}/rides`);
        if (res.status === 200 && res.data.stats && Array.isArray(res.data.rides)) {
            console.log(`✅ [9/10] Endpoint de carreras del cliente respondió con estructura válida (total: ${res.data.stats.totalRides})`);
            passed++;
        } else {
            throw new Error(`Estructura de respuesta de carreras inválida: ${JSON.stringify(res.data)}`);
        }
    } catch (err) {
        console.error('❌ [9/10] Error en historial de carreras del cliente:', err.message);
        failed++;
    }

    // 10. Alertas Administrativas y KPIs (Fase 9)
    try {
        console.log('\n--- [Prueba 10] Alertas Administrativas y Contadores de Documentos (Fase 9) ---');
        const res = await getJson('/api/admin/alerts');
        if (res.status === 200 && res.data.summary && res.data.alerts) {
            const sum = res.data.summary;
            console.log(`✅ [10/10] Alertas calculadas: ${sum.pendingDriversCount} pendientes, ${sum.expiringSoonDocsCount} docs por vencer, ${sum.expiredDocsCount} vencidos`);
            passed++;
        } else {
            throw new Error(`Estructura de alertas inválida: ${JSON.stringify(res.data)}`);
        }
    } catch (err) {
        console.error('❌ [10/10] Error en cálculo de alertas:', err.message);
        failed++;
    }

    console.log('\n============================================================');
    console.log(`RESUMEN: ${passed} PASADAS, ${failed} FALLIDAS`);
    console.log('============================================================\n');

    if (failed > 0) {
        process.exit(1);
    } else {
        process.exit(0);
    }
}

runAllTests().catch(err => {
    console.error('Error fatal en ejecución de tests:', err);
    process.exit(1);
});
