/**
 * TaxiPro - Suite de Pruebas de Gestión de Usuarios, Operadores y Roles (Fase 6)
 * Valida los 20 escenarios requeridos por la especificación:
 * 1. listado autorizado
 * 2. listado no autorizado
 * 3. creación de usuario
 * 4. email duplicado
 * 5. rol inválido
 * 6. edición
 * 7. cambio de rol
 * 8. cambio de rol no autorizado
 * 9. desactivar usuario
 * 10. activar usuario
 * 11. usuario desactivado no puede acceder
 * 12. auditoría de cambio de rol
 * 13. auditoría de activación
 * 14. auditoría de desactivación
 * 15. protección del último admin
 * 16. protección contra quitarse el propio último acceso admin
 * 17. RBAC dispatcher
 * 18. RBAC supervisor
 * 19. RBAC driver
 * 20. integridad de usuarios existentes
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function generateTestToken(payload) {
  const header = 'test_token';
  const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
  const uid = payload.uid || 'admin_tester_f6';
  const role = payload.role || 'admin';
  const body = Buffer.from(JSON.stringify({
    uid,
    email: payload.email || 'admin@taxipro.test',
    name: payload.name || 'Admin Tester F6',
    role: String(role).toLowerCase(),
    exp: payload.exp || (Date.now() + 3600 * 1000),
    ...payload
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret)
    .update(header + '.' + body)
    .digest('hex');
  return `${header}.${body}.${sig}`;
}

const adminToken = generateTestToken({ uid: 'admin_master', role: 'admin', email: 'admin@taxipro.com' });
const dispatcherToken = generateTestToken({ uid: 'dispatcher_central', role: 'dispatcher', email: 'despacho@taxipro.com' });
const supervisorToken = generateTestToken({ uid: 'supervisor_ops', role: 'supervisor', email: 'supervisor@taxipro.com' });
const driverToken = generateTestToken({ uid: 'driver_f6_test', role: 'driver', email: 'driver@taxipro.com' });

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
  console.log('===============================================================');
  console.log('  TAXIPRO - SUITE DE PRUEBAS: GESTIÓN DE USUARIOS Y ROLES (FASE 6)');
  console.log('===============================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  }

  try {
    // 1. Listado autorizado
    console.log('--- Test 1: Listado autorizado de usuarios ---');
    const resList = await request({ method: 'GET', path: '/api/admin/users', token: adminToken });
    assert(resList.status === 200, `Status HTTP 200 esperado (recibido: ${resList.status})`);
    assert(resList.data && resList.data.success === true, 'Respuesta indica success: true');
    assert(Array.isArray(resList.data?.users), 'users es un arreglo');
    assert(resList.data?.users?.length >= 1, `Al menos 1 usuario retornado (recibidos: ${resList.data?.users?.length})`);

    // 2. Listado no autorizado
    console.log('\n--- Test 2: Listado no autorizado ---');
    const resNoToken = await request({ method: 'GET', path: '/api/admin/users', token: null });
    assert(resNoToken.status === 401, `Sin token retorna 401 Unauthorized (recibido: ${resNoToken.status})`);

    const resDriverList = await request({ method: 'GET', path: '/api/admin/users', token: driverToken });
    assert(resDriverList.status === 403, `Conductor retorna 403 Forbidden (recibido: ${resDriverList.status})`);

    const resDispList = await request({ method: 'GET', path: '/api/admin/users', token: dispatcherToken });
    assert(resDispList.status === 403, `Despachador retorna 403 Forbidden (recibido: ${resDispList.status})`);

    // 3. Creación de usuario válida
    console.log('\n--- Test 3: Creación de usuario válida ---');
    const testEmail = `operador_${Date.now()}@taxipro.test`;
    const resCreate = await request({
      method: 'POST',
      path: '/api/admin/users',
      data: {
        name: 'Nuevo Despachador Test',
        email: testEmail,
        phone: '+18095559901',
        role: 'dispatcher',
        status: 'active'
      },
      token: adminToken
    });
    assert(resCreate.status === 201, `Creación exitosa retorna 201 Created (recibido: ${resCreate.status})`);
    assert(resCreate.data?.user?.email === testEmail, `Email asignado correctamente: ${testEmail}`);
    assert(resCreate.data?.user?.role === 'dispatcher', 'Rol asignado correctamente: dispatcher');
    assert(resCreate.data?.user?.status === 'active', 'Estado asignado: active');
    const createdUid = resCreate.data?.user?.uid;
    assert(!!createdUid, `UID de usuario generado: ${createdUid}`);

    // 4. Email duplicado rechazado
    console.log('\n--- Test 4: Rechazo de email duplicado ---');
    const resDup = await request({
      method: 'POST',
      path: '/api/admin/users',
      data: {
        name: 'Otro Operador',
        email: testEmail,
        phone: '+18095559902',
        role: 'dispatcher'
      },
      token: adminToken
    });
    assert(resDup.status === 400, `Email duplicado rechazado con HTTP 400 (recibido: ${resDup.status})`);
    assert(resDup.data?.error?.includes('ya se encuentra registrado') || resDup.data?.error?.includes('duplicado') || resDup.data?.error?.includes('registrado'), 'Mensaje de error claro sobre email duplicado');

    // 5. Rol inválido rechazado
    console.log('\n--- Test 5: Rechazo de rol inválido en creación ---');
    const resInvalidRole = await request({
      method: 'POST',
      path: '/api/admin/users',
      data: {
        name: 'Usuario Rol Raro',
        email: `invalid_role_${Date.now()}@taxipro.test`,
        role: 'superadmin_custom'
      },
      token: adminToken
    });
    assert(resInvalidRole.status === 400, `Rol inválido rechazado con HTTP 400 (recibido: ${resInvalidRole.status})`);

    const resDriverRoleInOp = await request({
      method: 'POST',
      path: '/api/admin/users',
      data: {
        name: 'Intento Driver',
        email: `driver_intent_${Date.now()}@taxipro.test`,
        role: 'driver'
      },
      token: adminToken
    });
    assert(resDriverRoleInOp.status === 400, `Rol driver rechazado para operador administrativo con HTTP 400 (recibido: ${resDriverRoleInOp.status})`);

    // 6. Edición de datos de usuario
    console.log('\n--- Test 6: Edición de información de usuario ---');
    const resEdit = await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}`,
      data: {
        name: 'Nombre Actualizado Test',
        phone: '+18095558888'
      },
      token: adminToken
    });
    assert(resEdit.status === 200, `Edición retorna HTTP 200 (recibido: ${resEdit.status})`);
    assert(resEdit.data?.user?.name === 'Nombre Actualizado Test', 'Nombre actualizado correctamente');
    assert(resEdit.data?.user?.phone === '+18095558888', 'Teléfono actualizado correctamente');

    // 7. Cambio de rol autorizado
    console.log('\n--- Test 7: Cambio de rol autorizado ---');
    const resChangeRole = await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}`,
      data: { role: 'supervisor' },
      token: adminToken
    });
    assert(resChangeRole.status === 200, `Cambio de rol retorna HTTP 200 (recibido: ${resChangeRole.status})`);
    assert(resChangeRole.data?.user?.role === 'supervisor', 'Rol actualizado a supervisor');

    const resSetRole = await request({
      method: 'POST',
      path: '/api/admin/set-role',
      data: { uid: createdUid, role: 'dispatcher' },
      token: adminToken
    });
    assert(resSetRole.status === 200, `POST /api/admin/set-role retorna HTTP 200 (recibido: ${resSetRole.status})`);
    assert(resSetRole.data?.role === 'dispatcher', 'Rol cambiado de nuevo a dispatcher');

    // 8. Cambio de rol no autorizado
    console.log('\n--- Test 8: Cambio de rol no autorizado ---');
    const resUnauthRoleDisp = await request({
      method: 'POST',
      path: '/api/admin/set-role',
      data: { uid: createdUid, role: 'admin' },
      token: dispatcherToken
    });
    assert(resUnauthRoleDisp.status === 403, `Despachador no puede cambiar roles (HTTP 403, recibido: ${resUnauthRoleDisp.status})`);

    const resUnauthRoleSup = await request({
      method: 'POST',
      path: '/api/admin/set-role',
      data: { uid: createdUid, role: 'admin' },
      token: supervisorToken
    });
    assert(resUnauthRoleSup.status === 403, `Supervisor no puede cambiar roles (HTTP 403, recibido: ${resUnauthRoleSup.status})`);

    // 9. Desactivar usuario
    console.log('\n--- Test 9: Desactivar usuario ---');
    const resDeact = await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}/status`,
      data: { status: 'inactive' },
      token: adminToken
    });
    assert(resDeact.status === 200, `Desactivación retorna HTTP 200 (recibido: ${resDeact.status})`);
    assert(resDeact.data?.status === 'inactive', 'Estado registrado como inactive');

    // 10. Activar usuario
    console.log('\n--- Test 10: Activar usuario ---');
    const resAct = await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}/status`,
      data: { status: 'active' },
      token: adminToken
    });
    assert(resAct.status === 200, `Activación retorna HTTP 200 (recibido: ${resAct.status})`);
    assert(resAct.data?.status === 'active', 'Estado registrado como active');

    // 11. Usuario desactivado no puede acceder (Backend RBAC)
    console.log('\n--- Test 11: Usuario desactivado bloqueado en backend ---');
    await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}/status`,
      data: { status: 'inactive' },
      token: adminToken
    });
    const inactiveUserToken = generateTestToken({ uid: createdUid, role: 'dispatcher' });
    const resBlockedAccess = await request({
      method: 'GET',
      path: '/api/admin/config',
      token: inactiveUserToken
    });
    assert(resBlockedAccess.status === 403, `Usuario inactivo bloqueado con HTTP 403 (recibido: ${resBlockedAccess.status})`);
    assert(resBlockedAccess.data?.error?.includes('desactivado'), 'Mensaje indica que el usuario se encuentra desactivado');

    await request({
      method: 'PUT',
      path: `/api/admin/users/${createdUid}/status`,
      data: { status: 'active' },
      token: adminToken
    });

    // 12. Auditoría de cambio de rol
    console.log('\n--- Test 12: Auditoría de cambio de rol registrada ---');
    const resAuditLogs = await request({ method: 'GET', path: '/api/admin/audit-logs?limit=50', token: adminToken });
    const logs = Array.isArray(resAuditLogs.data) ? resAuditLogs.data : [];
    const roleLog = logs.find(l => l.action === 'USER_ROLE_CHANGED' && l.targetId === createdUid);
    assert(!!roleLog, `Registro de auditoría USER_ROLE_CHANGED encontrado para ${createdUid}`);
    assert(roleLog?.actor?.role === 'admin', 'Actor registrado con rol admin');

    // 13. Auditoría de activación
    console.log('\n--- Test 13: Auditoría de activación registrada ---');
    const actLog = logs.find(l => l.action === 'USER_ACTIVATED' && l.targetId === createdUid);
    assert(!!actLog, `Registro de auditoría USER_ACTIVATED encontrado para ${createdUid}`);

    // 14. Auditoría de desactivación
    console.log('\n--- Test 14: Auditoría de desactivación registrada ---');
    const deactLog = logs.find(l => l.action === 'USER_DEACTIVATED' && l.targetId === createdUid);
    assert(!!deactLog, `Registro de auditoría USER_DEACTIVATED encontrado para ${createdUid}`);

    // 15. Protección del último admin contra desactivación
    console.log('\n--- Test 15: Protección del último admin contra desactivación ---');
    const currentUsers = (await request({ method: 'GET', path: '/api/admin/users', token: adminToken })).data?.users || [];
    const activeAdmins = currentUsers.filter(u => u.role === 'admin' && u.status === 'active');
    let soleAdminUid = 'admin_master';
    if (activeAdmins.length === 1) {
      soleAdminUid = activeAdmins[0].uid;
    }

    const resDeactLastAdmin = await request({
      method: 'PUT',
      path: `/api/admin/users/${soleAdminUid}/status`,
      data: { status: 'inactive' },
      token: adminToken
    });
    assert(resDeactLastAdmin.status === 400, `Desactivar al último admin activo rechazado con HTTP 400 (recibido: ${resDeactLastAdmin.status})`);
    assert(resDeactLastAdmin.data?.error?.includes('único administrador activo'), 'Mensaje de rechazo claro');

    // 16. Protección contra degradar al único admin activo
    console.log('\n--- Test 16: Protección contra degradar al único admin activo ---');
    const resDemoteLastAdmin = await request({
      method: 'PUT',
      path: `/api/admin/users/${soleAdminUid}`,
      data: { role: 'dispatcher' },
      token: adminToken
    });
    assert(resDemoteLastAdmin.status === 400, `Degradar al último admin rechazado con HTTP 400 (recibido: ${resDemoteLastAdmin.status})`);
    assert(resDemoteLastAdmin.data?.error?.includes('único administrador activo'), 'Mensaje de rechazo claro');

    const resDemoteSetRole = await request({
      method: 'POST',
      path: '/api/admin/set-role',
      data: { uid: soleAdminUid, role: 'supervisor' },
      token: adminToken
    });
    assert(resDemoteSetRole.status === 400, `POST /api/admin/set-role para único admin rechazado con HTTP 400 (recibido: ${resDemoteSetRole.status})`);

    // 17. RBAC Dispatcher
    console.log('\n--- Test 17: RBAC Dispatcher ---');
    const resDispClients = await request({ method: 'GET', path: '/api/admin/clients', token: dispatcherToken });
    assert(resDispClients.status === 200, `Dispatcher puede consultar clientes (HTTP 200, recibido: ${resDispClients.status})`);

    const resDispTolls = await request({ method: 'GET', path: '/api/admin/tolls', token: dispatcherToken });
    assert(resDispTolls.status === 200, `Dispatcher puede consultar peajes (HTTP 200, recibido: ${resDispTolls.status})`);

    const resDispUsers = await request({ method: 'GET', path: '/api/admin/users', token: dispatcherToken });
    assert(resDispUsers.status === 403, `Dispatcher bloqueado de administrar usuarios (HTTP 403, recibido: ${resDispUsers.status})`);

    const resDispCreateUser = await request({
      method: 'POST',
      path: '/api/admin/users',
      data: { name: 'Illegal Op', email: 'illegal@test.com', role: 'dispatcher' },
      token: dispatcherToken
    });
    assert(resDispCreateUser.status === 403, `Dispatcher bloqueado de crear usuarios (HTTP 403, recibido: ${resDispCreateUser.status})`);

    // 18. RBAC Supervisor
    console.log('\n--- Test 18: RBAC Supervisor ---');
    const resSupDrivers = await request({ method: 'GET', path: '/api/admin/drivers', token: supervisorToken });
    assert(resSupDrivers.status === 200, `Supervisor puede consultar conductores (HTTP 200, recibido: ${resSupDrivers.status})`);

    const resSupUsers = await request({ method: 'GET', path: '/api/admin/users', token: supervisorToken });
    assert(resSupUsers.status === 403, `Supervisor bloqueado de administrar usuarios (HTTP 403, recibido: ${resSupUsers.status})`);

    const resSupConfigPut = await request({
      method: 'PUT',
      path: '/api/admin/config',
      data: { baseFare: 5.0 },
      token: supervisorToken
    });
    assert(resSupConfigPut.status === 403, `Supervisor bloqueado de modificar configuración (HTTP 403, recibido: ${resSupConfigPut.status})`);

    // 19. RBAC Driver
    console.log('\n--- Test 19: RBAC Driver bloqueado en panel administrativo ---');
    const resDriverUsers = await request({ method: 'GET', path: '/api/admin/users', token: driverToken });
    assert(resDriverUsers.status === 403, `Driver bloqueado en /api/admin/users (HTTP 403, recibido: ${resDriverUsers.status})`);

    const resDriverConfig = await request({ method: 'GET', path: '/api/admin/config', token: driverToken });
    assert(resDriverConfig.status === 403, `Driver bloqueado en /api/admin/config (HTTP 403, recibido: ${resDriverConfig.status})`);

    const resDriverDrivers = await request({ method: 'GET', path: '/api/admin/drivers', token: driverToken });
    assert(resDriverDrivers.status === 403, `Driver bloqueado en /api/admin/drivers (HTTP 403, recibido: ${resDriverDrivers.status})`);

    // 20. Integridad de usuarios existentes y persistencia en disco
    console.log('\n--- Test 20: Integridad de usuarios y persistencia en disco ---');
    const usersCacheFile = path.join(__dirname, '..', 'server', 'data', 'users_cache.json');
    assert(fs.existsSync(usersCacheFile), 'El archivo users_cache.json existe en disco');

    const fileContent = JSON.parse(fs.readFileSync(usersCacheFile, 'utf8'));
    assert(Array.isArray(fileContent), 'users_cache.json contiene un arreglo');
    assert(fileContent.length >= 3, `Al menos 3 usuarios persistidos (actuales: ${fileContent.length})`);

    const hasAdmin = fileContent.some(u => u.role === 'admin' && u.status === 'active');
    const hasDispatcher = fileContent.some(u => u.role === 'dispatcher');
    const hasSupervisor = fileContent.some(u => u.role === 'supervisor');
    assert(hasAdmin, 'Existe al menos un admin activo persistido');
    assert(hasDispatcher, 'Existe al menos un dispatcher persistido');
    assert(hasSupervisor, 'Existe al menos un supervisor persistido');

    const hasDriverAsAdminUser = fileContent.some(u => u.role === 'driver');
    assert(!hasDriverAsAdminUser, 'No se mezclan perfiles de conductor en la base de operadores administrativos');

    console.log('\n===============================================================');
    console.log(`  RESUMEN DE PRUEBAS FASE 6:`);
    console.log(`  PASADAS: ${passed}`);
    console.log(`  FALLIDAS: ${failed}`);
    console.log('===============================================================');

    if (failed > 0) {
      process.exit(1);
    } else {
      process.exit(0);
    }
  } catch (err) {
    console.error('Error fatal durante la ejecución de pruebas:', err);
    process.exit(1);
  }
}

runTests();
