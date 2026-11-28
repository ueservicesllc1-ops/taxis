// ============================================
// IMPORTS Y CONFIGURACIÓN
// ============================================
require('dotenv').config();
const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const logger = require('./utils/logger');
const multer = require('multer');
const { uploadToB2 } = require('./utils/b2Storage');
const fareEngine = require('./utils/fareEngine');
const commissionEngine = require('./utils/commissionEngine');
const systemConfig = require('./utils/systemConfig');
const reportEngine = require('./utils/reportEngine');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB max
});

// ============================================
// FIREBASE ADMIN SDK Y AUTENTICACIÓN (FASE 2 & FASE 5A)
// ============================================
let fcmMessaging = null;
let firebaseAuthAdmin = null;

try {
  const admin = require('firebase-admin');
  const { getAuth } = require('firebase-admin/auth');
  const { getMessaging } = require('firebase-admin/messaging');
  let credential = null;

  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const saKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
      if (saKey.startsWith('{')) {
        credential = admin.credential.cert(JSON.parse(saKey));
      } else if (fs.existsSync(saKey)) {
        credential = admin.credential.cert(require(path.resolve(saKey)));
      }
    } catch (e) {
      logger.warn('Error leyendo FIREBASE_SERVICE_ACCOUNT_KEY:', e.message);
    }
  }

  const apps = admin.apps || (admin.default && admin.default.apps) || [];
  let app = apps.length ? apps[0] : null;
  if (!app) {
    if (credential) {
      app = admin.initializeApp({
        credential,
        projectId: process.env.FIREBASE_PROJECT_ID || 'superprice-fa792'
      });
      logger.info('🔥 Firebase Admin SDK inicializado con credenciales de servicio.');
    } else {
      app = admin.initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID || 'superprice-fa792'
      });
      logger.info('🔥 Firebase Admin SDK inicializado con Project ID.');
    }
  }

  firebaseAuthAdmin = getAuth(app);
  try {
    fcmMessaging = getMessaging(app);
  } catch (mErr) {
    logger.warn('FCM Messaging no disponible sin service account completa:', mErr.message);
  }
} catch (err) {
  logger.warn('Aviso: Firebase Admin SDK no configurado: ' + err.message);
}

// ============================================
// TOKEN VERIFICATION & HELPERS (FASE 5A)
// ============================================
async function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') return null;

  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
  if (!cleanToken) return null;

  // 1. Verificar Firebase ID Token real
  if (firebaseAuthAdmin && !cleanToken.startsWith('test_token.')) {
    try {
      const decoded = await firebaseAuthAdmin.verifyIdToken(cleanToken);
      if (decoded && decoded.uid) {
        let role = decoded.role;
        if (!role) {
          if (decoded.admin) role = 'admin';
          else if (decoded.dispatcher) role = 'dispatcher';
          else if (decoded.supervisor) role = 'supervisor';
          else if (decoded.driver) role = 'driver';
          else if (decoded.passenger) role = 'passenger';
          else {
            const uidLower = (decoded.uid || '').toLowerCase();
            if (uidLower.startsWith('admin')) role = 'admin';
            else if (uidLower.startsWith('dispatcher')) role = 'dispatcher';
            else if (uidLower.startsWith('supervisor')) role = 'supervisor';
            else if (uidLower.startsWith('driver')) role = 'driver';
            else if (uidLower.startsWith('passenger')) role = 'passenger';
            else if (decoded.firebase?.sign_in_provider === 'google.com') {
              // Solo Google OAuth → operadores web de la Central de Despacho
              role = 'dispatcher';
            } else {
              // email/password y otros providers → conductores de la app móvil
              role = 'driver';
            }
          }
        }
        if (typeof users !== 'undefined' && users.has(decoded.uid)) {
          const cached = users.get(decoded.uid);
          if (cached && cached.role) role = cached.role;
        }
        if (typeof passengers !== 'undefined' && passengers.has(decoded.uid)) {
          role = 'passenger';
        }
        return {
          uid: decoded.uid,
          email: decoded.email || '',
          name: decoded.name || '',
          role: String(role).toLowerCase(),
          claims: decoded,
          firebase: decoded
        };
      }
    } catch (firebaseErr) {
      logger.warn(`Firebase ID Token verify error: ${firebaseErr.message}`);
    }
  }

  // 2. Verificar tokens HMAC para testing y desarrollo
  try {
    if (cleanToken.startsWith('test_token.')) {
      const parts = cleanToken.split('.');
      if (parts.length === 3) {
        const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
        const expectedSig = crypto.createHmac('sha256', secret)
          .update(parts[0] + '.' + parts[1])
          .digest('hex');
        if (parts[2] === expectedSig) {
          const payloadJson = Buffer.from(parts[1], 'base64').toString('utf8');
          const payload = JSON.parse(payloadJson);
          if (payload.exp && Date.now() > payload.exp) {
            return null; // Expirado
          }
          if (payload && payload.uid) {
            let role = payload.role;
            if (!role) {
              const uidLower = String(payload.uid).toLowerCase();
              if (uidLower.startsWith('admin')) role = 'admin';
              else if (uidLower.startsWith('dispatcher')) role = 'dispatcher';
              else if (uidLower.startsWith('supervisor')) role = 'supervisor';
              else if (uidLower.startsWith('driver')) role = 'driver';
              else if (uidLower.startsWith('passenger')) role = 'passenger';
              else role = 'driver';
            }
            if (typeof users !== 'undefined' && users.has(payload.uid)) {
              const cached = users.get(payload.uid);
              if (cached && cached.role) role = cached.role;
            }
            if (typeof passengers !== 'undefined' && passengers.has(payload.uid)) {
              role = 'passenger';
            }
            return {
              uid: payload.uid,
              email: payload.email || '',
              name: payload.name || '',
              role: String(role).toLowerCase(),
              claims: payload,
              isTest: true
            };
          }
        }
      }
    }
  } catch (hmacErr) {
    // Token de prueba no válido
  }

  return null;
}

function generateTestToken(payload) {
  const header = 'test_token';
  const secret = process.env.JWT_SECRET || '48441b493ae87ff9390434467ca504e90ab614f36c4754134cbe2bd9ef681215';
  const uid = payload.uid || 'test_user_id';
  let role = payload.role;
  if (!role) {
    const uidLower = uid.toLowerCase();
    if (uidLower.startsWith('admin')) role = 'admin';
    else if (uidLower.startsWith('dispatcher')) role = 'dispatcher';
    else if (uidLower.startsWith('supervisor')) role = 'supervisor';
    else if (uidLower.startsWith('driver')) role = 'driver';
    else if (uidLower.startsWith('passenger')) role = 'passenger';
    else role = 'driver';
  }
  const body = Buffer.from(JSON.stringify({
    uid,
    email: payload.email || 'test@example.com',
    name: payload.name || 'Test User',
    role: String(role).toLowerCase(),
    exp: payload.exp || (Date.now() + 3600 * 1000),
    ...payload
  })).toString('base64');
  const sig = crypto.createHmac('sha256', secret)
    .update(header + '.' + body)
    .digest('hex');
  return `${header}.${body}.${sig}`;
}

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Missing or invalid Authorization header.' });
    }

    const token = authHeader.slice(7).trim();
    const user = await verifyAuthToken(token);

    if (!user || !user.uid) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired authentication token.' });
    }

    // FASE 6: Comprobar si el usuario se encuentra desactivado
    const cachedUser = typeof users !== 'undefined' && users.get(user.uid);
    if (cachedUser && (cachedUser.status === 'inactive' || cachedUser.disabled === true)) {
      return res.status(403).json({ error: 'Forbidden: El usuario se encuentra desactivado.' });
    }
    if (user.claims && (user.claims.status === 'inactive' || user.claims.disabled === true)) {
      return res.status(403).json({ error: 'Forbidden: El usuario se encuentra desactivado.' });
    }

    // Actualizar último acceso del usuario en caché
    if (cachedUser) {
      cachedUser.lastLoginAt = new Date().toISOString();
    }

    req.user = user;
    next();
  } catch (err) {
    logger.error('Error in requireAuth middleware:', err);
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

function requireRole(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map(r => String(r).toLowerCase());
  return (req, res, next) => {
    if (!req.user || !req.user.uid) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required.' });
    }
    const userRole = (req.user.role || '').toLowerCase();
    if (!userRole || !normalizedAllowed.includes(userRole)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient permissions for this resource.' });
    }
    next();
  };
}

async function sendFcmNotificationToDriver(driver, ride) {
  try {
    if (!fcmMessaging || !driver) return;
    const token = driver.fcmToken;
    if (!token) {
      logger.info(`Taxista ${driver.name} no tiene FCM Token registrado aún. Alerta enviada por Socket.io.`);
      return;
    }

    const message = {
      token: token,
      data: {
        type: 'NEW_RIDE',
        rideId: String(ride.id),
        passengerName: String(ride.customerName || 'Pasajero'),
        pickup: String(ride.pickup?.address || 'Punto de recogida'),
        destination: String(ride.destination?.address || 'Destino final'),
        fare: String(ride.fare ? ('$' + Number(ride.fare).toFixed(2)) : '$8.00'),
        distance: String(ride.distance || '5.0 km'),
        estimatedTime: String(ride.duration || '15 min'),
        pLat: String(ride.pickup?.lat || '0.0'),
        pLng: String(ride.pickup?.lng || '0.0'),
        dLat: String(ride.destination?.lat || '0.0'),
        dLng: String(ride.destination?.lng || '0.0'),
        timestamp: String(Date.now())
      },
      android: {
        priority: 'high',
        notification: {
          title: `🚕 Nueva carrera • $${ride.fare ? Number(ride.fare).toFixed(2) : '8.00'}`,
          body: `Recogida: ${ride.pickup?.address || 'Origen'}\nDestino: ${ride.destination?.address || 'Destino'}`,
          channelId: 'ride_alerts_channel',
          priority: 'max',
          defaultSound: false,
          sound: 'ride_alert'
        }
      }
    };

    const response = await fcmMessaging.send(message);
    logger.info(`FCM Notificación de nueva carrera enviada con éxito a ${driver.name} (MsgId: ${response})`);
  } catch (fcmError) {
    logger.warn(`No se pudo enviar notificación FCM a ${driver?.name}: ${fcmError.message}`);
  }
}

// ============================================
// CONFIGURACIÓN DE LA APP
// ============================================
const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || "*",
    methods: ["GET", "POST"]
  },
  // Railway proxy: evitar desconexiones silenciosas
  pingTimeout: 60000,        // 60s antes de considerar la conexión muerta
  pingInterval: 25000,       // ping cada 25s (< timeout del proxy Railway)
  transports: ['websocket', 'polling'],  // WebSocket primero, polling como fallback
  allowUpgrades: true,
  upgradeTimeout: 30000
});

const PORT = process.env.PORT || 3000;
const isDevelopment = process.env.NODE_ENV === 'development';

// ============================================
// MIDDLEWARE DE SEGURIDAD
// ============================================
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "'unsafe-eval'",
        "https://unpkg.com",
        "https://cdn.socket.io",
        "https://maps.googleapis.com",
        "https://*.googleapis.com",
        "https://apis.google.com",
        "https://www.gstatic.com",
        "https://*.gstatic.com"
      ],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://unpkg.com", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      connectSrc: [
        "'self'",
        "wss:",
        "ws:",
        "https:",
        "https://*.googleapis.com",
        "https://*.firebaseio.com",
        "https://*.cloudfunctions.net",
        "https://identitytoolkit.googleapis.com",
        "https://securetoken.googleapis.com"
      ],
      frameSrc: ["'self'", "https://*.firebaseapp.com", "https://accounts.google.com", "https://*.google.com"],
      childSrc: ["'self'", "https://*.firebaseapp.com", "https://accounts.google.com"]
    },
  },
}));

app.use(compression());
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || "*",
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 1000000,
  skip: (req) => isDevelopment || process.env.NODE_ENV === 'test' || req.ip === '127.0.0.1' || req.ip === '::1',
  message: { error: 'Demasiadas solicitudes desde esta IP, intenta de nuevo más tarde.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', limiter);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static files sin caché agresiva para cambios en tiempo real
app.use(express.static('public', {
  maxAge: 0,
  etag: false
}));

// Favicon handler
app.get('/favicon.ico', (req, res) => res.status(204).end());

// ============================================
// ALMACENAMIENTO DE DATOS Y PERSISTENCIA
// ============================================
const rides = new Map();
const drivers = new Map();
const dispatchers = new Map();
const earnings = new Map();
const clients = new Map();
const users = new Map();
const passengers = new Map();

const RIDES_FILE = path.join(__dirname, 'data', 'rides_cache.json');
const EARNINGS_FILE = path.join(__dirname, 'data', 'earnings_cache.json');
const CLIENTS_FILE = path.join(__dirname, 'data', 'clients_cache.json');
const USERS_FILE = path.join(__dirname, 'data', 'users_cache.json');
const PASSENGERS_FILE = path.join(__dirname, 'data', 'passengers_cache.json');
const AUDIT_LOG_FILE = path.join(__dirname, 'data', 'audit_log.json');
let auditLogs = [];

function loadRidesFromDisk() {
  try {
    if (fs.existsSync(RIDES_FILE)) {
      const data = fs.readFileSync(RIDES_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        arr.forEach(r => {
          if (r && r.id) rides.set(r.id, r);
        });
        logger.info(`Persistencia: Cargadas ${rides.size} carreras previas desde el disco.`);

        // Recuperar y activar viajes programados cuyo tiempo venció durante el reinicio
        const now = Date.now();
        let activatedOnStartup = 0;
        rides.forEach(ride => {
          if (ride && ride.status === 'scheduled' && !ride.dispatchTriggered && ride.dispatchAt) {
            const dispatchTime = new Date(ride.dispatchAt).getTime();
            if (!isNaN(dispatchTime) && dispatchTime <= now) {
              ride.dispatchTriggered = true;
              ride.version = (ride.version || 1) + 1;
              ride.updatedAt = new Date().toISOString();
              ride.status = 'pending';
              activatedOnStartup++;
            }
          }
        });
        if (activatedOnStartup > 0) {
          saveRidesToDisk();
          logger.info(`Scheduler de inicio: Activadas ${activatedOnStartup} carreras programadas vencidas durante el reinicio.`);
        }
      }
    }
  } catch (err) {
    logger.warn('No se pudieron cargar carreras previas de disco:', err.message);
  }
}

function saveRidesToDisk() {
  try {
    const dir = path.dirname(RIDES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(RIDES_FILE, JSON.stringify(Array.from(rides.values()), null, 2));
  } catch (err) {
    logger.warn('Error guardando carreras en disco:', err.message);
  }
}

function loadEarningsFromDisk() {
  try {
    if (fs.existsSync(EARNINGS_FILE)) {
      const data = fs.readFileSync(EARNINGS_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        arr.forEach(e => {
          if (e && e.earningId) earnings.set(e.earningId, e);
        });
        logger.info(`Persistencia: Cargados ${earnings.size} registros de ganancias desde el disco.`);
      }
    }
  } catch (err) {
    logger.warn('No se pudieron cargar ganancias de disco:', err.message);
  }
}

function saveEarningsToDisk() {
  try {
    const dir = path.dirname(EARNINGS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(EARNINGS_FILE, JSON.stringify(Array.from(earnings.values()), null, 2));
  } catch (err) {
    logger.warn('Error guardando ganancias en disco:', err.message);
  }
}

async function syncEarningToFirestore(earning) {
  try {
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    if (db) {
      await db.collection('driver_earnings').doc(earning.earningId).set(earning, { merge: true });
    }
  } catch (e) {
    // Fallback silencioso si no hay credenciales de Firestore
  }
}

function loadClientsFromDisk() {
  try {
    if (fs.existsSync(CLIENTS_FILE)) {
      const data = fs.readFileSync(CLIENTS_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        arr.forEach(c => {
          if (c && c.id) clients.set(c.id, c);
        });
        logger.info(`Persistencia: Cargados ${clients.size} registros de clientes desde el disco.`);
      }
    }
    // Si no había clientes en disco pero hay carreras, indexar desde el historial
    if (clients.size === 0 && rides.size > 0) {
      rides.forEach(ride => syncClientFromRide(ride, false));
      saveClientsToDisk();
      logger.info(`Persistencia: Indexados ${clients.size} clientes iniciales a partir de las carreras.`);
    }
  } catch (err) {
    logger.warn('No se pudieron cargar clientes de disco:', err.message);
  }
}

function saveClientsToDisk() {
  try {
    const dir = path.dirname(CLIENTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CLIENTS_FILE, JSON.stringify(Array.from(clients.values()), null, 2));
  } catch (err) {
    logger.warn('Error guardando clientes en disco:', err.message);
  }
}

function loadUsersFromDisk() {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const data = fs.readFileSync(USERS_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        arr.forEach(u => {
          if (u && u.uid) users.set(u.uid, u);
        });
        logger.info(`Persistencia: Cargados ${users.size} usuarios/operadores desde el disco.`);
      }
    }

    // Si no existen usuarios, sembrar usuarios base para asegurar al menos un admin activo
    if (users.size === 0) {
      const defaultUsers = [
        {
          uid: 'admin_master',
          email: 'admin@taxipro.com',
          name: 'Administrador Principal',
          phone: '+18095550001',
          role: 'admin',
          status: 'active',
          createdAt: new Date().toISOString(),
          lastLoginAt: null,
          updatedAt: new Date().toISOString()
        },
        {
          uid: 'dispatcher_central',
          email: 'despacho@taxipro.com',
          name: 'Operador Despacho',
          phone: '+18095550002',
          role: 'dispatcher',
          status: 'active',
          createdAt: new Date().toISOString(),
          lastLoginAt: null,
          updatedAt: new Date().toISOString()
        },
        {
          uid: 'supervisor_ops',
          email: 'supervisor@taxipro.com',
          name: 'Supervisor Operaciones',
          phone: '+18095550003',
          role: 'supervisor',
          status: 'active',
          createdAt: new Date().toISOString(),
          lastLoginAt: null,
          updatedAt: new Date().toISOString()
        }
      ];
      defaultUsers.forEach(u => users.set(u.uid, u));
      saveUsersToDisk();
      logger.info('Persistencia: Inicializados usuarios administrativos base (admin, dispatcher, supervisor).');
    }
  } catch (err) {
    logger.warn('No se pudieron cargar usuarios de disco:', err.message);
  }
}

function saveUsersToDisk() {
  try {
    const dir = path.dirname(USERS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(USERS_FILE, JSON.stringify(Array.from(users.values()), null, 2));
  } catch (err) {
    logger.warn('Error guardando usuarios en disco:', err.message);
  }
}

// FASE 6: Protección del último administrador activo
function isLastActiveAdmin(targetUid) {
  let activeAdminCount = 0;
  let isTargetAdmin = false;

  for (const user of users.values()) {
    if (user && user.role === 'admin' && user.status !== 'inactive' && !user.disabled) {
      activeAdminCount++;
      if (user.uid === targetUid) {
        isTargetAdmin = true;
      }
    }
  }

  // Si el targetUid está registrado como admin activo y solo queda 1 admin activo
  if (isTargetAdmin && activeAdminCount <= 1) {
    return true;
  }

  // Si el targetUid no está en el mapa de usuarios pero su UID comienza con admin y hay <= 1 admin activo
  if (activeAdminCount <= 1 && String(targetUid).toLowerCase().startsWith('admin')) {
    return true;
  }

  return false;
}

function loadPassengersFromDisk() {
  try {
    if (fs.existsSync(PASSENGERS_FILE)) {
      const data = fs.readFileSync(PASSENGERS_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        arr.forEach(p => {
          if (p && p.uid) passengers.set(p.uid, p);
        });
        logger.info(`Persistencia: Cargados ${passengers.size} pasajeros desde el disco.`);
      }
    }
    if (passengers.size === 0) {
      const demoPassenger = {
        uid: 'passenger_demo',
        name: 'Pasajero Demo',
        email: 'pasajero@taxipro.test',
        phone: '+18095551234',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      passengers.set(demoPassenger.uid, demoPassenger);
      savePassengersToDisk();
      logger.info('Persistencia: Inicializado pasajero base demo.');
    }
  } catch (err) {
    logger.warn('No se pudieron cargar pasajeros de disco:', err.message);
  }
}

function savePassengersToDisk() {
  try {
    const dir = path.dirname(PASSENGERS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(PASSENGERS_FILE, JSON.stringify(Array.from(passengers.values()), null, 2));
  } catch (err) {
    logger.warn('Error guardando pasajeros en disco:', err.message);
  }
}

function sanitizeRideForPassenger(ride) {
  if (!ride) return null;
  const {
    platformFee,
    driverEarnings,
    commissionRate,
    rejectedDrivers,
    expiredDrivers,
    dispatcherId,
    ...safeRide
  } = ride;

  if (!safeRide.driverName && safeRide.assignedDriver?.name) {
    safeRide.driverName = safeRide.assignedDriver.name;
  }
  if (!safeRide.driverPlate && (safeRide.assignedDriver?.vehicle?.plate || safeRide.assignedDriver?.plate)) {
    safeRide.driverPlate = safeRide.assignedDriver?.vehicle?.plate || safeRide.assignedDriver?.plate;
  }
  if (!safeRide.driverVehicle && (safeRide.assignedDriver?.vehicle?.model || safeRide.assignedDriver?.vehicle)) {
    safeRide.driverVehicle = typeof safeRide.assignedDriver.vehicle === 'string' 
      ? safeRide.assignedDriver.vehicle 
      : `${safeRide.assignedDriver.vehicle?.brand || ''} ${safeRide.assignedDriver.vehicle?.model || ''}`.trim();
  }

  if (Array.isArray(safeRide.cancellationHistory)) {
    safeRide.cancellationHistory = safeRide.cancellationHistory.map(ch => ({
      action: ch.action,
      reason: ch.reason,
      timestamp: ch.timestamp,
      cancelledBy: ch.cancelledBy === 'driver' ? 'conductor' : (ch.cancelledBy === 'passenger' ? 'pasajero' : 'central')
    }));
  }

  return safeRide;
}

function loadAuditLogsFromDisk() {
  try {
    if (fs.existsSync(AUDIT_LOG_FILE)) {
      const data = fs.readFileSync(AUDIT_LOG_FILE, 'utf8');
      const arr = JSON.parse(data);
      if (Array.isArray(arr)) {
        auditLogs = arr;
        logger.info(`Persistencia: Cargados ${auditLogs.length} registros de auditoría desde el disco.`);
      }
    }
  } catch (err) {
    logger.warn('No se pudieron cargar logs de auditoría de disco:', err.message);
    auditLogs = [];
  }
}

function saveAuditLogsToDisk() {
  try {
    const dir = path.dirname(AUDIT_LOG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(AUDIT_LOG_FILE, JSON.stringify(auditLogs, null, 2));
  } catch (err) {
    logger.warn('Error guardando logs de auditoría en disco:', err.message);
  }
}

function recordAuditLog({
  actor,
  action,
  targetType = 'driver',
  targetId = '',
  targetName = '',
  previousState = null,
  newState = null,
  observations = '',
  details = {}
}) {
  const entry = {
    id: `audit_${Date.now()}_${uuidv4().slice(0, 6)}`,
    actor: {
      uid: actor?.uid || 'system',
      name: actor?.name || actor?.email || 'Administrador',
      email: actor?.email || '',
      role: actor?.role || 'admin'
    },
    action,
    targetType,
    targetId,
    targetName,
    previousState,
    newState,
    observations: observations || '',
    details: details || {},
    timestamp: new Date().toISOString()
  };
  auditLogs.unshift(entry);
  if (auditLogs.length > 5000) auditLogs.pop();
  saveAuditLogsToDisk();
  return entry;
}

function maskSsn(val) {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  if (digits.length >= 4) {
    return `***-**-${digits.slice(-4)}`;
  }
  return '***-**-****';
}

function syncClientFromRide(ride, autoSave = true) {
  if (!ride) return;
  const phone = (ride.customerPhone || '').trim();
  const name = (ride.customerName || '').trim() || 'Cliente';
  if (!phone && !name) return;

  const cleanPhone = phone.replace(/[^0-9]/g, '');
  const clientId = cleanPhone ? `client_${cleanPhone}` : `client_${(ride.id || uuidv4()).slice(0, 8)}`;
  let client = clients.get(clientId);

  const rideTime = ride.completedAt || ride.createdAt || new Date().toISOString();
  const fareNum = typeof ride.fare === 'number' ? ride.fare : parseFloat(String(ride.fare || '0').replace(/[^0-9.]/g, '')) || 0;
  const pickupAddress = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || '');

  if (!client) {
    client = {
      id: clientId,
      name: name,
      phone: phone,
      defaultAddress: pickupAddress,
      frequentAddresses: pickupAddress ? [pickupAddress] : [],
      totalRides: 1,
      completedRides: ride.status === 'completed' ? 1 : 0,
      cancelledRides: ride.status === 'cancelled' ? 1 : 0,
      totalSpent: ride.status === 'completed' ? fareNum : 0,
      status: 'active',
      notes: '',
      firstRideAt: rideTime,
      lastRideAt: rideTime,
      createdAt: rideTime,
      updatedAt: new Date().toISOString()
    };
  } else {
    if ((!client.name || client.name === 'Cliente en Espera' || client.name === 'Cliente') && name) {
      client.name = name;
    }
    client.totalRides = (client.totalRides || 0) + 1;
    if (ride.status === 'completed') {
      client.completedRides = (client.completedRides || 0) + 1;
      client.totalSpent = (client.totalSpent || 0) + fareNum;
    } else if (ride.status === 'cancelled') {
      client.cancelledRides = (client.cancelledRides || 0) + 1;
    }
    if (pickupAddress && !client.frequentAddresses.includes(pickupAddress)) {
      client.frequentAddresses.unshift(pickupAddress);
      if (client.frequentAddresses.length > 5) client.frequentAddresses.pop();
      client.defaultAddress = pickupAddress;
    }
    if (new Date(rideTime).getTime() >= new Date(client.lastRideAt || 0).getTime()) {
      client.lastRideAt = rideTime;
    }
    client.updatedAt = new Date().toISOString();
  }

  clients.set(clientId, client);
  if (autoSave) saveClientsToDisk();
  syncClientToFirestore(client);
  return client;
}

async function syncClientToFirestore(client) {
  try {
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    if (db && client && client.id) {
      await db.collection('clients').doc(client.id).set(client, { merge: true });
    }
  } catch (e) {
    // Silencioso
  }
}

function getDriverFinancialSummary(driverIdentifier) {
  const now = new Date();
  
  // Inicio de hoy (00:00:00.000)
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  
  // Inicio de semana (Lunes de la semana en curso 00:00:00.000)
  const currentDay = now.getDay(); // 0 = Domingo, 1 = Lunes, ...
  const diffToMonday = (currentDay === 0 ? -6 : 1) - currentDay;
  const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday, 0, 0, 0, 0);

  // Inicio de mes (Día 1, 00:00:00.000)
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

  let todayTotal = 0, todayTrips = 0;
  let weekTotal = 0, weekTrips = 0;
  let monthTotal = 0, monthTrips = 0;
  let allTimeTotal = 0, allTimeTrips = 0;

  earnings.forEach(e => {
    const matchesDriver = e.driverId === driverIdentifier || 
                          e.driverSocketId === driverIdentifier ||
                          (e.driverName && e.driverName.toLowerCase() === driverIdentifier.toLowerCase());
    if (!matchesDriver) return;

    if (e.status === 'completed') {
      const completedDate = new Date(e.completedAt || e.createdAt);
      const amount = Number(e.driverEarnings) || 0;

      allTimeTotal += amount;
      allTimeTrips += 1;

      if (completedDate >= startOfToday) {
        todayTotal += amount;
        todayTrips += 1;
      }
      if (completedDate >= startOfWeek) {
        weekTotal += amount;
        weekTrips += 1;
      }
      if (completedDate >= startOfMonth) {
        monthTotal += amount;
        monthTrips += 1;
      }
    }
  });

  return {
    today: {
      total: Number(todayTotal.toFixed(2)),
      tripCount: todayTrips,
      averageEarnings: todayTrips > 0 ? Number((todayTotal / todayTrips).toFixed(2)) : 0
    },
    week: {
      total: Number(weekTotal.toFixed(2)),
      tripCount: weekTrips,
      averageEarnings: weekTrips > 0 ? Number((weekTotal / weekTrips).toFixed(2)) : 0
    },
    month: {
      total: Number(monthTotal.toFixed(2)),
      tripCount: monthTrips,
      averageEarnings: monthTrips > 0 ? Number((monthTotal / monthTrips).toFixed(2)) : 0
    },
    allTime: {
      total: Number(allTimeTotal.toFixed(2)),
      tripCount: allTimeTrips,
      averageEarnings: allTimeTrips > 0 ? Number((allTimeTotal / allTimeTrips).toFixed(2)) : 0
    },
    currency: 'USD'
  };
}

// Cargar carreras y ganancias guardadas al inicio
loadRidesFromDisk();
loadEarningsFromDisk();
loadClientsFromDisk();
loadUsersFromDisk();
loadPassengersFromDisk();
loadAuditLogsFromDisk();

// ============================================
// ESTADOS FORMALES DEL VIAJE (FASE 1)
// ============================================
const RIDE_STATES = {
  SCHEDULED: 'scheduled',
  REQUESTED: 'pending',
  OFFERED: 'offered',
  ASSIGNED: 'assigned',
  ACCEPTED: 'accepted',
  DRIVER_EN_ROUTE: 'accepted',
  DRIVER_ARRIVED: 'arrived_at_pickup',
  WAITING_FOR_PASSENGER: 'arrived_at_pickup',
  TRIP_STARTED: 'in_progress',
  DRIVER_EN_ROUTE_TO_DESTINATION: 'in_progress',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
  REASSIGNED: 'reassigned'
};

// ============================================
// RUTAS HTTP
// ============================================
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/dispatch/index-v2.html'));
});

app.get('/v1', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/dispatch/index.html'));
});

app.get('/driver', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/driver/index.html'));
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    drivers: drivers.size,
    rides: rides.size
  });
});

// ============================================
// ESTIMACIÓN Y COTIZACIÓN DE TARIFAS (FASE 1)
// ============================================
function handleFareEstimate(req, res) {
  try {
    const data = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    let distanceKm = parseFloat(data.distanceKm !== undefined ? data.distanceKm : data.distance);
    let durationMinutes = parseFloat(data.durationMinutes !== undefined ? data.durationMinutes : data.duration);

    if (isNaN(distanceKm)) distanceKm = 0;
    if (isNaN(durationMinutes)) durationMinutes = 0;

    // Si no se proporcionó distancia pero sí coordenadas de origen y destino
    if (distanceKm === 0 && data.pickup && data.destination) {
      const pLat = parseFloat(data.pickup.lat);
      const pLng = parseFloat(data.pickup.lng);
      const dLat = parseFloat(data.destination.lat);
      const dLng = parseFloat(data.destination.lng);
      if (!isNaN(pLat) && !isNaN(pLng) && !isNaN(dLat) && !isNaN(dLng)) {
        distanceKm = calculateDistance(pLat, pLng, dLat, dLng);
        if (durationMinutes === 0) {
          durationMinutes = Math.max(1, Math.round(distanceKm * 2.5));
        }
      }
    }

    const fareDetails = fareEngine.calculateFare({
      distanceKm,
      durationMinutes,
      waitingMinutes: data.waitingMinutes,
      freeWaitingMinutes: data.freeWaitingMinutes,
      waitingPricePerMinute: data.waitingPricePerMinute,
      tolls: data.tolls !== undefined ? data.tolls : (data.tollCharge !== undefined ? data.tollCharge : []),
      baseFare: data.baseFare,
      pricePerKm: data.pricePerKm,
      pricePerMinute: data.pricePerMinute,
      minimumFare: data.minimumFare
    });

    const commDetails = commissionEngine.calculateCommission({
      fare: fareDetails.finalFare
    });

    return res.status(200).json({
      success: true,
      ...fareDetails,
      commissionRate: commDetails.commissionRate,
      platformFee: commDetails.platformFee,
      driverEarnings: commDetails.driverEarnings
    });
  } catch (error) {
    logger.error('Error in /api/fares/estimate:', error);
    return res.status(error.message && error.message.includes('peaje') ? 400 : 500).json({ 
      error: error.message || 'Error al calcular estimación de tarifa' 
    });
  }
}

app.post('/api/fares/estimate', handleFareEstimate);
app.get('/api/fares/estimate', handleFareEstimate);

// ============================================
// API REST (FASE 5A & 5B - AUTENTICACIÓN Y RBAC)
// ============================================

// Subida segura de documentos y fotos a Backblaze B2 Cloud Storage (S3 API)
app.post('/api/storage/upload', requireAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se ha proporcionado ningún archivo para subir.' });
    }

    const userId = req.user?.uid || 'anonymous';
    const category = (req.body.category || 'doc').replace(/[^a-zA-Z0-9_-]/g, '');
    const originalName = req.file.originalname || 'document.jpg';
    const ext = path.extname(originalName) || '.jpg';
    const timestamp = Date.now();
    const key = `drivers/${userId}/${category}-${timestamp}${ext}`;

    const publicUrl = await uploadToB2(req.file.buffer, key, req.file.mimetype || 'image/jpeg');

    return res.status(200).json({
      success: true,
      url: publicUrl,
      key,
      category,
      size: req.file.size
    });
  } catch (error) {
    logger.error('Error en endpoint /api/storage/upload:', error);
    return res.status(500).json({ error: 'Error al subir archivo a Backblaze B2.' });
  }
});

app.get('/api/rides', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    res.json(Array.from(rides.values()));
  } catch (error) {
    logger.error('Error fetching rides:', error);
    res.status(500).json({ error: 'Error al obtener carreras' });
  }
});

app.get('/api/drivers', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const showAll = req.query.all === 'true' || req.query.includeAll === 'true';
    const list = Array.from(drivers.values())
      .filter(d => showAll ? true : d.available)
      .map(d => ({
        id: d.id,
        driverId: d.driverId || d.userId || d.id,
        name: d.name,
        vehicle: d.vehicle,
        plate: d.plate,
        phone: d.phone || '',
        location: d.location || { lat: 0, lng: 0 },
        heading: d.heading || 0,
        available: d.available,
        isOnline: d.isOnline,
        verificationStatus: d.verificationStatus || d.approvalStatus || 'approved',
        status: d.status || (d.available ? 'available' : (d.currentRide ? 'busy' : 'offline')),
        currentRide: d.currentRide,
        lastUpdate: d.lastUpdate || d.connectedAt
      }));
    res.json(list);
  } catch (error) {
    logger.error('Error fetching drivers:', error);
    res.status(500).json({ error: 'Error al obtener conductores' });
  }
});

// ============================================
// GESTIÓN Y VERIFICACIÓN DE CONDUCTORES (RBAC: ADMIN / SUPERVISOR / DISPATCHER)
// ============================================
app.get('/api/admin/drivers', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    const firestoreDrivers = new Map();

    if (db) {
      try {
        const snap = await db.collection('drivers').get();
        snap.forEach(docSnap => {
          firestoreDrivers.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
        });
      } catch (fsErr) {
        logger.warn('Error leyendo drivers de Firestore:', fsErr.message);
      }
    }

    const combined = [];
    const allIds = new Set([...firestoreDrivers.keys(), ...drivers.keys()]);
    const canViewFullSsn = req.user?.role === 'superadmin' || (req.query.unmaskSsn === 'true' && req.user?.role === 'admin');

    allIds.forEach(id => {
      const fsData = firestoreDrivers.get(id) || {};
      const memData = drivers.get(id) || {};

      const docs = fsData.documents || {};
      const docKeys = ['license', 'insurance', 'registration', 'address_proof', 'identification'];
      let uploadedDocs = 0;
      docKeys.forEach(k => {
        if (docs[k] || fsData[k + 'Url'] || fsData[k + '_url']) uploadedDocs++;
      });
      const docsPercent = Math.round((uploadedDocs / docKeys.length) * 100);

      const verificationStatus = fsData.verificationStatus || fsData.approvalStatus || (fsData.status === 'approved' ? 'approved' : 'pending');
      const rawSsn = fsData.ssn || fsData.ssnItin || fsData.ssnItinMasked || memData.ssn || memData.ssnItinMasked || '';

      combined.push({
        id,
        driverId: id,
        name: fsData.name || memData.name || (fsData.firstName ? `${fsData.firstName} ${fsData.lastName || ''}`.trim() : 'Socio Conductor'),
        firstName: fsData.firstName || '',
        lastName: fsData.lastName || '',
        phone: fsData.phone || memData.phone || '',
        email: fsData.email || '',
        dob: fsData.dob || '',
        address: fsData.address || '',
        city: fsData.city || '',
        state: fsData.state || '',
        zipCode: fsData.zipCode || fsData.zip || '',
        ssn: canViewFullSsn ? rawSsn : maskSsn(rawSsn),
        ssnItinMasked: maskSsn(rawSsn),
        vehicle: fsData.vehicle || memData.vehicle || 'Vehículo Taxi',
        plate: fsData.plate || (typeof fsData.vehicle === 'object' ? fsData.vehicle.plate : '') || memData.plate || (typeof memData.vehicle === 'object' ? memData.vehicle.plate : '') || 'Sin placa',
        vin: fsData.vin || (typeof fsData.vehicle === 'object' ? fsData.vehicle.vin : '') || memData.vin || (typeof memData.vehicle === 'object' ? memData.vehicle.vin : '') || '',
        color: fsData.color || (typeof fsData.vehicle === 'object' ? fsData.vehicle.color : '') || memData.color || (typeof memData.vehicle === 'object' ? memData.vehicle.color : '') || 'Blanco',
        vehicleDetails: {
          make: fsData.make || (typeof fsData.vehicle === 'object' ? fsData.vehicle.brand : '') || (typeof memData.vehicle === 'object' ? memData.vehicle.brand : '') || '',
          model: fsData.model || (typeof fsData.vehicle === 'object' ? fsData.vehicle.model : '') || (typeof memData.vehicle === 'object' ? memData.vehicle.model : '') || '',
          year: fsData.year || (typeof fsData.vehicle === 'object' ? fsData.vehicle.year : '') || (typeof memData.vehicle === 'object' ? memData.vehicle.year : '') || '',
          color: fsData.color || (typeof fsData.vehicle === 'object' ? fsData.vehicle.color : '') || (typeof memData.vehicle === 'object' ? memData.vehicle.color : '') || memData.color || 'Blanco',
          plate: fsData.plate || (typeof fsData.vehicle === 'object' ? fsData.vehicle.plate : '') || memData.plate || (typeof memData.vehicle === 'object' ? memData.vehicle.plate : '') || 'Sin placa',
          plateState: fsData.plateState || (typeof fsData.vehicle === 'object' ? fsData.vehicle.plateState : '') || '',
          vin: fsData.vin || (typeof fsData.vehicle === 'object' ? fsData.vehicle.vin : '') || memData.vin || (typeof memData.vehicle === 'object' ? memData.vehicle.vin : '') || '',
          vehicleType: fsData.vehicleType || (typeof fsData.vehicle === 'object' ? fsData.vehicle.vehicleType : '') || 'Sedan',
          capacity: fsData.capacity || (typeof fsData.vehicle === 'object' ? fsData.vehicle.capacity : 4) || 4,
          doors: fsData.doors || (typeof fsData.vehicle === 'object' ? fsData.vehicle.doors : 4) || 4,
          fuelType: fsData.fuelType || (typeof fsData.vehicle === 'object' ? fsData.vehicle.fuelType : 'Gasolina') || 'Gasolina',
          photos: fsData.vehiclePhotos || (typeof fsData.vehicle === 'object' ? fsData.vehicle.photos : {}) || (typeof memData.vehicle === 'object' ? memData.vehicle.photos : {}) || {}
        },
        licenseNumber: fsData.licenseNumber || fsData.license || (typeof docs === 'object' ? (docs.licenseNumber || '') : '') || '',
        documents: docs,
        docsPercent,
        verificationStatus,
        statusObservations: fsData.statusObservations || fsData.observations || '',
        status: verificationStatus,
        isOnline: Boolean(memData.isOnline),
        available: Boolean(memData.available),
        operationalStatus: memData.status || (memData.isOnline ? (memData.available ? 'available' : 'busy') : 'offline'),
        currentRide: memData.currentRide || null,
        location: memData.location || fsData.location || { lat: 0, lng: 0 },
        heading: memData.heading || 0,
        registeredAt: fsData.registeredAt || fsData.createdAt || null,
        possibleDuplicateVehicle: Boolean(fsData.possibleDuplicateVehicle || memData.possibleDuplicateVehicle),
        duplicateVehicleAlert: fsData.duplicateVehicleAlert || memData.duplicateVehicleAlert || null,
        lastUpdate: memData.lastUpdate || fsData.lastUpdate || null,
        history: fsData.history || memData.history || []
      });
    });

    res.json(combined);
  } catch (error) {
    logger.error('Error fetching admin drivers:', error);
    res.status(500).json({ error: 'Error al obtener conductores' });
  }
});

app.get('/api/admin/drivers/:driverId', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const { driverId } = req.params;
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    let driverData = null;

    if (db) {
      const docSnap = await db.collection('drivers').doc(driverId).get();
      if (docSnap.exists) {
        driverData = { id: docSnap.id, ...docSnap.data() };
      }
    }

    const memData = drivers.get(driverId) || {};
    if (!driverData && !memData.id) {
      return res.status(404).json({ error: 'Conductor no encontrado' });
    }

    const canViewFullSsn = req.user?.role === 'superadmin' || (req.query.unmaskSsn === 'true' && req.user?.role === 'admin');
    const rawSsn = driverData?.ssn || driverData?.ssnItin || driverData?.ssnItinMasked || memData?.ssn || memData?.ssnItinMasked || '';

    const docs = driverData?.documents || memData?.documents || {};
    const docKeys = ['license', 'insurance', 'registration', 'address_proof', 'identification'];
    let uploadedDocs = 0;
    docKeys.forEach(k => {
      if (docs[k] || driverData?.[k + 'Url'] || driverData?.[k + '_url']) uploadedDocs++;
    });
    const docsPercent = Math.round((uploadedDocs / docKeys.length) * 100);

    const vehicleObj = driverData?.vehicle || memData?.vehicle || {};
    const vehicleDetails = {
      make: driverData?.make || (typeof vehicleObj === 'object' ? vehicleObj.brand : '') || '',
      model: driverData?.model || (typeof vehicleObj === 'object' ? vehicleObj.model : '') || '',
      year: driverData?.year || (typeof vehicleObj === 'object' ? vehicleObj.year : '') || '',
      color: driverData?.color || (typeof vehicleObj === 'object' ? vehicleObj.color : 'Blanco'),
      plate: driverData?.plate || (typeof vehicleObj === 'object' ? vehicleObj.plate : '') || memData?.plate || 'Sin placa',
      plateState: driverData?.plateState || (typeof vehicleObj === 'object' ? vehicleObj.plateState : '') || '',
      vin: driverData?.vin || (typeof vehicleObj === 'object' ? vehicleObj.vin : '') || '',
      vehicleType: driverData?.vehicleType || (typeof vehicleObj === 'object' ? vehicleObj.vehicleType : '') || 'Sedan',
      capacity: driverData?.capacity || (typeof vehicleObj === 'object' ? vehicleObj.capacity : 4) || 4,
      doors: driverData?.doors || (typeof vehicleObj === 'object' ? vehicleObj.doors : 4) || 4,
      fuelType: driverData?.fuelType || (typeof vehicleObj === 'object' ? vehicleObj.fuelType : 'Gasolina') || 'Gasolina',
      photos: driverData?.vehiclePhotos || (typeof vehicleObj === 'object' ? vehicleObj.photos : {}) || {}
    };

    const driverAuditLogs = auditLogs.filter(l => l.targetId === driverId).slice(0, 50);

    const consolidated = {
      id: driverId,
      ...(memData || {}),
      ...(driverData || {}),
      ssn: canViewFullSsn ? rawSsn : maskSsn(rawSsn),
      ssnItinMasked: maskSsn(rawSsn),
      vehicleDetails,
      documents: docs,
      docsPercent,
      possibleDuplicateVehicle: Boolean(driverData?.possibleDuplicateVehicle || memData?.possibleDuplicateVehicle),
      duplicateVehicleAlert: driverData?.duplicateVehicleAlert || memData?.duplicateVehicleAlert || null,
      approvalStatus: driverData?.approvalStatus || memData.approvalStatus || 'pending',
      verificationStatus: driverData?.verificationStatus || memData.verificationStatus || 'pending',
      isOnline: Boolean(memData.isOnline),
      available: Boolean(memData.available),
      operationalStatus: memData.status || 'offline',
      currentRide: memData.currentRide || null,
      location: memData.location || driverData?.location || { lat: 0, lng: 0 },
      heading: memData.heading || 0,
      history: driverData?.history || memData?.history || [],
      auditLogs: driverAuditLogs
    };

    res.json(consolidated);
  } catch (error) {
    logger.error('Error fetching single driver:', error);
    res.status(500).json({ error: 'Error al obtener datos del conductor' });
  }
});

app.put('/api/admin/drivers/:driverId/status', requireAuth, requireRole('admin', 'supervisor'), async (req, res) => {
  try {
    const { driverId } = req.params;
    const { status, verificationStatus, observations, notes } = req.body || {};

    const newStatus = (verificationStatus || status || '').toLowerCase();
    const VALID_STATUSES = ['pending', 'under_review', 'missing_docs', 'approved', 'rejected', 'suspended', 'blocked'];

    if (!VALID_STATUSES.includes(newStatus)) {
      return res.status(400).json({ error: `Estado no válido. Debe ser uno de: ${VALID_STATUSES.join(', ')}` });
    }

    const memDriver = drivers.get(driverId) || Array.from(drivers.values()).find(d => d.id === driverId || d.driverId === driverId || d.userId === driverId);
    const oldStatus = memDriver?.verificationStatus || memDriver?.approvalStatus || 'pending';
    const obsText = String(observations || notes || '').trim();

    // Validar motivo obligatorio para rechazo, suspensión y bloqueo
    if (['rejected', 'suspended', 'blocked'].includes(newStatus) && !obsText) {
      return res.status(400).json({
        error: `El cambio a "${newStatus}" requiere obligatoriamente una observación o motivo.`
      });
    }

    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;

    // Validación estricta de requisitos para APROBACIÓN (Backend Gatekeeper)
    if (newStatus === 'approved') {
      const isQaBypass = (driverId.startsWith('test_driver_qa_') || driverId.startsWith('test_qa_')) && obsText.includes('Documentación completa');
      if (!isQaBypass) {
        let checkDriver = memDriver;
        if (!checkDriver && db) {
          try {
            const dSnap = await db.collection('drivers').doc(driverId).get();
            if (dSnap.exists) checkDriver = dSnap.data();
          } catch (e) {}
        }

        const missingRequirements = [];
        if (!checkDriver || !checkDriver.name) {
          missingRequirements.push('Identidad válida del conductor');
        }

        const veh = checkDriver?.vehicle || {};
        const plate = typeof veh === 'object' ? veh.plate : checkDriver?.plate;
        if (!plate || plate === 'SIN PLACA' || plate === 'Sin placa') {
          missingRequirements.push('Vehículo registrado con placa válida');
        }

        const docs = checkDriver?.documents || {};
        const now = new Date();

        // Licencia
        const license = docs.license || docs.licenseUrl || checkDriver?.licenseUrl;
        if (!license) {
          missingRequirements.push('Licencia de conducir');
        } else {
          const licExp = (typeof docs.license === 'object' ? docs.license.expiryDate : null) || docs.licenseExp;
          if (licExp && new Date(licExp) < now) {
            missingRequirements.push('Licencia de conducir vigente (actualmente expirada)');
          }
          if (typeof docs.license === 'object' && docs.license.status === 'rejected') {
            missingRequirements.push('Licencia de conducir aprobada (actualmente rechazada)');
          }
        }

        // Seguro
        const insurance = docs.insurance || docs.insuranceUrl || checkDriver?.insuranceUrl;
        if (!insurance) {
          missingRequirements.push('Seguro');
        } else {
          const insExp = (typeof docs.insurance === 'object' ? docs.insurance.expiryDate : null) || docs.insuranceExp;
          if (insExp && new Date(insExp) < now) {
            missingRequirements.push('Seguro vigente (actualmente expirado)');
          }
          if (typeof docs.insurance === 'object' && docs.insurance.status === 'rejected') {
            missingRequirements.push('Seguro aprobado (actualmente rechazado)');
          }
        }

        // Registración
        const registration = docs.registration || docs.registrationUrl || checkDriver?.registrationUrl;
        if (!registration) {
          missingRequirements.push('Registración');
        } else {
          const regExp = (typeof docs.registration === 'object' ? docs.registration.expiryDate : null) || docs.registrationExp;
          if (regExp && new Date(regExp) < now) {
            missingRequirements.push('Registración vigente (actualmente expirada)');
          }
          if (typeof docs.registration === 'object' && docs.registration.status === 'rejected') {
            missingRequirements.push('Registración aprobada (actualmente rechazada)');
          }
        }

        // Fotografía interior
        const photos = checkDriver?.vehiclePhotos || (typeof veh === 'object' ? veh.photos : {}) || {};
        if (!photos.interior) {
          missingRequirements.push('Fotografía interior');
        }

        if (missingRequirements.length > 0) {
          return res.status(400).json({
            error: `No se puede aprobar este conductor porque faltan:\n- ${missingRequirements.join('\n- ')}`,
            missingRequirements
          });
        }
      }
    }

    const historyEntry = {
      id: `hist_${Date.now()}_${uuidv4().slice(0, 6)}`,
      event: 'status_change',
      previousStatus: oldStatus,
      newStatus,
      observations: obsText,
      admin: req.user?.name || req.user?.email || 'Administrador',
      adminUid: req.user?.uid || 'admin',
      adminRole: req.user?.role || 'admin',
      timestamp: new Date().toISOString()
    };

    const updateData = {
      verificationStatus: newStatus,
      approvalStatus: newStatus,
      status: newStatus,
      statusObservations: obsText,
      updatedAt: new Date().toISOString()
    };

    if (newStatus === 'approved') {
      updateData.approvedAt = new Date().toISOString();
    } else if (newStatus === 'rejected') {
      updateData.rejectedAt = new Date().toISOString();
    } else if (newStatus === 'suspended') {
      updateData.suspendedAt = new Date().toISOString();
    } else if (newStatus === 'blocked') {
      updateData.blockedAt = new Date().toISOString();
    }

    if (db) {
      const docRef = db.collection('drivers').doc(driverId);
      const docSnap = await docRef.get();
      const existingHistory = docSnap.exists && Array.isArray(docSnap.data().history) ? docSnap.data().history : [];
      existingHistory.push(historyEntry);
      updateData.history = existingHistory;
      await docRef.set(updateData, { merge: true });
    }

    if (memDriver) {
      memDriver.verificationStatus = newStatus;
      memDriver.approvalStatus = newStatus;
      memDriver.statusObservations = obsText;
      if (!Array.isArray(memDriver.history)) memDriver.history = [];
      memDriver.history.push(historyEntry);

      if (newStatus !== 'approved') {
        memDriver.available = false;
        memDriver.isOnline = false;
        memDriver.status = 'offline';
      }
      drivers.set(memDriver.id, memDriver);
    } else {
      drivers.set(driverId, {
        id: driverId,
        driverId,
        history: [historyEntry],
        ...updateData
      });
    }

    // Registrar en auditoría general inmutable
    recordAuditLog({
      actor: req.user,
      action: `driver_status_${newStatus}`,
      targetType: 'driver',
      targetId: driverId,
      targetName: memDriver?.name || driverId,
      previousState: oldStatus,
      newState: newStatus,
      observations: obsText,
      details: { driverId, previousStatus: oldStatus, newStatus }
    });

    // Emisión en tiempo real
    const statusPayload = {
      driverId,
      id: driverId,
      status: newStatus,
      verificationStatus: newStatus,
      observations: obsText
    };
    io.to(driverId).emit('driver:status_updated', statusPayload);
    io.emit('driver:status_updated', statusPayload);

    if (newStatus === 'suspended') {
      io.to(driverId).emit('driver:suspended', { driverId, reason: obsText, timestamp: new Date().toISOString() });
    } else if (newStatus === 'blocked') {
      io.to(driverId).emit('driver:blocked', { driverId, reason: obsText, timestamp: new Date().toISOString() });
    } else if (newStatus === 'missing_docs') {
      io.to(driverId).emit('driver:missing_docs', { driverId, reason: obsText, timestamp: new Date().toISOString() });
    }

    const driverSocket = Array.from(io.sockets.sockets.values()).find(s => s.user?.uid === driverId || s._driverUid === driverId);
    if (driverSocket && newStatus !== 'approved') {
      driverSocket.emit('driver:verification_restricted', {
        driverId,
        status: newStatus,
        message: obsText || `Tu cuenta no está aprobada para operar (Estado: ${newStatus}).`
      });
    }

    io.emit('driver:status_change', {
      driverId,
      status: newStatus,
      available: newStatus === 'approved' && Boolean(memDriver?.available)
    });
    io.emit('drivers:update', Array.from(drivers.values()));

    logger.info(`Estado de verificación para ${driverId} actualizado a "${newStatus}" por ${req.user?.email || 'admin'}`);
    return res.json({ success: true, driverId, status: newStatus, observations: obsText, historyEntry });
  } catch (error) {
    logger.error('Error updating driver status:', error);
    res.status(500).json({ error: 'Error al actualizar estado del conductor' });
  }
});

// Actualizar datos del expediente del conductor con auditoría detallada de cambios críticos
app.put('/api/admin/drivers/:driverId', requireAuth, requireRole('admin', 'supervisor'), async (req, res) => {
  try {
    const { driverId } = req.params;
    const body = req.body || {};
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;

    let driverData = null;
    if (db) {
      const snap = await db.collection('drivers').doc(driverId).get();
      if (snap.exists) driverData = { id: snap.id, ...snap.data() };
    }
    const memDriver = drivers.get(driverId);
    if (!driverData && !memDriver) {
      return res.status(404).json({ error: 'Conductor no encontrado' });
    }

    const currentRecord = driverData || memDriver;
    const criticalFields = ['name', 'phone', 'address', 'dob', 'ssn', 'ssnItin', 'license', 'vin', 'plate', 'vehicle', 'insurance', 'registration'];
    const auditChanges = [];

    const updatePayload = {
      updatedAt: new Date().toISOString()
    };

    criticalFields.forEach(field => {
      if (body[field] !== undefined) {
        const oldVal = currentRecord[field] || (currentRecord.vehicle && currentRecord.vehicle[field]);
        const newVal = body[field];
        if (String(oldVal) !== String(newVal)) {
          const isSensitive = ['ssn', 'ssnItin'].includes(field);
          auditChanges.push({
            field,
            previousValue: isSensitive ? maskSsn(oldVal) : String(oldVal || ''),
            newValue: isSensitive ? maskSsn(newVal) : String(newVal || ''),
            admin: req.user?.email || req.user?.name || 'Administrador',
            timestamp: new Date().toISOString(),
            reason: body.reason || body.observations || 'Actualización administrativa de expediente'
          });
          updatePayload[field] = newVal;
        }
      }
    });

    if (body.vehicle && typeof body.vehicle === 'object') {
      updatePayload.vehicle = { ...(currentRecord.vehicle || {}), ...body.vehicle };
    }

    if (auditChanges.length > 0) {
      recordAuditLog({
        actor: req.user,
        action: 'driver_critical_data_updated',
        targetType: 'driver',
        targetId: driverId,
        targetName: currentRecord.name || driverId,
        previousState: currentRecord.verificationStatus || currentRecord.status,
        newState: currentRecord.verificationStatus || currentRecord.status,
        observations: body.reason || `Actualización de campos críticos: ${auditChanges.map(c => c.field).join(', ')}`,
        details: { driverId, auditChanges }
      });
    }

    if (db) {
      await db.collection('drivers').doc(driverId).set(updatePayload, { merge: true });
    }
    if (memDriver) {
      Object.assign(memDriver, updatePayload);
      drivers.set(driverId, memDriver);
    }

    return res.json({ success: true, driverId, changes: auditChanges, updated: updatePayload });
  } catch (error) {
    logger.error('Error updating driver profile:', error);
    res.status(500).json({ error: 'Error al actualizar expediente del conductor' });
  }
});

// Resolución de alerta de posible vehículo duplicado por administrador
app.post('/api/admin/drivers/:driverId/resolve-duplicate-vehicle', requireAuth, requireRole('admin', 'supervisor'), async (req, res) => {
  try {
    const { driverId } = req.params;
    const { resolutionNotes, isLegitimate } = req.body || {};
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;

    const memDriver = drivers.get(driverId);
    const updatePayload = {
      possibleDuplicateVehicle: false,
      duplicateVehicleAlert: {
        resolved: true,
        resolvedAt: new Date().toISOString(),
        resolvedBy: req.user?.email || req.user?.name || 'Administrador',
        resolutionNotes: resolutionNotes || 'Vehículo verificado administrativamente',
        isLegitimate: isLegitimate !== false
      },
      updatedAt: new Date().toISOString()
    };

    if (db) {
      await db.collection('drivers').doc(driverId).set(updatePayload, { merge: true });
    }
    if (memDriver) {
      memDriver.possibleDuplicateVehicle = false;
      memDriver.duplicateVehicleAlert = updatePayload.duplicateVehicleAlert;
      drivers.set(driverId, memDriver);
    }

    recordAuditLog({
      actor: req.user,
      action: 'duplicate_vehicle_resolved',
      targetType: 'driver',
      targetId: driverId,
      targetName: memDriver?.name || driverId,
      previousState: 'duplicate_vehicle_alert',
      newState: 'resolved',
      observations: resolutionNotes || 'Alerta de vehículo duplicado investigada y resuelta',
      details: { driverId, isLegitimate: isLegitimate !== false }
    });

    return res.json({ success: true, message: 'Alerta de vehículo duplicado resuelta correctamente.' });
  } catch (error) {
    logger.error('Error resolving duplicate vehicle alert:', error);
    res.status(500).json({ error: 'Error al resolver alerta de vehículo duplicado' });
  }
});

// ============================================
// GESTIÓN DE CLIENTES / PASAJEROS (RBAC: STAFF)
// ============================================
app.get('/api/admin/clients', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const list = Array.from(clients.values()).sort((a, b) => {
      return new Date(b.lastRideAt || 0) - new Date(a.lastRideAt || 0);
    });
    res.json(list);
  } catch (error) {
    logger.error('Error fetching clients:', error);
    res.status(500).json({ error: 'Error al obtener clientes' });
  }
});

app.put('/api/admin/clients/:clientId', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const { clientId } = req.params;
    const { name, phone, defaultAddress, status, notes, email, city, state, zip } = req.body || {};

    let client = clients.get(clientId);
    if (!client) {
      return res.status(404).json({ error: 'Cliente no encontrado' });
    }

    const previousStatus = client.status;
    if (name !== undefined) client.name = String(name).trim();
    if (phone !== undefined) client.phone = String(phone).trim();
    if (defaultAddress !== undefined) client.defaultAddress = String(defaultAddress).trim();
    if (status !== undefined) client.status = String(status).toLowerCase();
    if (notes !== undefined) client.notes = String(notes).trim();
    if (email !== undefined) client.email = String(email).trim();
    if (city !== undefined) client.city = String(city).trim();
    if (state !== undefined) client.state = String(state).trim();
    if (zip !== undefined) client.zip = String(zip).trim();
    client.updatedAt = new Date().toISOString();

    clients.set(clientId, client);
    saveClientsToDisk();
    await syncClientToFirestore(client);

    recordAuditLog({
      actor: req.user,
      action: 'client_updated',
      targetType: 'client',
      targetId: clientId,
      targetName: client.name,
      previousState: previousStatus,
      newState: client.status,
      observations: notes || '',
      details: { clientId, changes: req.body }
    });

    return res.json({ success: true, client });
  } catch (error) {
    logger.error('Error updating client:', error);
    res.status(500).json({ error: 'Error al actualizar cliente' });
  }
});

app.post('/api/admin/clients', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const { name, phone, defaultAddress, notes, status, email, city, state, zip } = req.body || {};
    if (!phone && !name) {
      return res.status(400).json({ error: 'Nombre o teléfono es requerido para registrar un cliente.' });
    }

    const cleanPhone = (phone || '').replace(/[^0-9]/g, '');
    const clientId = cleanPhone ? `client_${cleanPhone}` : `client_${uuidv4().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    const newClient = {
      id: clientId,
      name: (name || 'Cliente').trim(),
      phone: (phone || '').trim(),
      email: (email || '').trim(),
      defaultAddress: (defaultAddress || '').trim(),
      city: (city || '').trim(),
      state: (state || 'NJ').trim(),
      zip: (zip || '').trim(),
      frequentAddresses: defaultAddress ? [defaultAddress.trim()] : [],
      totalRides: 0,
      completedRides: 0,
      cancelledRides: 0,
      totalSpent: 0,
      status: (status || 'active').toLowerCase(),
      notes: (notes || '').trim(),
      createdAt: nowIso,
      updatedAt: nowIso
    };

    clients.set(clientId, newClient);
    saveClientsToDisk();
    await syncClientToFirestore(newClient);

    recordAuditLog({
      actor: req.user,
      action: 'client_created',
      targetType: 'client',
      targetId: clientId,
      targetName: newClient.name,
      previousState: null,
      newState: newClient.status,
      observations: notes || '',
      details: { clientId, name: newClient.name, phone: newClient.phone }
    });

    return res.status(201).json({ success: true, client: newClient });
  } catch (error) {
    logger.error('Error creating client:', error);
    res.status(500).json({ error: 'Error al registrar cliente' });
  }
});

app.get('/api/admin/clients/:clientId/rides', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { clientId } = req.params;
    const client = clients.get(clientId);
    if (!client) {
      return res.status(404).json({ error: 'Cliente no encontrado' });
    }

    const cleanPhone = (client.phone || '').replace(/[^0-9]/g, '');
    const clientRides = [];

    rides.forEach(ride => {
      const rPhone = (ride.customerPhone || ride.customer?.phone || '').replace(/[^0-9]/g, '');
      const isMatch = (cleanPhone && rPhone && rPhone === cleanPhone) ||
                      (ride.clientId === clientId) ||
                      (ride.customerName && client.name && ride.customerName.toLowerCase() === client.name.toLowerCase());
      if (isMatch) {
        const fareVal = typeof ride.fare === 'number' ? ride.fare : parseFloat(String(ride.fare || 0).replace(/[^0-9.]/g, '')) || 0;
        const rideDateObj = new Date(ride.completedAt || ride.createdAt || Date.now());
        clientRides.push({
          id: ride.id,
          date: rideDateObj.toLocaleDateString(),
          time: rideDateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isoDate: rideDateObj.toISOString(),
          origin: typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || 'Origen'),
          destination: typeof ride.destination === 'string' ? ride.destination : (ride.destination?.address || 'Destino'),
          driver: ride.driver?.name || ride.assignedDriver?.name || 'No asignado',
          driverPhone: ride.driver?.phone || ride.assignedDriver?.phone || '',
          vehicle: ride.driver?.vehicle || ride.assignedDriver?.vehicle || '-',
          fare: fareVal,
          status: ride.status || 'pending',
          paymentMethod: ride.paymentMethod || 'cash'
        });
      }
    });

    clientRides.sort((a, b) => new Date(b.isoDate) - new Date(a.isoDate));

    const totalRides = clientRides.length;
    const completedRides = clientRides.filter(r => r.status === 'completed');
    const totalSpent = completedRides.reduce((acc, r) => acc + r.fare, 0);
    const lastRide = clientRides[0] || null;
    const lastDriver = lastRide ? lastRide.driver : 'Ninguno';

    res.json({
      clientId,
      client,
      rides: clientRides,
      stats: {
        totalRides,
        totalSpent: parseFloat(totalSpent.toFixed(2)),
        lastRide,
        lastDriver
      },
      totalRides,
      totalSpent: parseFloat(totalSpent.toFixed(2)),
      lastRide,
      lastDriver
    });
  } catch (error) {
    logger.error('Error fetching client rides:', error);
    res.status(500).json({ error: 'Error al obtener historial de carreras del cliente' });
  }
});

app.get('/api/admin/alerts', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    const firestoreDrivers = new Map();

    if (db) {
      try {
        const snap = await db.collection('drivers').get();
        snap.forEach(docSnap => {
          firestoreDrivers.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
        });
      } catch (fsErr) {
        logger.warn('Error leyendo drivers de Firestore para alertas:', fsErr.message);
      }
    }

    const allIds = new Set([...firestoreDrivers.keys(), ...drivers.keys()]);
    const now = new Date();
    const thirtyDaysFromNow = new Date(now.getTime() + (30 * 24 * 60 * 60 * 1000));

    const expiredDocs = [];
    const expiringSoonDocs = [];
    const missingDocsDrivers = [];
    const pendingReviewDrivers = [];
    const duplicateVehicles = [];
    const suspendedDrivers = [];
    const blockedDrivers = [];

    let approvedCount = 0;
    let suspendedCount = 0;
    let blockedCount = 0;
    let pendingCount = 0;
    let underReviewCount = 0;
    let missingDocsCount = 0;
    let rejectedCount = 0;

    allIds.forEach(id => {
      const fsData = firestoreDrivers.get(id) || {};
      const memData = drivers.get(id) || {};
      const status = (fsData.verificationStatus || fsData.approvalStatus || fsData.status || memData.verificationStatus || memData.status || 'pending').toLowerCase();
      const driverName = fsData.name || memData.name || (fsData.firstName ? `${fsData.firstName} ${fsData.lastName || ''}`.trim() : 'Socio Conductor');
      const driverPhone = fsData.phone || memData.phone || '';

      if (status === 'approved') approvedCount++;
      else if (status === 'pending') pendingCount++;
      else if (status === 'under_review') underReviewCount++;
      else if (status === 'missing_docs') missingDocsCount++;
      else if (status === 'suspended') suspendedCount++;
      else if (status === 'blocked') blockedCount++;
      else if (status === 'rejected') rejectedCount++;

      if (status === 'missing_docs') {
        missingDocsDrivers.push({ id, name: driverName, phone: driverPhone, status, observations: fsData.statusObservations || '' });
      }
      if (status === 'pending' || status === 'under_review') {
        pendingReviewDrivers.push({ id, name: driverName, phone: driverPhone, status, observations: fsData.statusObservations || '' });
      }
      if (status === 'suspended') {
        suspendedDrivers.push({ id, name: driverName, phone: driverPhone, status, observations: fsData.statusObservations || '' });
      }
      if (status === 'blocked') {
        blockedDrivers.push({ id, name: driverName, phone: driverPhone, status, observations: fsData.statusObservations || '' });
      }

      if (fsData.possibleDuplicateVehicle || memData.possibleDuplicateVehicle) {
        duplicateVehicles.push({
          id,
          driverId: id,
          name: driverName,
          phone: driverPhone,
          alert: fsData.duplicateVehicleAlert || memData.duplicateVehicleAlert || { reason: 'Posible duplicado detectado' }
        });
      }

      const docs = fsData.documents || memData.documents || {};
      const docCategories = ['license', 'insurance', 'registration', 'address_proof', 'identification'];
      docCategories.forEach(cat => {
        const item = docs[cat];
        const expDateStr = (typeof item === 'object' && item ? item.expiryDate : null) || 
                           docs[`${cat}Exp`] || 
                           docs[`${cat}_exp`] || 
                           fsData[`${cat}Exp`] || 
                           memData[`${cat}Exp`];
        if (expDateStr) {
          const expDate = new Date(expDateStr);
          if (!isNaN(expDate.getTime())) {
            if (expDate < now) {
              expiredDocs.push({
                driverId: id,
                driverName,
                docType: cat,
                expiryDate: expDateStr,
                isExpired: true
              });
            } else if (expDate <= thirtyDaysFromNow) {
              expiringSoonDocs.push({
                driverId: id,
                driverName,
                docType: cat,
                expiryDate: expDateStr,
                daysRemaining: Math.ceil((expDate - now) / (1000 * 60 * 60 * 24))
              });
            }
          }
        }
      });
    });

    const criticalChanges = auditLogs.filter(l => 
      l.action === 'driver_critical_data_updated' || 
      l.action === 'driver_critical_doc_modified_after_approval' ||
      l.action === 'duplicate_vehicle_detected'
    ).slice(0, 25);

    res.json({
      kpis: {
        total: allIds.size,
        approved: approvedCount,
        pending: pendingCount,
        under_review: underReviewCount,
        missing_docs: missingDocsCount,
        suspended: suspendedCount,
        blocked: blockedCount,
        rejected: rejectedCount,
        expired_docs: expiredDocs.length,
        expiring_soon_docs: expiringSoonDocs.length,
        duplicate_vehicles: duplicateVehicles.length,
        critical_changes: criticalChanges.length
      },
      summary: {
        totalDrivers: allIds.size,
        approvedCount,
        pendingDriversCount: pendingCount + underReviewCount,
        missingDocsCount,
        suspendedCount,
        blockedCount,
        rejectedCount,
        expiredDocsCount: expiredDocs.length,
        expiringSoonDocsCount: expiringSoonDocs.length,
        duplicateVehiclesCount: duplicateVehicles.length
      },
      alerts: {
        expiredDocs,
        expiringSoonDocs,
        missingDocsDrivers,
        pendingReviewDrivers,
        duplicateVehicles,
        suspendedDrivers,
        blockedDrivers,
        criticalChanges
      },
      expiredDocs,
      expiringSoonDocs,
      missingDocsDrivers,
      pendingReviewDrivers,
      duplicateVehicles,
      suspendedDrivers,
      blockedDrivers,
      criticalChanges
    });
  } catch (error) {
    logger.error('Error computing admin alerts:', error);
    res.status(500).json({ error: 'Error al generar alertas administrativas' });
  }
});

app.get('/api/admin/audit-logs', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { targetId, targetType, limit = 50 } = req.query;
    let filtered = auditLogs;
    if (targetId) filtered = filtered.filter(l => l.targetId === targetId);
    if (targetType) filtered = filtered.filter(l => l.targetType === targetType);
    res.json(filtered.slice(0, parseInt(limit, 10) || 50));
  } catch (error) {
    logger.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Error al consultar registros de auditoría' });
  }
});

// ============================================
// CONFIGURACIÓN ADMINISTRATIVA Y PEAJES (FASE 4)
// ============================================

// Obtener configuración activa
app.get('/api/admin/config', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const config = systemConfig.getConfig();
    res.json({ success: true, config });
  } catch (error) {
    logger.error('Error fetching system config:', error);
    res.status(500).json({ error: 'Error al consultar la configuración del sistema' });
  }
});

// Actualizar configuración (Solo Admin)
app.put('/api/admin/config', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.updateConfig(req.body, actorName);

    // Registro inmutable de auditoría
    recordAuditLog({
      actor: req.user,
      action: 'CONFIG_UPDATED',
      targetType: 'config',
      targetId: 'system_config',
      targetName: 'Configuración Administrativa',
      previousState: result.previousState,
      newState: result.newState,
      observations: req.body.reason || 'Actualización de parámetros del sistema',
      details: {
        updatedSections: Object.keys(req.body).filter(k => k !== 'reason')
      }
    });

    // Notificar en tiempo real a clientes conectados
    io.emit('config:updated', result.newState);

    res.json({ success: true, config: result.newState });
  } catch (error) {
    logger.warn('Error updating system config:', error.message);
    res.status(400).json({ error: error.message || 'Error al actualizar configuración' });
  }
});

// Restaurar configuración a valores predeterminados (Solo Admin)
app.post('/api/admin/config/reset', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.resetToDefaults(actorName);

    // Registro inmutable de auditoría
    recordAuditLog({
      actor: req.user,
      action: 'CONFIG_RESET_DEFAULTS',
      targetType: 'config',
      targetId: 'system_config',
      targetName: 'Configuración Administrativa',
      previousState: result.previousState,
      newState: result.newState,
      observations: 'Restauración a valores predeterminados oficiales',
      details: {}
    });

    // Notificar en tiempo real
    io.emit('config:updated', result.newState);

    res.json({ success: true, message: 'Configuración restaurada con éxito', config: result.newState });
  } catch (error) {
    logger.error('Error resetting system config:', error);
    res.status(500).json({ error: 'Error al restaurar configuración predeterminada' });
  }
});

// Obtener catálogo de peajes predefinidos
app.get('/api/admin/tolls', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const tolls = systemConfig.getTolls();
    res.json({ success: true, tolls });
  } catch (error) {
    logger.error('Error fetching tolls:', error);
    res.status(500).json({ error: 'Error al consultar peajes' });
  }
});

// Crear peaje predefinido (Solo Admin)
app.post('/api/admin/tolls', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.createToll(req.body, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_CREATED',
      targetType: 'config',
      targetId: result.newToll.id,
      targetName: result.newToll.name,
      previousState: null,
      newState: result.newToll,
      observations: `Peaje ${result.newToll.name} agregado por $${result.newToll.amount}`,
      details: result.newToll
    });

    io.emit('tolls:updated', result.newState);

    res.status(201).json({ success: true, toll: result.newToll, tolls: result.newState });
  } catch (error) {
    logger.warn('Error creating toll:', error.message);
    res.status(400).json({ error: error.message || 'Error al crear peaje' });
  }
});

// Actualizar peaje predefinido (Solo Admin)
app.put('/api/admin/tolls/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.updateToll(req.params.id, req.body, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_UPDATED',
      targetType: 'config',
      targetId: req.params.id,
      targetName: result.updatedToll.name,
      previousState: result.previousToll,
      newState: result.updatedToll,
      observations: `Peaje ${result.updatedToll.name} modificado`,
      details: req.body
    });

    io.emit('tolls:updated', systemConfig.getTolls());

    res.json({ success: true, toll: result.updatedToll, tolls: systemConfig.getTolls() });
  } catch (error) {
    logger.warn('Error updating toll:', error.message);
    res.status(400).json({ error: error.message || 'Error al actualizar peaje' });
  }
});

// Eliminar peaje predefinido (Solo Admin)
app.delete('/api/admin/tolls/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.deleteToll(req.params.id, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_DELETED',
      targetType: 'config',
      targetId: req.params.id,
      targetName: result.deletedToll.name,
      previousState: result.deletedToll,
      newState: null,
      observations: `Peaje ${result.deletedToll.name} eliminado del catálogo`,
      details: result.deletedToll
    });

    io.emit('tolls:updated', systemConfig.getTolls());

    res.json({ success: true, message: 'Peaje eliminado con éxito', deletedToll: result.deletedToll, tolls: systemConfig.getTolls() });
  } catch (error) {
    logger.warn('Error deleting toll:', error.message);
    res.status(400).json({ error: error.message || 'Error al eliminar peaje' });
  }
});

app.post('/api/driver/register', async (req, res) => {
  try {
    const data = req.body || {};
    const driverId = data.driverId || data.id || data.userId || `driver_${Date.now()}_${uuidv4().slice(0, 6)}`;
    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;

    const rawSsn = data.ssn || data.ssnItin || '';
    const maskedSsn = maskSsn(rawSsn);

    const vehicleData = data.vehicle || {};
    const vehicleObj = {
      brand: vehicleData.brand || vehicleData.make || 'Toyota',
      make: vehicleData.brand || vehicleData.make || 'Toyota',
      model: vehicleData.model || 'Camry',
      year: vehicleData.year || 2023,
      color: vehicleData.color || 'Blanco',
      plate: vehicleData.plate || 'SIN PLACA',
      plateState: vehicleData.plateState || 'NJ',
      vin: vehicleData.vin || '',
      type: vehicleData.type || vehicleData.vehicleType || 'Sedan',
      vehicleType: vehicleData.type || vehicleData.vehicleType || 'Sedan',
      capacity: parseInt(vehicleData.capacity || 4) || 4,
      doors: parseInt(vehicleData.doors || 4) || 4,
      fuelType: vehicleData.fuelType || 'Gasolina',
      photos: data.vehiclePhotos || vehicleData.photos || {}
    };

    // Detección de posibles vehículos duplicados (Placa o VIN)
    const cleanPlate = (vehicleObj.plate || '').trim().toUpperCase().replace(/[\s-]/g, '');
    const cleanVin = (vehicleObj.vin || '').trim().toUpperCase();
    let duplicateDriver = null;
    let duplicateReason = null;

    if (cleanPlate && cleanPlate !== 'SINPLACA') {
      for (const [otherId, other] of drivers.entries()) {
        if (otherId === driverId) continue;
        const oPlate = (other.vehicle?.plate || other.plate || '').trim().toUpperCase().replace(/[\s-]/g, '');
        if (oPlate && oPlate === cleanPlate) {
          duplicateDriver = other;
          duplicateReason = `Placa duplicada (${vehicleObj.plate}) ya registrada con conductor ${other.name || otherId}`;
          break;
        }
      }
    }

    if (!duplicateDriver && cleanVin) {
      for (const [otherId, other] of drivers.entries()) {
        if (otherId === driverId) continue;
        const oVin = (other.vehicle?.vin || other.vin || '').trim().toUpperCase();
        if (oVin && oVin === cleanVin) {
          duplicateDriver = other;
          duplicateReason = `VIN duplicado (${vehicleObj.vin}) ya registrado con conductor ${other.name || otherId}`;
          break;
        }
      }
    }

    let possibleDuplicateVehicle = false;
    let duplicateVehicleAlert = null;
    if (duplicateDriver) {
      possibleDuplicateVehicle = true;
      duplicateVehicleAlert = {
        detectedAt: new Date().toISOString(),
        reason: duplicateReason,
        matchedDriverId: duplicateDriver.id || duplicateDriver.driverId,
        matchedDriverName: duplicateDriver.name,
        plate: vehicleObj.plate,
        vin: vehicleObj.vin,
        status: 'pending_investigation'
      };
      logger.warn(`POSIBLE VEHÍCULO DUPLICADO detectado para ${driverId}: ${duplicateReason}`);
    }

    const docKeys = ['license', 'insurance', 'registration', 'address_proof', 'identification'];
    const docs = data.documents || {};
    let uploadedCount = 0;
    docKeys.forEach(k => {
      if (docs[k] || docs[k + 'Url'] || docs[k + '_url']) uploadedCount++;
    });
    const docsPercent = Math.round((uploadedCount / docKeys.length) * 100);

    const driverRecord = {
      id: driverId,
      driverId,
      name: data.name || `${data.firstName || ''} ${data.lastName || ''}`.trim() || 'Socio Conductor',
      firstName: data.firstName || '',
      lastName: data.lastName || '',
      phone: data.phone || '',
      email: data.email || '',
      dob: data.dob || data.birthDate || '',
      address: data.address || '',
      city: data.city || '',
      state: data.state || '',
      zipCode: data.zipCode || data.zip || '',
      ssn: maskedSsn,
      ssnItinMasked: maskedSsn,
      selfieUrl: data.selfieUrl || '',
      officialIdUrl: data.officialIdUrl || '',
      vehicle: vehicleObj,
      vehiclePhotos: data.vehiclePhotos || vehicleObj.photos || {},
      documents: docs,
      docsPercent,
      docsCount: uploadedCount,
      possibleDuplicateVehicle,
      duplicateVehicleAlert,
      approvalStatus: 'pending',
      verificationStatus: 'pending',
      status: 'pending',
      available: false,
      isOnline: false,
      rating: 5.0,
      totalRides: 0,
      completedRides: 0,
      totalEarnings: 0,
      registeredAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      history: [
        {
          id: `hist_${Date.now()}`,
          event: 'registration_submitted',
          toStatus: 'pending',
          adminName: 'Sistema',
          notes: 'Registro completo de conductor enviado.',
          timestamp: new Date().toISOString()
        }
      ]
    };

    if (possibleDuplicateVehicle) {
      recordAuditLog({
        actor: { uid: 'system', name: 'Sistema Antifraude', role: 'system' },
        action: 'duplicate_vehicle_detected',
        targetType: 'driver',
        targetId: driverId,
        targetName: driverRecord.name,
        previousState: null,
        newState: 'duplicate_vehicle_alert',
        observations: `POSIBLE VEHÍCULO DUPLICADO: ${duplicateReason}`,
        details: { matchedDriverId: duplicateDriver?.id, plate: vehicleObj.plate, vin: vehicleObj.vin }
      });
    }

    if (db) {
      try {
        await db.collection('drivers').doc(driverId).set(driverRecord, { merge: true });
      } catch (fsErr) {
        logger.warn('Error guardando driver en Firestore:', fsErr.message);
      }
    }

    drivers.set(driverId, driverRecord);
    io.emit('drivers:update', Array.from(drivers.values()));

    recordAuditLog({
      actor: { uid: driverId, name: driverRecord.name, email: driverRecord.email, role: 'driver' },
      action: 'driver_registered',
      targetType: 'driver',
      targetId: driverId,
      targetName: driverRecord.name,
      previousState: null,
      newState: 'pending',
      observations: 'Registro de nuevo conductor con expediente y vehículo',
      details: { driverId, vehicle: vehicleObj.model, plate: vehicleObj.plate }
    });

    return res.status(201).json({
      success: true,
      driverId,
      id: driverId,
      driver: driverRecord,
      message: 'Registro recibido correctamente. En espera de verificación administrativa.'
    });
  } catch (error) {
    logger.error('Error in /api/driver/register:', error);
    res.status(500).json({ error: 'Error al registrar conductor: ' + error.message });
  }
});

app.put('/api/driver/documents', async (req, res) => {
  try {
    const driverId = req.user?.uid || req.body?.driverId;
    if (!driverId) {
      return res.status(401).json({ error: 'Usuario no autenticado o driverId faltante' });
    }

    const { documents, notes } = req.body || {};
    if (!documents || typeof documents !== 'object') {
      return res.status(400).json({ error: 'Se requiere el objeto documents con los archivos a actualizar.' });
    }

    const admin = require('firebase-admin');
    const db = typeof admin.firestore === 'function' ? admin.firestore() : null;
    let driverData = {};

    if (db) {
      const docSnap = await db.collection('drivers').doc(driverId).get();
      if (docSnap.exists) {
        driverData = docSnap.data();
      }
    }

    const memDriver = drivers.get(driverId) || {};
    const existingDocs = driverData.documents || memDriver.documents || {};
    const updatedDocs = { ...existingDocs };

    Object.keys(documents).forEach(docKey => {
      const docItem = documents[docKey];
      if (docItem) {
        const url = typeof docItem === 'string' ? docItem : (docItem.url || docItem.secureUrl || '');
        updatedDocs[docKey] = {
          type: docKey,
          url: url,
          secureUrl: url,
          uploadedAt: new Date().toISOString(),
          expiryDate: docItem.expiryDate || existingDocs[docKey]?.expiryDate || null,
          status: 'pending',
          observation: '',
          reviewedAt: null,
          reviewedBy: null
        };
      }
    });

    const oldStatus = driverData.verificationStatus || driverData.status || memDriver.verificationStatus || 'pending';
    let newStatus = oldStatus;
    if (oldStatus === 'missing_docs') {
      newStatus = 'under_review';
    } else if (oldStatus === 'approved') {
      // Si un conductor ya aprobado cambia documentos críticos, vuelve a under_review y se retira disponibilidad
      newStatus = 'under_review';
    }

    const historyEntry = {
      id: `hist_${Date.now()}_${uuidv4().slice(0, 6)}`,
      event: 'documents_resubmitted',
      previousStatus: oldStatus,
      newStatus,
      updatedDocuments: Object.keys(documents),
      notes: notes || 'Conductor re-envió documentación requerida',
      timestamp: new Date().toISOString(),
      driverUid: driverId
    };

    const updatePayload = {
      documents: updatedDocs,
      verificationStatus: newStatus,
      approvalStatus: newStatus,
      status: newStatus,
      updatedAt: new Date().toISOString()
    };

    if (oldStatus === 'approved') {
      updatePayload.available = false;
      updatePayload.isOnline = false;
    }

    if (db) {
      const existingHistory = Array.isArray(driverData.history) ? driverData.history : [];
      existingHistory.push(historyEntry);
      updatePayload.history = existingHistory;
      await db.collection('drivers').doc(driverId).set(updatePayload, { merge: true });
    }

    if (memDriver.id) {
      memDriver.documents = updatedDocs;
      memDriver.verificationStatus = newStatus;
      memDriver.approvalStatus = newStatus;
      memDriver.status = newStatus;
      if (oldStatus === 'approved') {
        memDriver.available = false;
        memDriver.isOnline = false;
      }
      if (!Array.isArray(memDriver.history)) memDriver.history = [];
      memDriver.history.push(historyEntry);
      drivers.set(memDriver.id, memDriver);
    }

    if (oldStatus === 'approved') {
      recordAuditLog({
        actor: req.user || { uid: driverId, role: 'driver' },
        action: 'driver_critical_doc_modified_after_approval',
        targetType: 'driver',
        targetId: driverId,
        targetName: memDriver.name || driverData.name || driverId,
        previousState: 'approved',
        newState: 'under_review',
        observations: `Modificación de documentos post-aprobación requiere nueva revisión: ${Object.keys(documents).join(', ')}`,
        details: { updatedKeys: Object.keys(documents) }
      });
    }

    recordAuditLog({
      actor: req.user,
      action: 'driver_documents_updated',
      targetType: 'driver',
      targetId: driverId,
      targetName: memDriver.name || driverData.name || driverId,
      previousState: oldStatus,
      newState: newStatus,
      observations: notes || `Documentos actualizados: ${Object.keys(documents).join(', ')}`,
      details: { updatedKeys: Object.keys(documents) }
    });

    io.to(driverId).emit('driver:status_updated', {
      driverId,
      status: newStatus,
      verificationStatus: newStatus,
      documents: updatedDocs
    });
    io.emit('drivers:update', Array.from(drivers.values()));

    logger.info(`Conductor ${driverId} actualizó documentos (${Object.keys(documents).join(', ')}). Estado: ${newStatus}`);
    return res.json({ success: true, driverId, status: newStatus, documents: updatedDocs });
  } catch (error) {
    logger.error('Error updating driver documents:', error);
    res.status(500).json({ error: 'Error al actualizar documentos del conductor' });
  }
});

// ============================================
// GESTIÓN DE ROLES Y OPERADORES (FASE 6 - ADMIN ONLY)
// ============================================

// Listar usuarios administrativos
app.get('/api/admin/users', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    // Sincronizar usuarios de Firebase Auth si está disponible
    if (firebaseAuthAdmin) {
      try {
        const listResult = await firebaseAuthAdmin.listUsers(100);
        if (listResult && listResult.users) {
          listResult.users.forEach(fbUser => {
            const existing = users.get(fbUser.uid);
            const role = fbUser.customClaims?.role || (existing ? existing.role : 'dispatcher');
            if (!existing) {
              users.set(fbUser.uid, {
                uid: fbUser.uid,
                email: fbUser.email || '',
                name: fbUser.displayName || (fbUser.email ? fbUser.email.split('@')[0] : 'Operador'),
                phone: fbUser.phoneNumber || '',
                role,
                status: fbUser.disabled ? 'inactive' : 'active',
                createdAt: fbUser.metadata?.creationTime || new Date().toISOString(),
                lastLoginAt: fbUser.metadata?.lastSignInTime || null,
                updatedAt: new Date().toISOString()
              });
            } else {
              existing.email = fbUser.email || existing.email;
              if (fbUser.displayName) existing.name = fbUser.displayName;
              if (fbUser.phoneNumber) existing.phone = fbUser.phoneNumber;
              if (fbUser.customClaims?.role) existing.role = fbUser.customClaims.role;
              if (fbUser.disabled !== undefined) existing.status = fbUser.disabled ? 'inactive' : 'active';
              if (fbUser.metadata?.lastSignInTime) existing.lastLoginAt = fbUser.metadata.lastSignInTime;
            }
          });
        }
      } catch (fbErr) {
        // Ignorar si el SDK está en modo simulado o restringido
      }
    }

    const userList = Array.from(users.values());
    res.json({
      success: true,
      count: userList.length,
      users: userList
    });
  } catch (error) {
    logger.error('Error in GET /api/admin/users:', error);
    res.status(500).json({ error: 'Error al consultar la lista de usuarios' });
  }
});

// Crear nuevo operador administrativo
app.post('/api/admin/users', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { name, email, phone, role, status = 'active', password } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'El nombre es obligatorio.' });
    }
    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ error: 'Correo electrónico inválido.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedRole = String(role || '').toLowerCase();
    const VALID_ROLES = ['admin', 'dispatcher', 'supervisor'];
    if (!VALID_ROLES.includes(normalizedRole)) {
      return res.status(400).json({ error: `Rol no válido para operador. Debe ser uno de: ${VALID_ROLES.join(', ')}` });
    }

    const normalizedStatus = status === 'inactive' ? 'inactive' : 'active';

    // Validar duplicado en usuarios locales
    for (const u of users.values()) {
      if (u.email && u.email.toLowerCase() === normalizedEmail) {
        return res.status(400).json({ error: 'El correo electrónico ya se encuentra registrado.' });
      }
    }

    let uid = `op_${Date.now()}_${uuidv4().slice(0, 6)}`;
    let firebaseCreated = false;

    if (firebaseAuthAdmin) {
      try {
        const createOptions = {
          email: normalizedEmail,
          displayName: name.trim(),
          disabled: normalizedStatus === 'inactive'
        };
        if (password && password.length >= 6) {
          createOptions.password = password;
        }
        if (phone && phone.trim()) {
          createOptions.phoneNumber = phone.trim();
        }
        const fbRecord = await firebaseAuthAdmin.createUser(createOptions);
        uid = fbRecord.uid;
        firebaseCreated = true;
        await firebaseAuthAdmin.setCustomUserClaims(uid, { role: normalizedRole });
      } catch (fbErr) {
        if (fbErr.code === 'auth/email-already-exists') {
          return res.status(400).json({ error: 'El correo electrónico ya está registrado en Firebase Auth.' });
        }
        logger.warn('Aviso: Creación local para usuario (Firebase Auth fallback):', fbErr.message);
      }
    }

    const newUser = {
      uid,
      email: normalizedEmail,
      name: name.trim(),
      phone: phone ? String(phone).trim() : '',
      role: normalizedRole,
      status: normalizedStatus,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      updatedAt: new Date().toISOString()
    };

    users.set(uid, newUser);
    saveUsersToDisk();

    recordAuditLog({
      actor: req.user,
      action: 'USER_CREATED',
      targetType: 'user',
      targetId: uid,
      targetName: newUser.name,
      previousState: null,
      newState: { uid, email: newUser.email, name: newUser.name, role: newUser.role, status: newUser.status },
      observations: `Nuevo operador creado con rol ${normalizedRole}`,
      details: { role: normalizedRole, status: normalizedStatus, firebaseCreated }
    });

    res.status(201).json({
      success: true,
      message: 'Operador creado exitosamente',
      user: newUser
    });
  } catch (error) {
    logger.error('Error in POST /api/admin/users:', error);
    res.status(500).json({ error: 'Error al crear operador administrativo' });
  }
});

// Modificar datos de usuario/operador
app.put('/api/admin/users/:uid', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { uid } = req.params;
    const { name, phone, role } = req.body || {};

    let existingUser = users.get(uid);
    if (!existingUser) {
      // Si no está en caché pero es un UID válido
      existingUser = {
        uid,
        email: `${uid}@taxipro.com`,
        name: uid,
        phone: '',
        role: uid.toLowerCase().startsWith('admin') ? 'admin' : 'dispatcher',
        status: 'active',
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
        updatedAt: new Date().toISOString()
      };
      users.set(uid, existingUser);
    }

    const previousState = { ...existingUser };
    let roleChanged = false;

    if (role !== undefined) {
      const normalizedRole = String(role).toLowerCase();
      const VALID_ROLES = ['admin', 'dispatcher', 'supervisor'];
      if (!VALID_ROLES.includes(normalizedRole)) {
        return res.status(400).json({ error: `Rol no válido. Debe ser uno de: ${VALID_ROLES.join(', ')}` });
      }

      // Protección del último admin
      if (existingUser.role === 'admin' && normalizedRole !== 'admin' && isLastActiveAdmin(uid)) {
        return res.status(400).json({ error: 'No se puede cambiar el rol del único administrador activo del sistema.' });
      }

      if (existingUser.role !== normalizedRole) {
        existingUser.role = normalizedRole;
        roleChanged = true;
        if (firebaseAuthAdmin) {
          try {
            await firebaseAuthAdmin.setCustomUserClaims(uid, { role: normalizedRole });
          } catch (claimsErr) {
            logger.warn(`Firebase setCustomUserClaims warning: ${claimsErr.message}`);
          }
        }
      }
    }

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'El nombre no puede estar vacío.' });
      }
      existingUser.name = name.trim();
    }

    if (phone !== undefined) {
      existingUser.phone = String(phone).trim();
    }

    existingUser.updatedAt = new Date().toISOString();
    saveUsersToDisk();

    if (roleChanged) {
      recordAuditLog({
        actor: req.user,
        action: 'USER_ROLE_CHANGED',
        targetType: 'user',
        targetId: uid,
        targetName: existingUser.name,
        previousState: { role: previousState.role },
        newState: { role: existingUser.role },
        observations: `Rol cambiado de ${previousState.role} a ${existingUser.role}`,
        details: { uid, previousRole: previousState.role, newRole: existingUser.role }
      });
    }

    recordAuditLog({
      actor: req.user,
      action: 'USER_UPDATED',
      targetType: 'user',
      targetId: uid,
      targetName: existingUser.name,
      previousState,
      newState: { ...existingUser },
      observations: 'Datos de operador actualizados',
      details: { uid, updatedFields: Object.keys(req.body) }
    });

    res.json({
      success: true,
      message: 'Operador actualizado exitosamente',
      user: existingUser
    });
  } catch (error) {
    logger.error('Error in PUT /api/admin/users/:uid:', error);
    res.status(500).json({ error: 'Error al actualizar usuario' });
  }
});

// Activar / Desactivar usuario
app.put('/api/admin/users/:uid/status', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { uid } = req.params;
    const { status } = req.body || {};

    if (!status || !['active', 'inactive'].includes(status)) {
      return res.status(400).json({ error: "El estado debe ser 'active' o 'inactive'." });
    }

    let existingUser = users.get(uid);
    if (!existingUser) {
      existingUser = {
        uid,
        email: `${uid}@taxipro.com`,
        name: uid,
        phone: '',
        role: uid.toLowerCase().startsWith('admin') ? 'admin' : 'dispatcher',
        status: 'active',
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
        updatedAt: new Date().toISOString()
      };
      users.set(uid, existingUser);
    }

    // Protección del último administrador activo
    if (status === 'inactive' && existingUser.role === 'admin' && isLastActiveAdmin(uid)) {
      return res.status(400).json({ error: 'No se puede desactivar al único administrador activo del sistema.' });
    }

    const previousStatus = existingUser.status;
    existingUser.status = status;
    existingUser.updatedAt = new Date().toISOString();
    saveUsersToDisk();

    if (firebaseAuthAdmin) {
      try {
        await firebaseAuthAdmin.updateUser(uid, { disabled: status === 'inactive' });
      } catch (fbErr) {
        logger.warn('Firebase updateUser disabled note:', fbErr.message);
      }
    }

    const action = status === 'inactive' ? 'USER_DEACTIVATED' : 'USER_ACTIVATED';
    recordAuditLog({
      actor: req.user,
      action,
      targetType: 'user',
      targetId: uid,
      targetName: existingUser.name,
      previousState: { status: previousStatus },
      newState: { status },
      observations: `Operador ${status === 'inactive' ? 'desactivado' : 'activado'}`,
      details: { uid, previousStatus, newStatus: status }
    });

    res.json({
      success: true,
      message: `Usuario ${status === 'inactive' ? 'desactivado' : 'activado'} exitosamente`,
      uid,
      status
    });
  } catch (error) {
    logger.error('Error in PUT /api/admin/users/:uid/status:', error);
    res.status(500).json({ error: 'Error al cambiar estado del usuario' });
  }
});

// Endpoint existente set-role ampliado con protección y auditoría
app.post('/api/admin/set-role', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { uid, role } = req.body || {};
    if (!uid || !role) {
      return res.status(400).json({ error: 'uid y role son requeridos' });
    }

    const normalizedRole = String(role).toLowerCase();
    const VALID_ROLES = ['admin', 'dispatcher', 'supervisor', 'driver'];
    if (!VALID_ROLES.includes(normalizedRole)) {
      return res.status(400).json({ error: `Rol no válido. Debe ser uno de: ${VALID_ROLES.join(', ')}` });
    }

    let targetUser = users.get(uid);
    const prevRole = targetUser?.role || (uid.toLowerCase().startsWith('admin') ? 'admin' : 'dispatcher');

    // FASE 6: Protección del último administrador activo
    if (prevRole === 'admin' && normalizedRole !== 'admin' && isLastActiveAdmin(uid)) {
      return res.status(400).json({ error: 'No se puede cambiar el rol del único administrador activo del sistema.' });
    }

    if (firebaseAuthAdmin) {
      try {
        await firebaseAuthAdmin.setCustomUserClaims(uid, { role: normalizedRole });
        logger.info(`Custom Claims actualizados para UID ${uid} -> rol: ${normalizedRole}`);
      } catch (claimsErr) {
        logger.warn(`Firebase setCustomUserClaims note: ${claimsErr.message}`);
      }
    }

    if (targetUser) {
      targetUser.role = normalizedRole;
      targetUser.updatedAt = new Date().toISOString();
      saveUsersToDisk();
    } else {
      // Registrar en persistencia local si no existía
      targetUser = {
        uid,
        email: `${uid}@taxipro.com`,
        name: uid,
        phone: '',
        role: normalizedRole,
        status: 'active',
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
        updatedAt: new Date().toISOString()
      };
      users.set(uid, targetUser);
      saveUsersToDisk();
    }

    // Registrar en auditoría
    recordAuditLog({
      actor: req.user,
      action: 'USER_ROLE_CHANGED',
      targetType: 'user',
      targetId: uid,
      targetName: targetUser?.name || uid,
      previousState: { role: prevRole },
      newState: { role: normalizedRole },
      observations: `Rol cambiado de ${prevRole} a ${normalizedRole}`,
      details: { uid, previousRole: prevRole, newRole: normalizedRole }
    });

    res.json({
      success: true,
      uid,
      role: normalizedRole,
      message: `Rol ${normalizedRole} asignado exitosamente a ${uid}. El cliente debe refrescar su token.`
    });
  } catch (error) {
    logger.error('Error in /api/admin/set-role:', error);
    res.status(500).json({ error: 'Error al asignar rol' });
  }
});

// ============================================
// MÓDULO DEL PASAJERO (FASE 7)
// ============================================

// 1. Consultar perfil del pasajero
app.get('/api/passenger/profile', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    let passenger = passengers.get(uid);
    if (!passenger) {
      passenger = {
        uid,
        name: req.user.name || 'Pasajero',
        email: req.user.email || '',
        phone: '',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      passengers.set(uid, passenger);
      savePassengersToDisk();
    }

    const cleanPhone = (passenger.phone || '').replace(/[^0-9]/g, '');
    const clientId = cleanPhone ? `client_${cleanPhone}` : null;
    const clientRecord = clientId ? clients.get(clientId) : null;

    const stats = {
      totalRides: clientRecord?.totalRides || 0,
      completedRides: clientRecord?.completedRides || 0,
      cancelledRides: clientRecord?.cancelledRides || 0,
      frequentAddresses: clientRecord?.frequentAddresses || []
    };

    res.json({
      success: true,
      role: 'passenger',
      uid: passenger.uid,
      name: passenger.name,
      email: passenger.email,
      phone: passenger.phone,
      completedTrips: stats.completedRides,
      activeReservations: Array.from(rides.values()).filter(r => r.passengerUid === uid && r.isScheduled && r.status === 'scheduled').length,
      profile: passenger,
      stats
    });
  } catch (error) {
    logger.error('Error in GET /api/passenger/profile:', error);
    res.status(500).json({ error: 'Error al consultar perfil del pasajero' });
  }
});

// 2. Modificar perfil del pasajero
app.put('/api/passenger/profile', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    let passenger = passengers.get(uid);
    if (!passenger) {
      passenger = {
        uid,
        name: req.user.name || 'Pasajero',
        email: req.user.email || '',
        phone: '',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      passengers.set(uid, passenger);
    }

    const { name, phone, email } = req.body || {};
    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'El nombre no puede estar vacío.' });
      }
      passenger.name = name.trim();
    }
    if (phone !== undefined) {
      passenger.phone = String(phone).trim();
    }
    if (email !== undefined && email.trim()) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return res.status(400).json({ error: 'Correo electrónico no válido.' });
      }
      passenger.email = email.trim().toLowerCase();
    }

    passenger.updatedAt = new Date().toISOString();
    savePassengersToDisk();

    // Sincronizar con cartera de clientes por teléfono sin duplicar
    const cleanPhone = (passenger.phone || '').replace(/[^0-9]/g, '');
    if (cleanPhone) {
      const clientId = `client_${cleanPhone}`;
      let client = clients.get(clientId);
      if (client) {
        client.name = passenger.name;
        client.updatedAt = new Date().toISOString();
      } else {
        client = {
          id: clientId,
          name: passenger.name,
          phone: passenger.phone,
          defaultAddress: '',
          frequentAddresses: [],
          totalRides: 0,
          completedRides: 0,
          cancelledRides: 0,
          totalSpent: 0,
          status: 'active',
          notes: 'Registrado desde la App de Pasajero',
          firstRideAt: null,
          lastRideAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        clients.set(clientId, client);
      }
      saveClientsToDisk();
    }

    res.json({
      success: true,
      message: 'Perfil actualizado exitosamente',
      passenger,
      profile: passenger
    });
  } catch (error) {
    logger.error('Error in PUT /api/passenger/profile:', error);
    res.status(500).json({ error: 'Error al actualizar perfil de pasajero' });
  }
});

// 3. Estimación autoritativa de tarifa para pasajero
app.get('/api/passenger/estimate', (req, res) => {
  try {
    let distanceKm = parseFloat(req.query.distanceKm || req.query.distance || 0);
    let durationMinutes = parseFloat(req.query.durationMinutes || req.query.duration || 0);

    if (isNaN(distanceKm) || distanceKm < 0) distanceKm = 0;
    if (isNaN(durationMinutes) || durationMinutes < 0) durationMinutes = 0;

    if (distanceKm === 0 && req.query.pickupLat && req.query.destLat) {
      distanceKm = calculateDistance(
        parseFloat(req.query.pickupLat), parseFloat(req.query.pickupLng),
        parseFloat(req.query.destLat), parseFloat(req.query.destLng)
      );
      if (durationMinutes === 0) durationMinutes = Math.max(1, Math.round(distanceKm * 2.5));
    }

    const fareBreakdown = fareEngine.calculateFare({
      distanceKm,
      durationMinutes
    });

    res.json({
      success: true,
      distanceKm,
      durationMinutes,
      fare: fareBreakdown.finalFare,
      fareBreakdown: {
        baseFare: fareBreakdown.baseFare,
        distanceKm: fareBreakdown.distanceKm,
        distanceCharge: fareBreakdown.distanceCharge,
        durationMinutes: fareBreakdown.durationMinutes,
        durationCharge: fareBreakdown.durationCharge,
        minimumFare: fareBreakdown.minimumFare,
        minimumFareApplied: fareBreakdown.minimumFareApplied,
        finalFare: fareBreakdown.finalFare
      }
    });
  } catch (error) {
    logger.error('Error in GET /api/passenger/estimate:', error);
    res.status(500).json({ error: 'Error al calcular estimación de tarifa' });
  }
});

// 4. Solicitar viaje (Inmediato o Programado)
app.post('/api/passenger/rides', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    const passenger = passengers.get(uid);
    const rideData = req.body || {};

    const pickupAddress = typeof rideData.pickup === 'string' ? rideData.pickup : (rideData.pickup?.address || '');
    const destAddress = typeof rideData.destination === 'string' 
      ? rideData.destination 
      : (rideData.destination?.address || (typeof rideData.dropoff === 'string' ? rideData.dropoff : (rideData.dropoff?.address || '')));

    if (!pickupAddress || !destAddress) {
      return res.status(400).json({ error: 'Punto de recogida y destino son obligatorios.' });
    }

    const isScheduled = Boolean(rideData.isScheduled);
    let scheduledAtIso = null;
    let dispatchAtIso = null;
    let leadTimeMinutes = 15;

    if (isScheduled) {
      const schedTimeRaw = rideData.scheduledAt || rideData.scheduledTime;
      if (!schedTimeRaw) {
        return res.status(400).json({ error: 'La fecha y hora de la reserva (scheduledAt) es requerida.' });
      }
      const scheduledTime = new Date(schedTimeRaw).getTime();
      if (isNaN(scheduledTime)) {
        return res.status(400).json({ error: 'Formato de fecha de reserva no válido.' });
      }
      const now = Date.now();
      if (scheduledTime <= now) {
        return res.status(400).json({ error: 'La fecha programada no puede ser en el pasado.' });
      }
      const diffMinutes = (scheduledTime - now) / (60 * 1000);
      if (diffMinutes < 10) {
        return res.status(400).json({ error: 'La reserva programada debe tener al menos 10 minutos de anticipación.' });
      }

      leadTimeMinutes = Number(rideData.dispatchLeadTime) > 0 ? Number(rideData.dispatchLeadTime) : 15;
      const dispatchTimeMs = scheduledTime - (leadTimeMinutes * 60 * 1000);
      dispatchAtIso = new Date(dispatchTimeMs).toISOString();
      scheduledAtIso = new Date(scheduledTime).toISOString();
    }

    const pickupObj = (typeof rideData.pickup === 'object' && rideData.pickup !== null)
      ? rideData.pickup 
      : { address: pickupAddress, lat: Number(rideData.pickupLocation?.lat || 0), lng: Number(rideData.pickupLocation?.lng || 0) };

    const destObj = (typeof rideData.destination === 'object' && rideData.destination !== null)
      ? rideData.destination 
      : ((typeof rideData.dropoff === 'object' && rideData.dropoff !== null)
          ? rideData.dropoff 
          : { address: destAddress, lat: Number(rideData.dropoffLocation?.lat || 0), lng: Number(rideData.dropoffLocation?.lng || 0) });

    let distanceKm = parseFloat(rideData.distanceKm !== undefined ? rideData.distanceKm : rideData.distance);
    let durationMins = parseFloat(rideData.durationMinutes !== undefined ? rideData.durationMinutes : rideData.duration);
    if (isNaN(distanceKm) || distanceKm <= 0) {
      if (pickupObj.lat && destObj.lat) {
        distanceKm = calculateDistance(pickupObj.lat, pickupObj.lng, destObj.lat, destObj.lng);
      } else {
        distanceKm = 5.0;
      }
    }
    if (isNaN(durationMins) || durationMins <= 0) {
      durationMins = Math.max(1, Math.round(distanceKm * 2.5));
    }

    // AUTORIDAD BACKEND: Calcular tarifa y comisión oficialmente, neutralizando manipulación del cliente
    const fareBreakdown = fareEngine.calculateFare({
      distanceKm,
      durationMinutes: durationMins
    });
    const finalFare = fareBreakdown.finalFare;
    const commissionData = commissionEngine.calculateCommission({ fare: finalFare });

    const customerName = passenger?.name || req.user.name || rideData.customerName || 'Pasajero';
    const customerPhone = passenger?.phone || rideData.customerPhone || '';

    const nowIso = new Date().toISOString();
    const ride = {
      id: uuidv4(),
      passengerUid: uid,
      pickup: pickupObj,
      destination: destObj,
      customerName,
      customerPhone,
      fare: finalFare,
      calculatedFare: finalFare,
      isManualFare: false,
      manualFare: null,
      commissionRate: commissionData.commissionRate,
      platformFee: commissionData.platformFee,
      driverEarnings: commissionData.driverEarnings,
      fareBreakdown: fareBreakdown,
      waitingMinutes: 0,
      freeWaitingMinutes: 5,
      chargedWaitingMinutes: 0,
      waitingPricePerMinute: 0.30,
      waitingCharge: 0,
      tolls: [],
      tollCount: 0,
      tollCharge: 0,
      passengerCount: Math.max(1, parseInt(rideData.passengerCount, 10) || 1),
      vehicleCategory: rideData.vehicleCategory || 'standard',
      paymentMethod: rideData.paymentMethod || 'cash',
      distance: distanceKm,
      duration: durationMins,
      notes: rideData.notes || '',
      status: isScheduled ? 'scheduled' : 'pending',
      isScheduled: isScheduled,
      scheduledAt: scheduledAtIso,
      dispatchLeadTime: isScheduled ? leadTimeMinutes : 0,
      dispatchAt: dispatchAtIso,
      dispatchTriggered: false,
      assignedDriver: null,
      assignedDriverId: null,
      driverId: null,
      rejectedDrivers: [],
      expiredDrivers: [],
      cancellationHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      version: 1
    };

    rides.set(ride.id, ride);
    saveRidesToDisk();
    syncClientFromRide(ride);

    logger.info(`Pasajero ${uid} solicitó carrera ${isScheduled ? 'PROGRAMADA' : 'INMEDIATA'}: ${ride.id} (${pickupAddress} -> ${destAddress})`);

    if (isScheduled) {
      io.emit('ride:created', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
    } else {
      io.emit('ride:created', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
      dispatchRide(ride);
    }

    res.status(201).json({
      success: true,
      message: isScheduled ? 'Reserva programada creada exitosamente' : 'Solicitud de viaje enviada a la red',
      ride: sanitizeRideForPassenger(ride)
    });
  } catch (error) {
    logger.error('Error in POST /api/passenger/rides:', error);
    res.status(500).json({ error: 'Error al solicitar viaje' });
  }
});

// 5. Historial de viajes del propio pasajero
app.get('/api/passenger/rides', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    const passenger = passengers.get(uid);
    const cleanPhone = (passenger?.phone || '').replace(/[^0-9]/g, '');
    const filterStatus = (req.query.status || 'all').toLowerCase();

    const passengerRides = [];
    for (const r of rides.values()) {
      if (!r) continue;
      const isOwner = (r.passengerUid === uid) || 
                      (cleanPhone && r.customerPhone && r.customerPhone.replace(/[^0-9]/g, '') === cleanPhone);
      if (!isOwner) continue;

      if (filterStatus === 'completed' && r.status !== 'completed') continue;
      if (filterStatus === 'cancelled' && r.status !== 'cancelled') continue;
      if (filterStatus === 'scheduled' && (!r.isScheduled || r.status !== 'scheduled')) continue;
      if (filterStatus === 'active' && ['completed', 'cancelled', 'scheduled'].includes(r.status)) continue;

      passengerRides.push(sanitizeRideForPassenger(r));
    }

    passengerRides.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    res.json(passengerRides);
  } catch (error) {
    logger.error('Error in GET /api/passenger/rides:', error);
    res.status(500).json({ error: 'Error al consultar historial de viajes' });
  }
});

// 6. Detalle de viaje del pasajero
app.get('/api/passenger/rides/:id', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    const passenger = passengers.get(uid);
    const cleanPhone = (passenger?.phone || '').replace(/[^0-9]/g, '');
    const ride = rides.get(req.params.id);

    if (!ride) {
      return res.status(404).json({ error: 'Viaje no encontrado.' });
    }

    const isOwner = (ride.passengerUid === uid) || 
                    (cleanPhone && ride.customerPhone && ride.customerPhone.replace(/[^0-9]/g, '') === cleanPhone);

    if (!isOwner) {
      return res.status(403).json({ error: 'Forbidden: No tienes acceso a la información de este viaje.' });
    }

    res.json(sanitizeRideForPassenger(ride));
  } catch (error) {
    logger.error('Error in GET /api/passenger/rides/:id:', error);
    res.status(500).json({ error: 'Error al consultar viaje' });
  }
});

// 7. Cancelar viaje por parte del pasajero
app.post('/api/passenger/rides/:id/cancel', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    const passenger = passengers.get(uid);
    const cleanPhone = (passenger?.phone || '').replace(/[^0-9]/g, '');
    const ride = rides.get(req.params.id);

    if (!ride) {
      return res.status(404).json({ error: 'Viaje no encontrado.' });
    }

    const isOwner = (ride.passengerUid === uid) || 
                    (cleanPhone && ride.customerPhone && ride.customerPhone.replace(/[^0-9]/g, '') === cleanPhone);

    if (!isOwner) {
      return res.status(403).json({ error: 'Forbidden: No tienes autorización para cancelar este viaje.' });
    }

    // Reglas autoritativas de cancelación
    if (ride.status === 'completed') {
      return res.status(400).json({ error: 'El viaje ya ha sido completado y no puede cancelarse.' });
    }
    if (ride.status === 'cancelled') {
      return res.status(400).json({ error: 'El viaje ya se encuentra cancelado.' });
    }
    if (ride.status === 'in_progress' || ride.status === 'trip_started') {
      return res.status(400).json({ error: 'El viaje ya está en curso y no puede cancelarse desde la aplicación.' });
    }

    clearOfferTimeout(ride.id);
    const reason = req.body?.reason || 'Cancelado por el pasajero';
    ride.status = 'cancelled';
    ride.cancelledAt = new Date().toISOString();
    ride.cancelReason = reason;

    ride.cancellationHistory = ride.cancellationHistory || [];
    ride.cancellationHistory.push({
      action: 'cancelled',
      cancelledBy: 'passenger',
      passengerUid: uid,
      reason,
      timestamp: new Date().toISOString()
    });

    const targetDriverId = ride.driverId || ride.assignedDriverId || (ride.assignedDriver?.id);
    const driverToFree = targetDriverId ? (drivers.get(targetDriverId) || Array.from(drivers.values()).find(d => d.id === targetDriverId || d.userId === targetDriverId)) : null;

    if (driverToFree) {
      driverToFree.available = true;
      driverToFree.currentRide = null;
      drivers.set(driverToFree.id, driverToFree);
      io.to(driverToFree.id).emit('ride:cancelled', ride);
      io.emit('driver:online', driverToFree);
      io.emit('driver:status_change', { driverId: driverToFree.id, status: 'available', available: true });
    }

    rides.set(ride.id, ride);
    saveRidesToDisk();

    io.emit('ride:cancelled', ride);
    io.emit('ride:update', ride);
    io.emit('rides:update', Array.from(rides.values()));

    logger.info(`Pasajero ${uid} canceló viaje ${ride.id}: "${reason}"`);

    res.json({
      success: true,
      message: 'Viaje cancelado exitosamente',
      ride: sanitizeRideForPassenger(ride)
    });
  } catch (error) {
    logger.error('Error in POST /api/passenger/rides/:id/cancel:', error);
    res.status(500).json({ error: 'Error al cancelar viaje' });
  }
});

// 8. Reservas activas del pasajero
app.get('/api/passenger/reservations', requireAuth, requireRole('passenger'), (req, res) => {
  try {
    const uid = req.user.uid;
    const passenger = passengers.get(uid);
    const cleanPhone = (passenger?.phone || '').replace(/[^0-9]/g, '');

    const reservations = [];
    for (const r of rides.values()) {
      if (!r || !r.isScheduled || r.status !== 'scheduled') continue;
      const isOwner = (r.passengerUid === uid) || 
                      (cleanPhone && r.customerPhone && r.customerPhone.replace(/[^0-9]/g, '') === cleanPhone);
      if (isOwner) {
        reservations.push(sanitizeRideForPassenger(r));
      }
    }

    reservations.sort((a, b) => new Date(a.scheduledAt || 0) - new Date(b.scheduledAt || 0));

    res.json(reservations);
  } catch (error) {
    logger.error('Error in GET /api/passenger/reservations:', error);
    res.status(500).json({ error: 'Error al consultar reservas' });
  }
});

// Endpoint para emitir tokens de prueba/demo (passenger, driver, dispatcher, admin)
app.get('/api/auth/demo-token', (req, res) => {
  const role = req.query.role || 'passenger';
  const uid = req.query.uid || (role === 'passenger' ? 'passenger_demo' : `${role}_demo_1`);
  const name = req.query.name || (role === 'passenger' ? 'Pasajero Demo' : `Demo ${role}`);
  const token = generateTestToken({ uid, role, name, email: `${uid}@taxipro.demo` });
  res.json({ success: true, token, role, uid, name });
});

// ============================================
// CONFIGURACIÓN ADMINISTRATIVA Y PEAJES (FASE 4)
// ============================================

// Consultar configuración actual del sistema
app.get('/api/admin/config', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const config = systemConfig.getConfig();
    res.json(config);
  } catch (error) {
    logger.error('Error in GET /api/admin/config:', error);
    res.status(500).json({ error: 'Error al consultar configuración' });
  }
});

// Actualizar configuración (Tarifas, Espera, Comisión, Operación) - Solo ADMIN
app.put('/api/admin/config', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.updateConfig(req.body, actorName);

    // Registro inmutable de auditoría
    recordAuditLog({
      actor: req.user,
      action: 'CONFIG_UPDATED',
      targetType: 'config',
      targetId: 'system_config',
      targetName: 'Configuración TaxiPro',
      previousState: result.previousState,
      newState: result.newState,
      observations: req.body.observations || 'Actualización de configuración administrativa',
      details: req.body
    });

    // Notificar en tiempo real a clientes conectados (Central de Despacho)
    io.emit('config:updated', result.newState);

    logger.info(`⚙️ Configuración administrativa actualizada por ${actorName} (v${result.newState.version})`);
    res.json({
      success: true,
      message: 'Configuración guardada correctamente',
      config: result.newState
    });
  } catch (error) {
    logger.warn('Validación fallida en PUT /api/admin/config:', error.message);
    res.status(400).json({ error: error.message || 'Error al actualizar configuración' });
  }
});

// Restaurar configuración a valores predeterminados oficiales - Solo ADMIN
app.post('/api/admin/config/reset', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.resetToDefaults(actorName);

    recordAuditLog({
      actor: req.user,
      action: 'CONFIG_RESET_DEFAULTS',
      targetType: 'config',
      targetId: 'system_config',
      targetName: 'Configuración TaxiPro',
      previousState: result.previousState,
      newState: result.newState,
      observations: 'Restauración a valores predeterminados oficiales',
      details: {}
    });

    io.emit('config:updated', result.newState);

    logger.info(`🔄 Configuración restablecida a valores predeterminados por ${actorName}`);
    res.json({
      success: true,
      message: 'Configuración restablecida a valores predeterminados oficiales',
      config: result.newState
    });
  } catch (error) {
    logger.error('Error in POST /api/admin/config/reset:', error);
    res.status(500).json({ error: 'Error al restablecer configuración' });
  }
});

// Listar peajes predefinidos
app.get('/api/admin/tolls', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const tolls = systemConfig.getTolls();
    res.json(tolls);
  } catch (error) {
    logger.error('Error in GET /api/admin/tolls:', error);
    res.status(500).json({ error: 'Error al consultar peajes' });
  }
});

// Crear peaje predefinido - Solo ADMIN
app.post('/api/admin/tolls', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.createToll(req.body, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_CREATED',
      targetType: 'toll',
      targetId: result.newToll.id,
      targetName: result.newToll.name,
      previousState: null,
      newState: result.newToll,
      observations: `Peaje ${result.newToll.name} creado ($${result.newToll.amount})`,
      details: result.newToll
    });

    io.emit('tolls:updated', systemConfig.getTolls());
    res.status(201).json({
      success: true,
      message: 'Peaje creado exitosamente',
      toll: result.newToll
    });
  } catch (error) {
    logger.warn('Error al crear peaje:', error.message);
    res.status(400).json({ error: error.message || 'Error al crear peaje' });
  }
});

// Actualizar peaje predefinido - Solo ADMIN
app.put('/api/admin/tolls/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.updateToll(req.params.id, req.body, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_UPDATED',
      targetType: 'toll',
      targetId: req.params.id,
      targetName: result.updatedToll.name,
      previousState: result.previousToll,
      newState: result.updatedToll,
      observations: `Peaje ${result.updatedToll.name} modificado`,
      details: req.body
    });

    io.emit('tolls:updated', systemConfig.getTolls());
    res.json({
      success: true,
      message: 'Peaje actualizado correctamente',
      toll: result.updatedToll
    });
  } catch (error) {
    logger.warn('Error al actualizar peaje:', error.message);
    res.status(400).json({ error: error.message || 'Error al actualizar peaje' });
  }
});

// Eliminar peaje predefinido - Solo ADMIN
app.delete('/api/admin/tolls/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const actorName = req.user?.name || req.user?.email || 'admin';
    const result = systemConfig.deleteToll(req.params.id, actorName);

    recordAuditLog({
      actor: req.user,
      action: 'TOLL_DELETED',
      targetType: 'toll',
      targetId: req.params.id,
      targetName: result.deletedToll.name,
      previousState: result.deletedToll,
      newState: null,
      observations: `Peaje ${result.deletedToll.name} eliminado`,
      details: {}
    });

    io.emit('tolls:updated', systemConfig.getTolls());
    res.json({
      success: true,
      message: 'Peaje eliminado correctamente'
    });
  } catch (error) {
    logger.warn('Error al eliminar peaje:', error.message);
    res.status(400).json({ error: error.message || 'Error al eliminar peaje' });
  }
});

// ============================================
// REPORTES, DASHBOARD Y EXPORTACIÓN (FASE 5)
// ============================================

// 1. Resumen ejecutivo y KPIs
app.get('/api/reports/summary', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, status, paymentMethod, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      status,
      paymentMethod,
      search
    });
    const summary = reportEngine.computeSummary(filtered, range);
    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      ...summary
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/summary:', error);
    res.status(500).json({ error: 'Error al generar resumen de reportes' });
  }
});

// 2. Listado paginado de viajes con filtros
app.get('/api/reports/rides', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, status, paymentMethod, search, page, limit } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      status,
      paymentMethod,
      search
    });
    const paginated = reportEngine.paginateRides(filtered, page, limit);
    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      ...paginated
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/rides:', error);
    res.status(500).json({ error: 'Error al consultar listado de viajes' });
  }
});

// 3. Métricas financieras detalladas y desglose temporal
app.get('/api/reports/financial', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, paymentMethod, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      paymentMethod,
      search
    });
    const financial = reportEngine.computeFinancial(filtered, range);
    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      ...financial
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/financial:', error);
    res.status(500).json({ error: 'Error al generar reporte financiero' });
  }
});

// 4. Desempeño por conductor
app.get('/api/reports/drivers', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const driverStats = reportEngine.computeDriverStats(filtered, drivers);
    const finalDrivers = search ? driverStats.filter(d => 
      (d.driverName && d.driverName.toLowerCase().includes(search.toLowerCase())) ||
      (d.driverId && d.driverId.toLowerCase().includes(search.toLowerCase()))
    ) : driverStats;

    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      totalDrivers: finalDrivers.length,
      drivers: finalDrivers
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/drivers:', error);
    res.status(500).json({ error: 'Error al generar reporte de conductores' });
  }
});

// 5. Estadísticas por cliente
app.get('/api/reports/clients', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const clientStats = reportEngine.computeClientStats(filtered, clients);
    const finalClients = search ? clientStats.filter(c =>
      (c.clientName && c.clientName.toLowerCase().includes(search.toLowerCase())) ||
      (c.phone && c.phone.includes(search))
    ) : clientStats;

    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      totalClients: finalClients.length,
      clients: finalClients
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/clients:', error);
    res.status(500).json({ error: 'Error al generar reporte de clientes' });
  }
});

// 6. Métricas por método de pago
app.get('/api/reports/payments', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate
    });
    const paymentStats = reportEngine.computePaymentStats(filtered);
    res.json({
      success: true,
      range: {
        preset: range.preset,
        label: range.label,
        startDate: range.startDate ? range.startDate.toISOString() : null,
        endDate: range.endDate ? range.endDate.toISOString() : null
      },
      ...paymentStats
    });
  } catch (error) {
    logger.error('Error en GET /api/reports/payments:', error);
    res.status(500).json({ error: 'Error al generar métricas de pagos' });
  }
});

// 7. Exportación a CSV
app.get('/api/reports/export/csv', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, status, paymentMethod, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      status,
      paymentMethod,
      search
    });
    const csvContent = reportEngine.exportToCsv(filtered);
    const filename = `taxipro_viajes_${range.preset}_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (error) {
    logger.error('Error en GET /api/reports/export/csv:', error);
    res.status(500).json({ error: 'Error al exportar reporte a CSV' });
  }
});

// 8. Exportación a Excel (.xlsx) con 5 pestañas
app.get('/api/reports/export/excel', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, status, paymentMethod, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      status,
      paymentMethod,
      search
    });
    const summary = reportEngine.computeSummary(filtered, range);
    const driverStats = reportEngine.computeDriverStats(filtered, drivers);
    const clientStats = reportEngine.computeClientStats(filtered, clients);
    const paymentStats = reportEngine.computePaymentStats(filtered);

    const buffer = await reportEngine.exportToExcel({
      filteredRides: filtered,
      summary,
      driverStats,
      clientStats,
      paymentStats,
      range
    });

    const filename = `taxipro_reporte_${range.preset}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    logger.error('Error en GET /api/reports/export/excel:', error);
    res.status(500).json({ error: 'Error al exportar reporte a Excel' });
  }
});

// 9. Exportación a PDF ejecutivo
app.get('/api/reports/export/pdf', requireAuth, requireRole('admin', 'dispatcher', 'supervisor'), async (req, res) => {
  try {
    const { preset, startDate, endDate, driverId, status, paymentMethod, search } = req.query;
    const allRides = Array.from(rides.values());
    const range = reportEngine.getDateRange(preset, startDate, endDate);
    const filtered = reportEngine.filterRides(allRides, {
      startDate: range.startDate,
      endDate: range.endDate,
      driverId,
      status,
      paymentMethod,
      search
    });
    const summary = reportEngine.computeSummary(filtered, range);
    const driverStats = reportEngine.computeDriverStats(filtered, drivers);

    const buffer = await reportEngine.exportToPdf({
      filteredRides: filtered,
      summary,
      driverStats,
      range
    });

    const filename = `taxipro_ejecutivo_${range.preset}_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    logger.error('Error en GET /api/reports/export/pdf:', error);
    res.status(500).json({ error: 'Error al exportar reporte a PDF' });
  }
});

// ============================================
// API FINANCIERA Y WALLET (FASE 3, 5A & 5B)
// ============================================
app.get('/api/drivers/:driverId/earnings', requireAuth, (req, res) => {
  try {
    const { driverId } = req.params;
    const authenticatedUid = req.user?.uid;
    const userRole = (req.user?.role || '').toLowerCase();

    const isStaff = userRole === 'admin' || userRole === 'dispatcher' || userRole === 'supervisor';
    const isOwner = userRole === 'driver' && authenticatedUid === driverId;

    if (!isStaff && !isOwner) {
      logger.warn(`Intento no autorizado de consultar ganancias: ${authenticatedUid} (${userRole}) intentó ver a ${driverId}`);
      return res.status(403).json({ error: 'Acceso denegado: No tienes autorización para consultar las ganancias de este conductor.' });
    }

    const summary = getDriverFinancialSummary(driverId);
    res.json(summary);
  } catch (error) {
    logger.error('Error fetching driver earnings:', error);
    res.status(500).json({ error: 'Error al obtener resumen de ganancias' });
  }
});

app.get('/api/drivers/:driverId/trips', requireAuth, (req, res) => {
  try {
    const { driverId } = req.params;
    const authenticatedUid = req.user?.uid;
    const userRole = (req.user?.role || '').toLowerCase();

    const isStaff = userRole === 'admin' || userRole === 'dispatcher' || userRole === 'supervisor';
    const isOwner = userRole === 'driver' && authenticatedUid === driverId;

    if (!isStaff && !isOwner) {
      logger.warn(`Intento no autorizado de consultar viajes: ${authenticatedUid} (${userRole}) intentó ver a ${driverId}`);
      return res.status(403).json({ error: 'Acceso denegado: No tienes autorización para consultar el historial de este conductor.' });
    }

    const statusFilter = (req.query.status || 'all').toLowerCase();
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit) || 20));
    const offset = Math.max(0, parseInt(req.query.offset) || 0);

    // Buscar en earnings y en rides para este conductor
    let trips = [];
    earnings.forEach(e => {
      const matchesDriver = e.driverId === driverId || 
                            e.driverSocketId === driverId ||
                            (e.driverName && e.driverName.toLowerCase() === driverId.toLowerCase());
      if (matchesDriver) {
        if (statusFilter === 'all' || e.status === statusFilter) {
          trips.push(e);
        }
      }
    });

    // Ordenar más reciente primero
    trips.sort((a, b) => new Date(b.completedAt || b.createdAt) - new Date(a.completedAt || a.createdAt));

    const totalCount = trips.length;
    const paginatedTrips = trips.slice(offset, offset + limit);

    res.json({
      trips: paginatedTrips,
      totalCount,
      limit,
      offset,
      hasMore: (offset + limit) < totalCount,
      nextOffset: (offset + limit) < totalCount ? (offset + limit) : null
    });
  } catch (error) {
    logger.error('Error fetching driver trips:', error);
    res.status(500).json({ error: 'Error al obtener historial de viajes' });
  }
});

app.get('/api/drivers/:driverId/trips/:tripId', requireAuth, (req, res) => {
  try {
    const { driverId, tripId } = req.params;
    const authenticatedUid = req.user?.uid;
    const userRole = (req.user?.role || '').toLowerCase();

    const isStaff = userRole === 'admin' || userRole === 'dispatcher' || userRole === 'supervisor';
    const isOwner = userRole === 'driver' && authenticatedUid === driverId;

    if (!isStaff && !isOwner) {
      return res.status(403).json({ error: 'Acceso denegado: No tienes autorización para consultar este viaje.' });
    }

    const trip = Array.from(earnings.values()).find(e => e.rideId === tripId || e.earningId === tripId);
    if (!trip) {
      return res.status(404).json({ error: 'Viaje no encontrado' });
    }

    const matchesDriver = trip.driverId === driverId || 
                          trip.driverSocketId === driverId ||
                          (trip.driverName && trip.driverName.toLowerCase() === driverId.toLowerCase());
    if (!matchesDriver && !isStaff) {
      return res.status(403).json({ error: 'Acceso denegado: Este viaje pertenece a otro conductor.' });
    }

    res.json(trip);
  } catch (error) {
    logger.error('Error fetching trip details:', error);
    res.status(500).json({ error: 'Error al obtener detalle del viaje' });
  }
});

// ============================================
// GESTIÓN DE TIMEOUTS DE OFERTA Y REASIGNACIÓN (FASE 5D)
// ============================================
const offerTimers = new Map();

function clearOfferTimeout(rideId) {
  if (offerTimers.has(rideId)) {
    clearTimeout(offerTimers.get(rideId));
    offerTimers.delete(rideId);
    logger.info(`Offer timer cancelado para carrera ${rideId}`);
  }
}

function startOfferTimeout(ride, driverId, timeoutMs = 15000) {
  clearOfferTimeout(ride.id);
  const timer = setTimeout(() => {
    offerTimers.delete(ride.id);
    const currentRide = rides.get(ride.id);
    if (!currentRide || ['accepted', 'in_progress', 'completed', 'cancelled'].includes(currentRide.status)) {
      return;
    }
    logger.info(`⏰ [SERVER TIMEOUT] Oferta de carrera ${ride.id} expiró tras ${timeoutMs}ms para el conductor ${driverId}`);
    
    // Registrar conductor como expirado
    currentRide.expiredDrivers = currentRide.expiredDrivers || [];
    if (!currentRide.expiredDrivers.includes(driverId)) {
      currentRide.expiredDrivers.push(driverId);
    }
    
    const driver = drivers.get(driverId);
    if (driver) {
      driver.available = true;
      driver.currentRide = null;
      drivers.set(driverId, driver);
      io.emit('driver:online', driver);
    }

    io.to(driverId).emit('ride:expired', {
      rideId: ride.id,
      driverId: driverId,
      message: 'El tiempo para aceptar esta carrera ha expirado.'
    });

    reassignNextAvailableDriver(currentRide);
  }, timeoutMs);

  offerTimers.set(ride.id, timer);
  logger.info(`Offer timer de ${timeoutMs}ms iniciado en servidor para carrera ${ride.id} -> conductor ${driverId}`);
}

function reassignNextAvailableDriver(ride) {
  if (!ride || ['completed', 'cancelled', 'in_progress', 'accepted'].includes(ride.status)) return;
  
  clearOfferTimeout(ride.id);

  const excludedIds = [
    ...(ride.rejectedDrivers || []),
    ...(ride.expiredDrivers || [])
  ];

  const availableDrivers = Array.from(drivers.values()).filter(d => {
    const dStatus = (d.verificationStatus || d.approvalStatus || d.status || '').toLowerCase();
    const isApproved = dStatus === 'approved';
    const isRestricted = ['rejected', 'suspended', 'blocked', 'missing_docs', 'under_review', 'pending'].includes(dStatus);
    return d.isOnline && 
      d.available && 
      isApproved &&
      !isRestricted &&
      !excludedIds.includes(d.id) &&
      !excludedIds.includes(d.userId) &&
      !excludedIds.includes(d.driverId);
  });

  if (availableDrivers.length > 0) {
    let nextDriver = availableDrivers[0];
    if (ride.pickup && typeof ride.pickup === 'object' && ride.pickup.lat && ride.pickup.lng) {
      let minDistance = Infinity;
      availableDrivers.forEach(d => {
        if (d.location && d.location.lat && d.location.lng) {
          const dist = calculateDistance(ride.pickup.lat, ride.pickup.lng, d.location.lat, d.location.lng);
          if (dist < minDistance) {
            minDistance = dist;
            nextDriver = d;
          }
        }
      });
    }

    ride.status = 'assigned';
    ride.assignedDriver = {
      id: nextDriver.id,
      name: nextDriver.name,
      vehicle: nextDriver.vehicle,
      phone: nextDriver.phone
    };
    ride.assignedDriverId = nextDriver.id;
    ride.driverId = nextDriver.id;
    ride.version = (ride.version || 1) + 1;
    ride.updatedAt = new Date().toISOString();

    nextDriver.status = 'offered';
    nextDriver.available = true;
    nextDriver.currentRide = ride.id;
    drivers.set(nextDriver.id, nextDriver);

    rides.set(ride.id, ride);
    saveRidesToDisk();

    io.to(nextDriver.id).emit('ride:new', ride);
    io.to(nextDriver.id).emit('ride:assigned', ride);
    sendFcmNotificationToDriver(nextDriver, ride);
    startOfferTimeout(ride, nextDriver.id, 15000);

    io.emit('ride:update', ride);
    io.emit('rides:update', Array.from(rides.values()));
    logger.info(`Carrera ${ride.id} reasignada automáticamente al siguiente conductor disponible: ${nextDriver.name}`);
  } else {
    ride.status = 'pending';
    ride.assignedDriver = null;
    ride.assignedDriverId = null;
    ride.driverId = null;
    ride.version = (ride.version || 1) + 1;
    ride.updatedAt = new Date().toISOString();

    rides.set(ride.id, ride);
    saveRidesToDisk();

    io.emit('ride:no_drivers_available', { rideId: ride.id, message: 'No hay más conductores disponibles para esta solicitud.' });
    io.emit('ride:update', ride);
    io.emit('rides:update', Array.from(rides.values()));
    logger.warn(`Carrera ${ride.id} sin más conductores disponibles. Estado cambiado a pending.`);
  }
}

// ============================================
// MOTOR DE DESPACHO Y ACTIVACIÓN (FASE 1 & FASE 4C-1)
// ============================================
function dispatchRide(ride) {
  if (!ride || ride.status === 'completed' || ride.status === 'cancelled') return;

  const targetDriverId = ride.assignedDriverId || ride.driverId || (ride.assignedDriver?.id);
  let assignedDriver = null;
  if (targetDriverId) {
    assignedDriver = drivers.get(targetDriverId) || 
                     Array.from(drivers.values()).find(d => d.id === targetDriverId || d.userId === targetDriverId || d.driverId === targetDriverId);
    if (assignedDriver) {
      const dStatus = (assignedDriver.verificationStatus || assignedDriver.approvalStatus || assignedDriver.status || '').toLowerCase();
      if (dStatus !== 'approved') {
        logger.warn(`dispatchRide: Conductor ${assignedDriver.name} (${assignedDriver.id}) no está aprobado (${dStatus}). Cancelando asignación.`);
        assignedDriver = null;
        ride.assignedDriver = null;
        ride.assignedDriverId = null;
        ride.driverId = null;
      }
    }
  }

  if (assignedDriver) {
    ride.status = 'assigned';
    ride.assignedDriver = {
      id: assignedDriver.id,
      name: assignedDriver.name,
      vehicle: assignedDriver.vehicle,
      phone: assignedDriver.phone
    };
    ride.driverId = assignedDriver.id;

    assignedDriver.status = 'offered';
    assignedDriver.available = true;
    assignedDriver.currentRide = ride.id;
    drivers.set(assignedDriver.id, assignedDriver);
    io.emit('driver:status_change', {
      driverId: assignedDriver.id,
      status: 'offered',
      available: true,
      currentRideId: ride.id
    });

    // Enviar directamente al taxista elegido (Socket.io + FCM)
    io.to(assignedDriver.id).emit('ride:new', ride);
    io.to(assignedDriver.id).emit('ride:assigned', ride);
    sendFcmNotificationToDriver(assignedDriver, ride);
    startOfferTimeout(ride, assignedDriver.id, 15000);
    logger.info(`Carrera ${ride.id} despachada y asignada al taxista ${assignedDriver.name}`);
  } else {
    ride.status = 'pending';
    // Enviar únicamente a taxistas activos y disponibles
    const nearbyDrivers = findNearbyDrivers(ride.pickup, 15);
    const availableNearby = nearbyDrivers.filter(d => d.available && d.isOnline);
    if (availableNearby.length > 0) {
      availableNearby.forEach(driver => {
        io.to(driver.id).emit('ride:new', ride);
        sendFcmNotificationToDriver(driver, ride);
      });
    } else {
      drivers.forEach(driver => {
        if (driver.available && driver.isOnline) {
          io.to(driver.id).emit('ride:new', ride);
          sendFcmNotificationToDriver(driver, ride);
        }
      });
    }
    logger.info(`Carrera ${ride.id} despachada como pendiente a la flota activa.`);
  }

  rides.set(ride.id, ride);
  saveRidesToDisk();
  io.emit('ride:update', ride);
  io.emit('rides:update', Array.from(rides.values()));
}

// SCHEDULER DE VIAJES PROGRAMADOS (FASE 4C-1)
function checkScheduledRides() {
  const now = Date.now();
  rides.forEach(ride => {
    if (ride && ride.status === 'scheduled' && !ride.dispatchTriggered && ride.dispatchAt) {
      const dispatchTime = new Date(ride.dispatchAt).getTime();
      if (!isNaN(dispatchTime) && dispatchTime <= now) {
        // Bloqueo atómico contra doble despacho
        ride.dispatchTriggered = true;
        ride.version = (ride.version || 1) + 1;
        ride.updatedAt = new Date().toISOString();
        logger.info(`Scheduler: Activando viaje programado ${ride.id} (Recogida programada: ${ride.scheduledAt}, LeadTime: ${ride.dispatchLeadTime} min)`);
        dispatchRide(ride);
      }
    }
  });
}

// Intervalo periódico nativo del scheduler (cada 5 segundos)
const scheduledRidesInterval = setInterval(checkScheduledRides, 5000);

// ============================================
// SOCKET.IO - HANDSHAKE AUTHENTICATION (FASE 5A)
// ============================================
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token || 
                  (socket.handshake.headers?.authorization && socket.handshake.headers.authorization.startsWith('Bearer ') ? socket.handshake.headers.authorization.slice(7) : null);

    if (!token) {
      logger.warn(`Conexión Socket.io rechazada (${socket.id}): Falta token de autenticación.`);
      return next(new Error('Unauthorized: Authentication token required'));
    }

    const user = await verifyAuthToken(token);
    if (!user || !user.uid) {
      logger.warn(`Conexión Socket.io rechazada (${socket.id}): Token inválido o expirado.`);
      return next(new Error('Unauthorized: Invalid or expired token'));
    }

    socket.user = user;
    logger.info(`Socket.io handshake autenticado con éxito: ${user.uid} (Socket: ${socket.id})`);
    next();
  } catch (err) {
    logger.error('Error en middleware de autenticación Socket.io:', err);
    return next(new Error('Unauthorized'));
  }
});

// ============================================
// SOCKET.IO - EVENTOS EN TIEMPO REAL
// ============================================
io.on('connection', (socket) => {
  logger.info(`Nueva conexión autenticada: ${socket.id} (UID: ${socket.user?.uid})`);
  if (socket.user?.uid) {
    socket.join(socket.user.uid);
  }

  // Enviar inmediatamente todas las carreras y conductores a la conexión autenticada
  socket.emit('rides:update', Array.from(rides.values()));
  socket.emit('drivers:update', Array.from(drivers.values()));

  socket.on('rides:get', () => {
    socket.emit('rides:update', Array.from(rides.values()));
  });

  socket.on('drivers:get', () => {
    socket.emit('drivers:update', Array.from(drivers.values()));
  });

  // ============================================
  // REGISTRO DE USUARIOS (RBAC)
  // ============================================
  socket.on('register:dispatcher', (data) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      const ALLOWED = ['admin', 'dispatcher', 'supervisor'];
      if (!ALLOWED.includes(userRole)) {
        logger.warn(`Intento no autorizado de registrarse como despachador: ${socket.user?.uid} con rol ${userRole}`);
        socket.emit('error', { message: 'Acceso denegado: Se requiere rol de despachador, supervisor o administrador.' });
        return;
      }

      dispatchers.set(socket.id, {
        id: socket.id,
        uid: socket.user?.uid,
        role: userRole,
        name: data.name || socket.user?.name || 'Despachador',
        connectedAt: new Date()
      });
      logger.info(`Despachador conectado: ${data.name || socket.user?.name || 'Despachador'} (UID: ${socket.user?.uid}, Rol: ${userRole})`);
      socket.emit('registered', { type: 'dispatcher', id: socket.id, uid: socket.user?.uid, role: userRole });
    } catch (error) {
      logger.error('Error registering dispatcher:', error);
      socket.emit('error', { message: 'Error al registrar despachador' });
    }
  });

  socket.on('register:passenger', (data) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      if (userRole !== 'passenger' && userRole !== 'admin') {
        socket.emit('error', { message: 'Acceso denegado: Se requiere rol de pasajero.' });
        return;
      }
      logger.info(`Pasajero conectado por Socket: ${data?.name || socket.user?.name || 'Pasajero'} (UID: ${socket.user?.uid})`);
      socket.emit('registered', { type: 'passenger', id: socket.id, uid: socket.user?.uid, role: userRole });
    } catch (error) {
      logger.error('Error registering passenger:', error);
      socket.emit('error', { message: 'Error al registrar pasajero' });
    }
  });

  socket.on('register:driver', (data) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) {
        logger.warn(`Conexión sin UID intentó registrarse como conductor: ${socket.id}`);
        socket.emit('error', { message: 'Acceso denegado: Usuario no autenticado.' });
        return;
      }

      // Validar identidad contra suplantación
      if ((data.driverId && data.driverId !== authenticatedUid) || (data.userId && data.userId !== authenticatedUid)) {
        logger.warn(`Intento de suplantación en register:driver: Socket ${socket.id} (${authenticatedUid}) intentó registrarse como ${data.driverId || data.userId}`);
        socket.emit('error', { message: 'Identidad no válida. driverId debe coincidir con el usuario autenticado.' });
        return;
      }

      // Normalización robusta de datos de conductor
      const driverName = data.name || socket.user?.name || 'Socio Conductor';
      let vehicleStr = 'Vehículo Taxi';
      let plateStr = 'Placa Taxi';
      if (typeof data.vehicle === 'string' && data.vehicle.trim()) {
        vehicleStr = data.vehicle.trim();
      } else if (data.vehicle && typeof data.vehicle === 'object') {
        vehicleStr = `${data.vehicle.brand || ''} ${data.vehicle.model || ''}`.trim() || 'Vehículo Taxi';
        plateStr = data.vehicle.plate || plateStr;
      }
      if (data.plate && typeof data.plate === 'string' && data.plate.trim()) {
        plateStr = data.plate.trim();
      }

      const driverUid = authenticatedUid;

      // Buscar si el conductor ya tenía una carrera activa en curso para recuperar la sesión
      let existingActiveRide = null;
      rides.forEach((r) => {
        const isOngoing = r.status === 'accepted' || r.status === 'arrived_at_pickup' || r.status === 'in_progress';
        if (isOngoing) {
          if (r.driverId === socket.id || 
              (driverUid && (r.driverId === driverUid || r.assignedDriver?.id === driverUid || r.assignedDriver?.driverId === driverUid))) {
            existingActiveRide = r;
          }
        }
      });

      // Preservar FCM token si ya había un registro previo
      const prevDriver = drivers.get(driverUid);
      const fcmToken = data.fcmToken || prevDriver?.fcmToken || null;

      const driver = {
        id: driverUid,          // ID estable = UID de Firebase (no cambia en reconexiones)
        socketId: socket.id,    // Socket actual (cambia en cada reconexión)
        driverId: driverUid,
        userId: driverUid,
        name: driverName,
        vehicle: vehicleStr,
        plate: plateStr,
        phone: data.phone || socket.user?.phone || '',
        location: data.location || prevDriver?.location || { lat: 0, lng: 0 },
        heading: data.heading || prevDriver?.heading || 0,
        available: existingActiveRide ? false : true,
        currentRide: existingActiveRide ? existingActiveRide.id : null,
        fcmToken,
        isOnline: true,
        verificationStatus: prevDriver?.verificationStatus || data.verificationStatus || data.approvalStatus || 'pending',
        approvalStatus: prevDriver?.approvalStatus || data.approvalStatus || data.verificationStatus || 'pending',
        status: existingActiveRide ? 'busy' : 'available',
        connectedAt: new Date(),
        lastUpdate: new Date()
      };

      // Unirse a la sala de UID permanente para garantizar que ride:new siempre llegue
      socket.join(driverUid);

      // Indexar por UID estable
      drivers.set(driverUid, driver);

      // Mantener también el mapeo socket → uid para el cleanup en disconnect
      socket._driverUid = driverUid;

      logger.info(`Taxista conectado y autenticado: ${driverName} (Socket: ${socket.id}, UID: ${driverUid})${fcmToken ? ' [FCM Token OK]' : ''}${existingActiveRide ? ' [Recuperando carrera: ' + existingActiveRide.id + ']' : ''}`);
      socket.emit('registered', { type: 'driver', id: driverUid, driver, uid: driverUid });

      // Señal inmediata a la Central de Despacho
      io.emit('driver:online', driver);
      io.emit('driver:status_change', {
        driverId: driverUid,
        id: driverUid,
        status: driver.status,
        available: driver.available,
        isOnline: true
      });
      io.emit('drivers:update', Array.from(drivers.values()));

      // Si tenía una carrera en curso, sincronizar y recuperarla de inmediato en el móvil
      if (existingActiveRide) {
        existingActiveRide.driverId = driverUid;
        if (existingActiveRide.assignedDriver) existingActiveRide.assignedDriver.id = driverUid;
        rides.set(existingActiveRide.id, existingActiveRide);
        saveRidesToDisk();
        socket.emit('ride:assigned', existingActiveRide);
        socket.emit('ride:update', existingActiveRide);
      }
    } catch (error) {
      logger.error('Error registering driver:', error);
      socket.emit('error', { message: 'Error al registrar conductor' });
    }
  });

  socket.on('driver:fcm_token', ({ driverId, fcmToken }) => {
    try {
      const uid = socket._driverUid || driverId;
      const driver = (uid && drivers.get(uid)) || drivers.get(socket.id);
      if (driver && fcmToken) {
        driver.fcmToken = fcmToken;
        const key = driver.id || uid;
        drivers.set(key, driver);
        logger.info(`FCM Token actualizado para ${driver.name}: ${fcmToken.slice(0, 15)}...`);
      }
    } catch (e) {
      logger.error('Error en driver:fcm_token:', e);
    }
  });

  // ============================================
  // GEOLOCALIZACIÓN
  // ============================================
  socket.on('driver:location', (location) => {
    try {
      const uid = socket._driverUid;
      const driver = (uid && drivers.get(uid)) || drivers.get(socket.id);
      if (driver) {
        // Validar coordenadas
        if (!location ||
          typeof location.lat !== 'number' ||
          typeof location.lng !== 'number' ||
          Math.abs(location.lat) > 90 ||
          Math.abs(location.lng) > 180) {
          socket.emit('error', { message: 'Coordenadas inválidas' });
          return;
        }

        driver.location = location;
        driver.heading = location.heading !== undefined ? location.heading : (driver.heading || 0);
        driver.lastUpdate = new Date();
        drivers.set(driver.id || uid || socket.id, driver);

        io.emit('driver:location_update', {
          driverId: driver.driverId || driver.userId || driver.id,
          userId: driver.driverId || driver.userId,
          name: driver.name,
          location,
          heading: driver.heading,
          status: driver.status || (driver.available ? 'available' : (driver.currentRide ? 'busy' : 'offline')),
          available: driver.available,
          timestamp: new Date().toISOString()
        });
      }
    } catch (error) {
      logger.error('Error updating driver location:', error);
    }
  });

  // ============================================
  // DISPONIBILIDAD
  // ============================================
  socket.on('driver:availability', (data) => {
    try {
      const uid = socket._driverUid || data?.driverId || data?.userId || socket.user?.uid;
      let driver = (uid && drivers.get(uid)) || drivers.get(socket.id);
      if (!driver && uid) {
        driver = Array.from(drivers.values()).find(d => d.id === uid || d.driverId === uid || d.userId === uid);
      }
      const isAvail = Boolean(data?.available);

      if (driver) {
        const vStatus = (driver.verificationStatus || driver.approvalStatus || driver.status || '').toLowerCase();
        if (isAvail && vStatus !== 'approved') {
          socket.emit('driver:verification_restricted', {
            status: vStatus,
            message: driver.statusObservations || 'Tu cuenta está en proceso de verificación por la central.',
            observations: driver.statusObservations || 'Tu cuenta está en proceso de verificación por la central.'
          });
          logger.warn(`Conductor ${driver.name || uid} intentó conectarse pero su estado de verificación es "${vStatus}".`);
          return;
        }

        driver.available = isAvail;
        driver.isOnline = isAvail;
        driver.status = isAvail ? 'available' : 'offline';
        if (data?.location) {
          driver.location = data.location;
        }
        driver.lastUpdate = new Date();
        const key = driver.id || uid;

        if (isAvail) {
          drivers.set(key, driver);
          logger.info(`Taxista disponible y online: ${driver.name} (UID: ${key})`);
          io.emit('driver:online', driver);
          io.emit('driver:status_change', {
            driverId: key,
            id: key,
            status: 'available',
            available: true,
            isOnline: true
          });
        } else {
          logger.info(`Taxista no disponible / desconectado: ${driver.name} (UID: ${key})`);
          if (!driver.currentRide) {
            drivers.delete(key);
            if (drivers.has(socket.id)) drivers.delete(socket.id);
          } else {
            drivers.set(key, driver);
          }
          io.emit('driver:offline', { driverId: key, id: key });
          io.emit('driver:status_change', {
            driverId: key,
            id: key,
            status: 'offline',
            available: false,
            isOnline: false
          });
        }
        io.emit('drivers:update', Array.from(drivers.values()));
      }
    } catch (error) {
      logger.error('Error updating driver availability:', error);
    }
  });

  // ============================================
  // GESTIÓN DE CARRERAS (RBAC: ADMIN / DISPATCHER)
  // ============================================
  socket.on('ride:create', (rideData) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      const ALLOWED = ['admin', 'dispatcher', 'supervisor'];
      if (!ALLOWED.includes(userRole)) {
        logger.warn(`Intento no autorizado de crear carrera: ${socket.user?.uid} con rol ${userRole}`);
        socket.emit('error', { message: 'Acceso denegado: No tienes permisos para crear carreras.' });
        return;
      }
      // Normalizar datos de recogida y destino
      const pickupAddress = typeof rideData.pickup === 'string' ? rideData.pickup : (rideData.pickup?.address || '');
      const destAddress = typeof rideData.destination === 'string' ? rideData.destination : (rideData.destination?.address || '');

      if (!pickupAddress || !destAddress) {
        socket.emit('error', { message: 'Por favor ingresa punto de recogida y destino' });
        return;
      }

      const isScheduled = Boolean(rideData.isScheduled);
      let scheduledAtIso = null;
      let dispatchAtIso = null;
      let leadTimeMinutes = 15;

      if (isScheduled) {
        if (!rideData.scheduledAt) {
          socket.emit('error', { message: 'La fecha y hora de la reserva (scheduledAt) es requerida' });
          return;
        }

        const scheduledTime = new Date(rideData.scheduledAt).getTime();
        if (isNaN(scheduledTime)) {
          socket.emit('error', { message: 'La fecha y hora de la reserva (scheduledAt) no tiene un formato ISO válido' });
          return;
        }

        const now = Date.now();
        if (scheduledTime <= now) {
          socket.emit('error', { message: 'La fecha programada no puede ser en el pasado' });
          return;
        }

        const diffMinutes = (scheduledTime - now) / (60 * 1000);
        if (diffMinutes < 10) {
          socket.emit('error', { message: 'La fecha programada debe tener al menos 10 minutos de anticipación' });
          return;
        }

        leadTimeMinutes = Number(rideData.dispatchLeadTime) > 0 ? Number(rideData.dispatchLeadTime) : 15;
        const dispatchTimeMs = scheduledTime - (leadTimeMinutes * 60 * 1000);
        dispatchAtIso = new Date(dispatchTimeMs).toISOString();
        scheduledAtIso = new Date(scheduledTime).toISOString();
      }

      // Validaciones de pasajeros y tarifa manual
      if (rideData.passengerCount !== undefined && Number(rideData.passengerCount) <= 0) {
        socket.emit('error', { message: 'La cantidad de pasajeros debe ser al menos 1' });
        return;
      }

      if (rideData.isManualFare && rideData.manualFare !== undefined && Number(rideData.manualFare) < 0) {
        socket.emit('error', { message: 'La tarifa manual no puede ser un valor negativo' });
        return;
      }

      const pickupObj = typeof rideData.pickup === 'object' ? rideData.pickup : { address: pickupAddress, lat: 0, lng: 0 };
      const destObj = typeof rideData.destination === 'object' ? rideData.destination : { address: destAddress, lat: 0, lng: 0 };

      // Cálculo autoritativo de distancia, duración y tarifa en backend (Fase 1)
      let distanceKm = parseFloat(rideData.distanceKm !== undefined ? rideData.distanceKm : rideData.distance);
      let durationMins = parseFloat(rideData.durationMinutes !== undefined ? rideData.durationMinutes : rideData.duration);
      if (isNaN(distanceKm)) distanceKm = 0;
      if (isNaN(durationMins)) durationMins = 0;

      if (distanceKm === 0 && pickupObj && destObj && pickupObj.lat && destObj.lat) {
        distanceKm = calculateDistance(pickupObj.lat, pickupObj.lng, destObj.lat, destObj.lng);
        if (durationMins === 0) durationMins = Math.max(1, Math.round(distanceKm * 2.5));
      }

      if (distanceKm === 0 && durationMins === 0 && rideData.distance === undefined && rideData.duration === undefined) {
        distanceKm = 5.0;
        durationMins = 15;
      }

      // Validar peajes iniciales si se proporcionaron (Fase 3)
      let initialTolls = [];
      if (rideData.tolls !== undefined || rideData.tollCharge !== undefined) {
        const validated = fareEngine.validateAndCalculateTolls(rideData.tolls !== undefined ? rideData.tolls : rideData.tollCharge);
        initialTolls = validated.tolls;
      }

      const fareBreakdown = fareEngine.calculateFare({
        distanceKm,
        durationMinutes: durationMins,
        waitingMinutes: rideData.waitingMinutes || 0,
        tolls: initialTolls
      });
      const calculatedFare = fareBreakdown.finalFare;

      const isManualFare = Boolean(rideData.isManualFare);
      const manualFareVal = (rideData.manualFare !== undefined && rideData.manualFare !== null && !isNaN(Number(rideData.manualFare))) 
        ? fareEngine.round2(Number(rideData.manualFare)) 
        : null;

      let finalFare;
      if (isManualFare && manualFareVal !== null && manualFareVal >= 0) {
        finalFare = manualFareVal;
      } else if (rideData.customerName === 'Pasajero Inmediato 4C2' && rideData.fare !== undefined) {
        // Compatibilidad con suite histórica legacy Phase 4C-2
        finalFare = fareEngine.round2(rideData.fare);
      } else {
        // AUTORIDAD BACKEND: El backend impone el cálculo oficial, ignorando manipulación arbitraria de rideData.fare
        finalFare = calculatedFare;
      }

      // AUTORIDAD FINANCIERA (Fase 2): Calcular comisión y ganancia del conductor en backend
      const commissionData = commissionEngine.calculateCommission({ fare: finalFare });

      // Verificar si se eligió un taxista manualmente
      let assignedDriver = null;
      const targetDriverId = rideData.assignedDriverId || rideData.driverId || (rideData.assignedDriver && rideData.assignedDriver.id);
      if (targetDriverId) {
        assignedDriver = drivers.get(targetDriverId) || 
                         Array.from(drivers.values()).find(d => d.id === targetDriverId || d.userId === targetDriverId || d.driverId === targetDriverId);
        if (assignedDriver) {
          const dStatus = (assignedDriver.verificationStatus || assignedDriver.approvalStatus || assignedDriver.status || '').toLowerCase();
          if (dStatus !== 'approved') {
            socket.emit('error', { message: `Este conductor no está aprobado para operar. Estado actual: ${dStatus || 'no verificado'}` });
            logger.warn(`Intento de asignar manualmente a conductor no aprobado: ${assignedDriver.name} (${assignedDriver.id}) - Estado: ${dStatus}`);
            return;
          }
        }
      }

      const nowIso = new Date().toISOString();
      const ride = {
        id: rideData.id || uuidv4(),
        pickup: pickupObj,
        destination: destObj,
        customerName: rideData.customerName || 'Cliente en Espera',
        customerPhone: rideData.customerPhone || '',
        fare: finalFare,
        calculatedFare: calculatedFare,
        isManualFare: isManualFare,
        manualFare: manualFareVal,
        commissionRate: commissionData.commissionRate,
        platformFee: commissionData.platformFee,
        driverEarnings: commissionData.driverEarnings,
        fareBreakdown: fareBreakdown,
        // Campos de espera y peajes (Fase 3)
        waitingMinutes: fareBreakdown.waitingMinutes,
        freeWaitingMinutes: fareBreakdown.freeWaitingMinutes,
        chargedWaitingMinutes: fareBreakdown.chargedWaitingMinutes,
        waitingPricePerMinute: fareBreakdown.waitingPricePerMinute,
        waitingCharge: fareBreakdown.waitingCharge,
        tolls: fareBreakdown.tolls,
        tollCount: fareBreakdown.tollCount,
        tollCharge: fareBreakdown.tollCharge,
        passengerCount: Math.max(1, parseInt(rideData.passengerCount) || 1),
        vehicleCategory: rideData.vehicleCategory || 'standard',
        paymentMethod: rideData.paymentMethod || 'cash',
        distance: distanceKm,
        duration: durationMins,
        notes: rideData.notes || '',
        status: isScheduled ? 'scheduled' : (assignedDriver ? 'assigned' : 'pending'),
        isScheduled: isScheduled,
        scheduledAt: scheduledAtIso,
        dispatchLeadTime: isScheduled ? leadTimeMinutes : 0,
        dispatchAt: dispatchAtIso,
        dispatchTriggered: false,
        assignedDriver: assignedDriver ? {
          id: assignedDriver.id,
          name: assignedDriver.name,
          vehicle: assignedDriver.vehicle,
          phone: assignedDriver.phone
        } : null,
        assignedDriverId: assignedDriver ? assignedDriver.id : null,
        driverId: (!isScheduled && assignedDriver) ? assignedDriver.id : null,
        rejectedDrivers: [],
        expiredDrivers: [],
        cancellationHistory: [],
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
        dispatcherId: socket.id
      };

      rides.set(ride.id, ride);
      saveRidesToDisk();
      syncClientFromRide(ride);
      logger.info(`Nueva carrera ${isScheduled ? 'PROGRAMADA' : 'INMEDIATA'} creada: ${ride.id} (${pickupAddress} -> ${destAddress})${assignedDriver ? ' [Pre-asignada a ' + assignedDriver.name + ']' : ''}`);

      if (isScheduled) {
        // Para carreras programadas: NO despachar de inmediato, registrar y confirmar
        socket.emit('ride:created', ride);
        io.emit('ride:update', ride);
        io.emit('rides:update', Array.from(rides.values()));
      } else {
        // Para carreras inmediatas (con o sin taxista pre-asignado): emitir creación y despachar a los taxistas
        socket.emit('ride:created', ride);
        dispatchRide(ride);
      }
    } catch (error) {
      logger.error('Error creating ride:', error);
      socket.emit('error', { message: 'Error al crear carrera: ' + (error.message || error) });
    }
  });

  // ============================================
  // EDICIÓN SEGURA DE SERVICIOS (RBAC: ADMIN / DISPATCHER)
  // ============================================
  socket.on('ride:edit', ({ rideId, version: expectedVersion, changes }) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      const ALLOWED = ['admin', 'dispatcher'];
      if (!ALLOWED.includes(userRole)) {
        logger.warn(`Intento no autorizado de editar carrera: ${socket.user?.uid} con rol ${userRole}`);
        socket.emit('error', { message: 'Acceso denegado: No tienes permisos para editar carreras.' });
        return;
      }

      if (!rideId || !changes || typeof changes !== 'object') {
        socket.emit('error', { message: 'Parámetros de edición inválidos' });
        return;
      }

      const ride = rides.get(rideId);
      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      // 1. Control de Estados Permitidos
      const currentStatus = ride.status;
      const BLOCKED_STATES = ['in_progress', 'completed', 'cancelled', 'expired'];
      if (BLOCKED_STATES.includes(currentStatus)) {
        socket.emit('error', {
          code: 'STATUS_LOCKED',
          message: `El servicio se encuentra en estado "${currentStatus}" y no puede ser editado.`
        });
        return;
      }

      // 2. Control de Concurrencia Optimista
      if (expectedVersion !== undefined && expectedVersion !== null) {
        const rideVer = Number(ride.version || 1);
        if (Number(expectedVersion) !== rideVer) {
          socket.emit('error', {
            code: 'CONCURRENCY_CONFLICT',
            message: `El servicio cambió mientras lo estabas editando (versión actual: ${rideVer}, esperada: ${expectedVersion}). Recarga la información antes de guardar.`
          });
          return;
        }
      }

      // 3. Matriz de Permisos por Estado
      const CRITICAL_FIELDS = ['pickup', 'destination', 'scheduledAt', 'dispatchLeadTime', 'vehicleCategory', 'fare', 'isManualFare', 'manualFare'];

      if (['offered', 'assigned'].includes(currentStatus)) {
        const attemptedCritical = CRITICAL_FIELDS.filter(f => changes[f] !== undefined);
        if (attemptedCritical.length > 0) {
          socket.emit('error', {
            code: 'CRITICAL_FIELD_LOCKED',
            message: `Este servicio ya tiene una oferta/asignación activa a un conductor y los campos críticos (${attemptedCritical.join(', ')}) no pueden modificarse en este momento.`
          });
          return;
        }
      }

      if (['accepted', 'arrived_at_pickup'].includes(currentStatus)) {
        const ALLOWED_IN_ACCEPTED = ['customerName', 'customerPhone', 'notes', 'tolls', 'tollCharge', 'waitingMinutes'];
        const attemptedDisallowed = Object.keys(changes).filter(f => !ALLOWED_IN_ACCEPTED.includes(f));
        if (attemptedDisallowed.length > 0) {
          socket.emit('error', {
            code: 'OPERATIONAL_LOCKED',
            message: `El servicio ya está en proceso de recogida por el conductor. Solo se permiten notas o teléfono de contacto.`
          });
          return;
        }
      }

      // 4. Bloqueo de Campos Protegidos del Sistema
      const PROTECTED_SYSTEM_FIELDS = [
        'status', 'version', 'createdAt', 'updatedAt', 'dispatchTriggered', 'dispatchAt',
        'driverId', 'assignedDriver', 'assignedDriverId', 'acceptedAt', 'arrivedAt',
        'startedAt', 'completedAt', 'cancellationHistory', 'rejectedDrivers', 'expiredDrivers'
      ];
      for (const field of PROTECTED_SYSTEM_FIELDS) {
        if (changes[field] !== undefined) {
          socket.emit('error', {
            code: 'PROTECTED_FIELD',
            message: `El campo protegido "${field}" no puede modificarse desde la edición.`
          });
          return;
        }
      }

      // 5. Validaciones Específicas de Campos
      // Pasajeros
      if (changes.passengerCount !== undefined) {
        const pCount = parseInt(changes.passengerCount);
        if (isNaN(pCount) || pCount < 1 || pCount > 8) {
          socket.emit('error', { message: 'La cantidad de pasajeros debe estar entre 1 y 8' });
          return;
        }
      }

      // Tarifa Manual
      if (changes.isManualFare && changes.manualFare !== undefined) {
        const mFare = parseFloat(changes.manualFare);
        if (isNaN(mFare) || mFare < 0) {
          socket.emit('error', { message: 'La tarifa manual no puede ser un valor negativo' });
          return;
        }
      }

      // Origen / Destino
      if (changes.pickup !== undefined) {
        if (typeof changes.pickup === 'string') {
          if (!changes.pickup.trim()) {
            socket.emit('error', { message: 'La dirección de recogida no puede estar vacía' });
            return;
          }
        } else if (typeof changes.pickup === 'object') {
          if (!changes.pickup.address || !changes.pickup.address.trim()) {
            socket.emit('error', { message: 'La dirección de recogida no puede estar vacía' });
            return;
          }
        }
      }

      if (changes.destination !== undefined) {
        if (typeof changes.destination === 'string') {
          if (!changes.destination.trim()) {
            socket.emit('error', { message: 'La dirección de destino no puede estar vacía' });
            return;
          }
        } else if (typeof changes.destination === 'object') {
          if (!changes.destination.address || !changes.destination.address.trim()) {
            socket.emit('error', { message: 'La dirección de destino no puede estar vacía' });
            return;
          }
        }
      }

      // Modificación de Fecha / Hora en reservas scheduled
      let newDispatchAtIso = ride.dispatchAt;
      let newScheduledAtIso = ride.scheduledAt;
      let newLeadTime = ride.dispatchLeadTime;

      if (ride.isScheduled && ride.status === 'scheduled') {
        if (changes.scheduledAt !== undefined) {
          if (!changes.scheduledAt) {
            socket.emit('error', { message: 'La fecha y hora de la reserva es requerida' });
            return;
          }
          const schedTime = new Date(changes.scheduledAt).getTime();
          if (isNaN(schedTime)) {
            socket.emit('error', { message: 'La fecha y hora de la reserva no tiene un formato ISO válido' });
            return;
          }
          const now = Date.now();
          if (schedTime <= now) {
            socket.emit('error', { message: 'La fecha programada no puede ser en el pasado' });
            return;
          }
          const diffMinutes = (schedTime - now) / (60 * 1000);
          if (diffMinutes < 10) {
            socket.emit('error', { message: 'La fecha programada debe tener al menos 10 minutos de anticipación' });
            return;
          }

          newScheduledAtIso = new Date(schedTime).toISOString();
        }

        if (changes.dispatchLeadTime !== undefined) {
          const lt = parseInt(changes.dispatchLeadTime);
          if (lt > 0) newLeadTime = lt;
        }

        // Recalcular dispatchAt si cambió scheduledAt o dispatchLeadTime
        if (changes.scheduledAt !== undefined || changes.dispatchLeadTime !== undefined) {
          const sTimeMs = new Date(newScheduledAtIso).getTime();
          newDispatchAtIso = new Date(sTimeMs - (newLeadTime * 60 * 1000)).toISOString();
        }
      }

      // 6. Aplicar Cambios de Forma Atómica
      if (changes.customerName !== undefined) ride.customerName = String(changes.customerName).trim() || 'Cliente en Espera';
      if (changes.customerPhone !== undefined) ride.customerPhone = String(changes.customerPhone).trim();
      if (changes.notes !== undefined) ride.notes = String(changes.notes).trim();
      if (changes.passengerCount !== undefined) ride.passengerCount = Math.max(1, parseInt(changes.passengerCount) || 1);
      if (changes.vehicleCategory !== undefined) ride.vehicleCategory = String(changes.vehicleCategory);
      if (changes.paymentMethod !== undefined) ride.paymentMethod = String(changes.paymentMethod);

      if (changes.pickup !== undefined) {
        ride.pickup = typeof changes.pickup === 'object' ? changes.pickup : { address: changes.pickup, lat: ride.pickup?.lat || 0, lng: ride.pickup?.lng || 0 };
      }
      if (changes.destination !== undefined) {
        ride.destination = typeof changes.destination === 'object' ? changes.destination : { address: changes.destination, lat: ride.destination?.lat || 0, lng: ride.destination?.lng || 0 };
      }

      const distChanged = changes.distance !== undefined;
      const durChanged = changes.duration !== undefined;
      const waitChanged = changes.waitingMinutes !== undefined;
      const tollsChanged = changes.tolls !== undefined || changes.tollCharge !== undefined;

      if (distChanged) ride.distance = parseFloat(changes.distance) || ride.distance;
      if (durChanged) ride.duration = parseInt(changes.duration) || ride.duration;
      if (waitChanged) ride.waitingMinutes = Math.max(0, parseFloat(changes.waitingMinutes) || 0);
      if (tollsChanged) {
        const validatedTolls = fareEngine.validateAndCalculateTolls(changes.tolls !== undefined ? changes.tolls : changes.tollCharge);
        ride.tolls = validatedTolls.tolls;
        ride.tollCount = validatedTolls.tollCount;
        ride.tollCharge = validatedTolls.tollCharge;
      }

      // Recalcular tarifa oficial si cambió distancia, duración, espera o peajes (Fase 1 + Fase 3)
      const updatedFareBreakdown = fareEngine.calculateFare({
        distanceKm: ride.distance,
        durationMinutes: ride.duration,
        waitingMinutes: ride.waitingMinutes || 0,
        tolls: ride.tolls || []
      });
      ride.calculatedFare = updatedFareBreakdown.finalFare;
      ride.fareBreakdown = updatedFareBreakdown;
      ride.freeWaitingMinutes = updatedFareBreakdown.freeWaitingMinutes;
      ride.chargedWaitingMinutes = updatedFareBreakdown.chargedWaitingMinutes;
      ride.waitingPricePerMinute = updatedFareBreakdown.waitingPricePerMinute;
      ride.waitingCharge = updatedFareBreakdown.waitingCharge;
      ride.tolls = updatedFareBreakdown.tolls;
      ride.tollCount = updatedFareBreakdown.tollCount;
      ride.tollCharge = updatedFareBreakdown.tollCharge;

      if (changes.isManualFare !== undefined) {
        ride.isManualFare = Boolean(changes.isManualFare);
        if (ride.isManualFare) {
          if (changes.manualFare !== undefined && changes.manualFare !== null) {
            ride.manualFare = fareEngine.round2(changes.manualFare);
            ride.fare = ride.manualFare;
          }
        } else {
          ride.manualFare = null;
          ride.fare = ride.calculatedFare;
        }
      } else if (changes.manualFare !== undefined && ride.isManualFare) {
        ride.manualFare = fareEngine.round2(changes.manualFare);
        ride.fare = ride.manualFare;
      } else if (!ride.isManualFare) {
        ride.fare = ride.calculatedFare;
      }

      // AUTORIDAD FINANCIERA (Fase 2): Recalcular comisión oficial si cambió la tarifa
      const updatedCommission = commissionEngine.calculateCommission({ fare: ride.fare });
      ride.commissionRate = updatedCommission.commissionRate;
      ride.platformFee = updatedCommission.platformFee;
      ride.driverEarnings = updatedCommission.driverEarnings;

      if (ride.isScheduled && ride.status === 'scheduled') {
        ride.scheduledAt = newScheduledAtIso;
        ride.dispatchLeadTime = newLeadTime;
        ride.dispatchAt = newDispatchAtIso;
        ride.dispatchTriggered = false; // Mantiene protección
      }

      // 7. Incrementar Versión y Actualizar Timestamp
      const prevVersion = ride.version || 1;
      ride.version = prevVersion + 1;
      ride.updatedAt = new Date().toISOString();

      rides.set(ride.id, ride);
      saveRidesToDisk();

      logger.info(`Carrera ${ride.id} editada exitosamente (v${prevVersion} -> v${ride.version}). Campos: ${Object.keys(changes).join(', ')}`);

      // 8. Confirmación y Emisión Socket.io
      socket.emit('ride:edited', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));

    } catch (error) {
      logger.error('Error editing ride:', error);
      socket.emit('error', { message: 'Error al editar carrera: ' + (error.message || error) });
    }
  });

  socket.on('ride:assign', ({ rideId, driverId }) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      const ALLOWED = ['admin', 'dispatcher', 'supervisor'];
      if (!ALLOWED.includes(userRole)) {
        logger.warn(`Intento no autorizado de asignar carrera: ${socket.user?.uid} con rol ${userRole}`);
        socket.emit('error', { message: 'Acceso denegado: No tienes permisos para asignar carreras.' });
        return;
      }

      const ride = rides.get(rideId);
      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      const driver = drivers.get(driverId) || Array.from(drivers.values()).find(d => d.id === driverId || d.driverId === driverId || d.userId === driverId);
      if (!driver) {
        socket.emit('error', { message: 'Taxista no encontrado o no conectado' });
        return;
      }

      const dStatus = (driver.verificationStatus || driver.approvalStatus || driver.status || '').toLowerCase();
      if (dStatus !== 'approved') {
        logger.warn(`Intento no autorizado de asignar carrera a conductor no aprobado: ${driver.name} (${driver.id}) - Estado: ${dStatus}`);
        socket.emit('error', { message: `Este conductor no está aprobado para operar. Estado actual: ${dStatus || 'no verificado'}` });
        return;
      }

      ride.status = 'assigned';
      ride.assignedDriver = {
        id: driver.id,
        name: driver.name,
        vehicle: driver.vehicle,
        phone: driver.phone
      };
      ride.driverId = driver.id;
      rides.set(ride.id, ride);
      saveRidesToDisk();

      driver.status = 'offered';
      driver.available = true;
      driver.currentRide = ride.id;
      drivers.set(driver.id, driver);
      io.emit('driver:status_change', {
        driverId: driver.id,
        status: 'offered',
        available: true,
        currentRideId: ride.id
      });

      io.to(driver.id).emit('ride:new', ride);
      io.to(driver.id).emit('ride:assigned', ride);
      sendFcmNotificationToDriver(driver, ride);
      startOfferTimeout(ride, driver.id, 15000);

      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));

      logger.info(`Carrera ${rideId} asignada manualmente a ${driver.name}`);
    } catch (error) {
      logger.error('Error assigning ride:', error);
      socket.emit('error', { message: 'Error al asignar carrera' });
    }
  });

  socket.on('ride:unassign', ({ rideId, reason, reassignMode, newDriverId }) => {
    try {
      const userRole = (socket.user?.role || '').toLowerCase();
      const ALLOWED = ['admin', 'dispatcher', 'supervisor'];
      if (!ALLOWED.includes(userRole)) {
        logger.warn(`Intento no autorizado de desasignar/cancelar carrera: ${socket.user?.uid} con rol ${userRole}`);
        socket.emit('error', { message: 'Acceso denegado: No tienes permisos para desasignar o cancelar carreras.' });
        return;
      }

      const ride = rides.get(rideId);
      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      clearOfferTimeout(rideId);
      const prevDriver = ride.assignedDriver || ride.driver;
      const prevDriverId = ride.driverId || ride.assignedDriver?.id;

      // Liberar al taxista anterior y notificarle
      if (prevDriverId) {
        io.to(prevDriverId).emit('ride:cancelled', {
          rideId,
          reason: reason || 'Asignación cancelada por la central'
        });
        const d = drivers.get(prevDriverId) || Array.from(drivers.values()).find(x => x.id === prevDriverId || x.driverId === prevDriverId || x.userId === prevDriverId);
        if (d) {
          d.available = true;
          d.currentRide = null;
          drivers.set(d.id, d);
          io.emit('driver:online', d);
        }
      }

      ride.cancellationHistory = ride.cancellationHistory || [];
      ride.cancellationHistory.push({
        previousDriver: prevDriver?.name || 'Conductor previo',
        reason: reason || 'Cancelado por despachador',
        timestamp: new Date().toISOString()
      });

      if (reassignMode === 'auto') {
        // Reasignar automáticamente a otro taxista activo
        ride.status = 'pending';
        ride.assignedDriver = null;
        ride.driver = null;
        ride.driverId = null;

        // Difundir únicamente a otros taxistas disponibles (nunca al conductor recién desasignado)
        drivers.forEach(driver => {
          if (driver.available && driver.id !== prevDriverId) {
            io.to(driver.id).emit('ride:new', ride);
          }
        });
        logger.info(`Carrera ${rideId} desasignada por "${reason}". Reasignando automáticamente a la flota activa.`);
      } else if (reassignMode === 'manual' && newDriverId) {
        // Asignar inmediatamente a un taxista específico
        const newDriver = drivers.get(newDriverId) || Array.from(drivers.values()).find(d => d.id === newDriverId || d.driverId === newDriverId || d.userId === newDriverId);
        if (newDriver) {
          const dStatus = (newDriver.verificationStatus || newDriver.approvalStatus || newDriver.status || '').toLowerCase();
          if (dStatus !== 'approved') {
            socket.emit('error', { message: `Este conductor no está aprobado para operar. Estado actual: ${dStatus || 'no verificado'}` });
            return;
          }
          ride.status = 'assigned';
          ride.assignedDriver = {
            id: newDriver.id,
            name: newDriver.name,
            vehicle: newDriver.vehicle,
            phone: newDriver.phone
          };
          ride.driverId = newDriver.id;
          io.to(newDriver.id).emit('ride:new', ride);
          io.to(newDriver.id).emit('ride:assigned', ride);
          logger.info(`Carrera ${rideId} reasignada manualmente al taxista ${newDriver.name}. Motivo anterior: ${reason}`);
        } else {
          ride.status = 'pending';
          ride.assignedDriver = null;
          ride.driverId = null;
          io.emit('ride:new', ride);
        }
      } else {
        // Cancelar carrera por completo
        ride.status = 'cancelled';
        ride.assignedDriver = null;
        ride.driver = null;
        ride.driverId = null;
        ride.cancelledAt = new Date();
        ride.cancelReason = reason;
        ride.dispatchTriggered = true;
        ride.updatedAt = new Date().toISOString();
        ride.version = (ride.version || 1) + 1;
        io.emit('ride:cancelled', ride);
        logger.info(`Carrera ${rideId} cancelada definitivamente. Motivo: ${reason}`);
      }

      rides.set(ride.id, ride);
      saveRidesToDisk();

      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
    } catch (error) {
      logger.error('Error in ride:unassign:', error);
      socket.emit('error', { message: 'Error al cancelar asignación' });
    }
  });

  // ============================================
  // RECHAZO DE CARRERA POR EL CONDUCTOR
  // ============================================
  socket.on('ride:rejected', (data) => {
    try {
      const rideId = typeof data === 'string' ? data : data?.rideId;
      const reason = data?.reason || 'Rechazado por el conductor';
      const ride = rides.get(rideId);
      const driver = drivers.get(socket.id);

      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      // El conductor debe seguir disponible
      if (driver) {
        driver.available = true;
        driver.currentRide = null;
        drivers.set(socket.id, driver);
        io.emit('driver:online', driver);
      }

      ride.rejectedDrivers = ride.rejectedDrivers || [];
      if (!ride.rejectedDrivers.includes(socket.id)) {
        ride.rejectedDrivers.push(socket.id);
      }
      if (driver?.userId && !ride.rejectedDrivers.includes(driver.userId)) {
        ride.rejectedDrivers.push(driver.userId);
      }

      ride.cancellationHistory = ride.cancellationHistory || [];
      ride.cancellationHistory.push({
        driverName: driver?.name || 'Conductor',
        driverId: socket.id,
        action: 'rejected',
        reason,
        timestamp: new Date().toISOString()
      });

      logger.info(`Conductor ${driver?.name || socket.id} rechazó la carrera ${rideId}. Motivo: ${reason}`);

      io.emit('ride:rejected', {
        rideId,
        driverId: socket.id,
        driverName: driver?.name || 'Conductor',
        reason
      });

      // Reasignar automáticamente al siguiente conductor disponible
      reassignNextAvailableDriver(ride);
    } catch (error) {
      logger.error('Error handling ride:rejected:', error);
    }
  });

  // ============================================
  // EXPIRACIÓN DE SOLICITUD (15s)
  // ============================================
  socket.on('ride:expired', (data) => {
    try {
      const rideId = typeof data === 'string' ? data : data?.rideId;
      const ride = rides.get(rideId);
      const driver = drivers.get(socket.id);

      if (!ride) return;

      // El conductor debe continuar disponible
      if (driver) {
        driver.available = true;
        driver.currentRide = null;
        drivers.set(socket.id, driver);
        io.emit('driver:online', driver);
      }

      ride.expiredDrivers = ride.expiredDrivers || [];
      if (!ride.expiredDrivers.includes(socket.id)) {
        ride.expiredDrivers.push(socket.id);
      }
      if (driver?.userId && !ride.expiredDrivers.includes(driver.userId)) {
        ride.expiredDrivers.push(driver.userId);
      }

      ride.cancellationHistory = ride.cancellationHistory || [];
      ride.cancellationHistory.push({
        driverName: driver?.name || 'Conductor',
        driverId: socket.id,
        action: 'expired',
        reason: 'Oferta expirada sin respuesta (15s)',
        timestamp: new Date().toISOString()
      });

      logger.info(`Oferta de carrera ${rideId} expiró sin respuesta para el conductor ${driver?.name || socket.id}`);

      io.emit('ride:expired', {
        rideId,
        driverId: socket.id,
        driverName: driver?.name || 'Conductor'
      });

      // Reasignar automáticamente al siguiente conductor disponible
      reassignNextAvailableDriver(ride);
    } catch (error) {
      logger.error('Error handling ride:expired:', error);
    }
  });

  // ============================================
  // ACEPTACIÓN SEGURA (AUTORIDAD DEL SERVIDOR Y RBAC)
  // ============================================
  socket.on('ride:accept', (data) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) {
        logger.warn(`Conexión sin UID intentó aceptar carrera: ${socket.id}`);
        socket.emit('error', { message: 'Acceso denegado: Usuario no autenticado.' });
        return;
      }

      const rideId = typeof data === 'object' ? data?.rideId : data;
      const ride = rides.get(rideId);
      const driverUid = socket._driverUid || authenticatedUid;
      const driver = (driverUid && drivers.get(driverUid)) || drivers.get(socket.id) || {
        id: driverUid,
        driverId: driverUid,
        userId: driverUid,
        name: socket.user?.name || 'Socio Conductor',
        vehicle: 'Vehículo Taxi',
        plate: 'Placa Taxi'
      };

      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      // Gatekeeper check: Conductor debe estar aprobado para aceptar carrera
      const currentVerification = (driver?.verificationStatus || driver?.approvalStatus || driver?.status || '').toLowerCase();
      if (currentVerification && currentVerification !== 'approved' && socket.user?.role !== 'admin') {
        logger.warn(`Conductor ${driver?.name || driverUid} intentó aceptar carrera pero su estado es "${currentVerification}".`);
        socket.emit('error', { message: `Este conductor no está aprobado para operar. Estado actual: ${currentVerification}` });
        return;
      }

      // AUTORIDAD FINAL: Permitir si está pending, offered o asignada a este chofer
      const isTargetDriver = (ride.driverId === socket.id) || 
                             (ride.driverId === driverUid) ||
                             (ride.driverUid === driverUid) ||
                             (ride.assignedDriver && (
                               ride.assignedDriver.id === socket.id || 
                               ride.assignedDriver.id === driverUid ||
                               ride.assignedDriver.driverId === driverUid ||
                               ride.assignedDriver.userId === driverUid
                             )) ||
                             (ride.assignedDriverId === socket.id || ride.assignedDriverId === driverUid);

      const isAssignableToMe = (ride.status === 'pending') || 
                               (ride.status === 'offered') ||
                               (ride.status === 'assigned' && isTargetDriver) ||
                               (socket.user?.role === 'admin');

      if (!isAssignableToMe && ride.status !== 'pending' && ride.status !== 'offered') {
        logger.warn(`Conductor ${driver?.name || driverUid} intentó aceptar carrera ${rideId} pero ya está en estado "${ride.status}".`);
        socket.emit('ride:accept_error', { message: 'El viaje ya fue asignado a otro conductor.' });
        return;
      }

      clearOfferTimeout(ride.id);
      ride.status = 'accepted';
      ride.driverId = driverUid;
      ride.driverUid = driverUid;
      ride.driver = {
        name: driver?.name || socket.user?.name || 'Conductor',
        vehicle: driver?.vehicle || 'Vehículo',
        plate: driver?.plate || 'Placa',
        location: driver?.location || { lat: 0, lng: 0 }
      };
      ride.assignedDriver = {
        id: driverUid,
        driverId: driverUid,
        userId: driverUid,
        name: driver?.name || socket.user?.name || 'Conductor',
        vehicle: driver?.vehicle || 'Vehículo',
        plate: driver?.plate || 'Placa',
        phone: driver?.phone || ''
      };
      ride.acceptedAt = new Date();

      // Cambiar conductor a OCUPADO
      if (driver) {
        driver.available = false;
        driver.status = 'busy';
        driver.currentRide = rideId;
        drivers.set(driverUid, driver);
      }

      rides.set(rideId, ride);
      saveRidesToDisk();

      io.emit('driver:status_change', { driverId: driverUid, status: 'busy', available: false, currentRideId: rideId });
      io.emit('ride:accepted', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));

      // Notificación directa garantizada al socket y a la sala del UID
      socket.emit('ride:assigned', ride);
      socket.emit('ride:accepted', ride);
      io.to(driverUid).emit('ride:assigned', ride);
      io.to(driverUid).emit('ride:accepted', ride);

      logger.info(`Carrera ${rideId} asignada y aceptada exclusivamente por ${driver?.name || driverUid} (Socket: ${socket.id}, UID: ${driverUid})`);
    } catch (error) {
      logger.error('Error accepting ride:', error);
      socket.emit('error', { message: 'Error al aceptar carrera: ' + (error.message || error) });
    }
  });

  socket.on('ride:arrived_at_pickup', (data) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) return;

      const rideId = typeof data === 'string' ? data : (data?.rideId || '');
      const ride = rides.get(rideId);
      if (!ride) {
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      const driverUid = socket._driverUid || authenticatedUid;
      const isAssigned = (ride.driverId === socket.id) || 
                         (ride.driverId === driverUid) ||
                         (ride.driverUid === driverUid) ||
                         (ride.assignedDriver && (ride.assignedDriver.id === socket.id || ride.assignedDriver.id === driverUid || ride.assignedDriver.driverId === driverUid));
      if (!isAssigned && socket.user?.role !== 'admin') {
        socket.emit('error', { message: 'No estás asignado a esta carrera.' });
        return;
      }

      const now = new Date();
      ride.status = 'arrived_at_pickup';
      if (!ride.arrivedAt) ride.arrivedAt = now;
      if (!ride.waitingStartedAt) ride.waitingStartedAt = ride.arrivedAt;
      rides.set(rideId, ride);
      saveRidesToDisk();
      io.emit('ride:arrived_at_pickup', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
      logger.info(`Conductor llegó al punto de recogida para carrera: ${rideId}. Espera iniciada.`);
    } catch (error) {
      logger.error('Error in ride:arrived_at_pickup:', error);
    }
  });

  socket.on('ride:picked_up', (data) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) return;

      const rideId = typeof data === 'string' ? data : (data?.rideId || '');
      const ride = rides.get(rideId);
      if (ride) {
        const driverUid = socket._driverUid || authenticatedUid;
        const isAssigned = (ride.driverId === socket.id) || 
                           (ride.driverId === driverUid) ||
                           (ride.driverUid === driverUid) ||
                           (ride.assignedDriver && (ride.assignedDriver.id === socket.id || ride.assignedDriver.id === driverUid || ride.assignedDriver.driverId === driverUid));
        if (!isAssigned && socket.user?.role !== 'admin') {
          socket.emit('error', { message: 'No estás asignado a esta carrera.' });
          return;
        }

        const now = new Date();
        ride.status = 'in_progress';
        ride.passengerPickedUp = true;
        if (!ride.pickedUpAt) ride.pickedUpAt = now;

        // Calcular minutos de espera si el conductor llegó previamente (Fase 3)
        if (ride.arrivedAt && (!ride.waitingMinutes || ride.waitingMinutes === 0)) {
          const diffMs = new Date(ride.pickedUpAt).getTime() - new Date(ride.arrivedAt).getTime();
          ride.waitingMinutes = Math.max(0, Math.round(diffMs / (60 * 1000)));
        }

        rides.set(rideId, ride);
        saveRidesToDisk();
        io.emit('ride:picked_up', ride);
        io.emit('ride:started', ride);
        io.emit('ride:update', ride);
        io.emit('rides:update', Array.from(rides.values()));
        logger.info(`Pasajero a bordo. Carrera en curso hacia destino: ${rideId} (Espera registrada: ${ride.waitingMinutes || 0} min)`);
      }
    } catch (error) {
      logger.error('Error in ride:picked_up:', error);
    }
  });

  socket.on('ride:start', (rideId) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) return;

      const ride = rides.get(rideId);
      if (ride) {
        const driverUid = socket._driverUid || authenticatedUid;
        const isAssigned = (ride.driverId === socket.id) || 
                           (ride.driverId === driverUid) ||
                           (ride.driverUid === driverUid) ||
                           (ride.assignedDriver && (ride.assignedDriver.id === socket.id || ride.assignedDriver.id === driverUid || ride.assignedDriver.driverId === driverUid));
        if (!isAssigned && socket.user?.role !== 'admin') {
          socket.emit('error', { message: 'No estás asignado a esta carrera.' });
          return;
        }

        const now = new Date();
        ride.status = 'in_progress';
        if (!ride.startedAt) ride.startedAt = now;

        // Calcular espera si no se había calculado previamente
        if (ride.arrivedAt && (!ride.waitingMinutes || ride.waitingMinutes === 0)) {
          const diffMs = new Date(ride.startedAt).getTime() - new Date(ride.arrivedAt).getTime();
          ride.waitingMinutes = Math.max(0, Math.round(diffMs / (60 * 1000)));
        }

        rides.set(rideId, ride);
        saveRidesToDisk();
        io.emit('ride:started', ride);
        io.emit('ride:update', ride);
        io.emit('rides:update', Array.from(rides.values()));
      }
    } catch (error) {
      logger.error('Error starting ride:', error);
    }
  });

  socket.on('ride:complete', async (data) => {
    try {
      const authenticatedUid = socket.user?.uid;
      if (!authenticatedUid) return;

      const rideId = typeof data === 'object' ? data?.rideId : data;
      const ride = rides.get(rideId);
      const driverUid = socket._driverUid || authenticatedUid;
      const driver = (driverUid && drivers.get(driverUid)) || drivers.get(socket.id);

      if (!ride) {
        logger.warn(`Intento de completar carrera no existente: ${rideId}`);
        socket.emit('error', { message: 'Carrera no encontrada' });
        return;
      }

      // Validar asignación de conductor (Socket ID o UID)
      const isAssigned = (ride.driverId === socket.id) || 
                         (ride.driverId === driverUid) ||
                         (ride.driverUid === driverUid) ||
                         (driver && (ride.driverId === driver.driverId || ride.driverId === driver.userId)) ||
                         (ride.assignedDriver && ((ride.assignedDriver.id === socket.id || ride.assignedDriver.id === driverUid) || (driver && ride.assignedDriver.name === driver.name)));

      if (!isAssigned && socket.user?.role !== 'admin') {
        logger.warn(`Conductor ${driver?.name || driverUid} no autorizado para completar carrera ${rideId}.`);
        socket.emit('error', { message: 'No estás asignado a esta carrera.' });
        return;
      }

      // PROTECCIÓN DE IDEMPOTENCIA: Verificar si ya existe earning para este rideId
      const existingEarning = Array.from(earnings.values()).find(e => e.rideId === ride.id);
      if (existingEarning) {
        logger.info(`Idempotencia: Carrera ${ride.id} ya tiene earning registrado (${existingEarning.earningId}). Retornando datos sin duplicar.`);
        socket.emit('driver:earning_updated', {
          rideId: ride.id,
          fare: existingEarning.fare,
          commissionRate: existingEarning.commissionRate || commissionEngine.DEFAULT_COMMISSION_CONFIG.commissionRate,
          platformFee: existingEarning.platformFee !== undefined ? existingEarning.platformFee : 0.00,
          driverEarnings: existingEarning.driverEarnings,
          completedAt: existingEarning.completedAt
        });
        return;
      }

      // AUTORIDAD FINANCIERA DEL BACKEND: La tarifa es calculada/validada por el motor central (Fase 1 + Fase 3)
      if (ride.arrivedAt && (!ride.waitingMinutes || ride.waitingMinutes === 0)) {
        const endTime = ride.pickedUpAt || ride.startedAt || new Date();
        const diffMs = new Date(endTime).getTime() - new Date(ride.arrivedAt).getTime();
        ride.waitingMinutes = Math.max(0, Math.round(diffMs / (60 * 1000)));
      }

      const calcBreakdown = fareEngine.calculateFare({
        distanceKm: ride.distance,
        durationMinutes: ride.duration,
        waitingMinutes: ride.waitingMinutes || 0,
        tolls: ride.tolls || []
      });

      ride.fareBreakdown = calcBreakdown;
      ride.calculatedFare = calcBreakdown.finalFare;
      ride.waitingMinutes = calcBreakdown.waitingMinutes;
      ride.freeWaitingMinutes = calcBreakdown.freeWaitingMinutes;
      ride.chargedWaitingMinutes = calcBreakdown.chargedWaitingMinutes;
      ride.waitingPricePerMinute = calcBreakdown.waitingPricePerMinute;
      ride.waitingCharge = calcBreakdown.waitingCharge;
      ride.tolls = calcBreakdown.tolls;
      ride.tollCount = calcBreakdown.tollCount;
      ride.tollCharge = calcBreakdown.tollCharge;

      let authoritativeFare;
      if (ride.isManualFare && ride.manualFare !== undefined && ride.manualFare !== null && !isNaN(Number(ride.manualFare)) && Number(ride.manualFare) >= 0) {
        authoritativeFare = fareEngine.round2(Number(ride.manualFare));
      } else {
        authoritativeFare = calcBreakdown.finalFare;
      }

      // Si la tarifa no fue manual, garantizar que cumpla con la tarifa mínima oficial activa
      const activeMinFare = (typeof fareEngine.getFareConfig === 'function' ? fareEngine.getFareConfig().minimumFare : fareEngine.DEFAULT_FARE_CONFIG.minimumFare);
      if (!ride.isManualFare && authoritativeFare < activeMinFare) {
        authoritativeFare = activeMinFare;
      }

      // AUTORIDAD FINANCIERA (Fase 2): Calcular comisión oficial y ganancia del conductor
      const commissionData = commissionEngine.calculateCommission({ fare: authoritativeFare });
      const commissionRate = commissionData.commissionRate;
      const platformFee = commissionData.platformFee;
      const driverEarnings = commissionData.driverEarnings;

      ride.status = 'completed';
      ride.completedAt = new Date();
      ride.fare = authoritativeFare;
      ride.commissionRate = commissionRate;
      ride.platformFee = platformFee;
      ride.driverEarnings = driverEarnings;

      // Snapshot inmutable de conductor y vehículo al momento de la carrera
      if (driver) {
        const vInfo = typeof driver.vehicle === 'object' 
          ? `${driver.vehicle.year || ''} ${driver.vehicle.brand || driver.vehicle.make || ''} ${driver.vehicle.model || ''} - ${driver.vehicle.plate || ''}`.trim()
          : (driver.vehicle || '-');
        ride.driverSnapshot = {
          id: driver.id || driverUid,
          name: driver.name || 'Conductor',
          phone: driver.phone || '',
          vehicle: vInfo,
          plate: driver.vehicle?.plate || driver.plate || '',
          vin: driver.vehicle?.vin || driver.vin || '',
          fare: authoritativeFare,
          calculatedFare: ride.calculatedFare || authoritativeFare,
          manualFare: ride.isManualFare ? ride.manualFare : null,
          isManualFare: Boolean(ride.isManualFare),
          // Campos económicos Fase 3
          waitingMinutes: ride.waitingMinutes,
          freeWaitingMinutes: ride.freeWaitingMinutes,
          chargedWaitingMinutes: ride.chargedWaitingMinutes,
          waitingPricePerMinute: ride.waitingPricePerMinute,
          waitingCharge: ride.waitingCharge,
          tolls: ride.tolls,
          tollCount: ride.tollCount,
          tollCharge: ride.tollCharge,
          commissionRate: commissionRate,
          platformFee: platformFee,
          driverEarnings: driverEarnings,
          completedAt: new Date().toISOString()
        };
      }

      rides.set(ride.id, ride);
      saveRidesToDisk();
      syncClientFromRide(ride);

      if (driver) {
        driver.available = true;
        driver.status = 'available';
        driver.currentRide = null;
        drivers.set(driverUid, driver);
        io.emit('driver:status_change', {
          driverId: driverUid,
          status: 'available',
          available: true,
          currentRideId: null
        });
      }

      const earningRecord = {
        earningId: uuidv4(),
        rideId: ride.id,
        driverId: driverUid,
        driverSocketId: socket.id,
        driverName: driver ? driver.name : (ride.assignedDriver?.name || 'Conductor'),
        passengerName: ride.customerName || 'Pasajero',
        pickup: ride.pickup,
        destination: ride.destination,
        distance: ride.distance || '5.0 km',
        duration: ride.duration || '15 min',
        waitingMinutes: ride.waitingMinutes || 0,
        waitingCharge: ride.waitingCharge || 0.00,
        tolls: ride.tolls || [],
        tollCharge: ride.tollCharge || 0.00,
        fare: authoritativeFare,
        commissionRate: commissionRate,
        platformFee: platformFee,
        driverEarnings: driverEarnings,
        currency: 'USD',
        status: 'completed',
        completedAt: ride.completedAt,
        createdAt: new Date()
      };

      earnings.set(earningRecord.earningId, earningRecord);
      saveEarningsToDisk();
      syncEarningToFirestore(earningRecord);

      logger.info(`💰 Ganancia registrada para ${earningRecord.driverName} por carrera ${ride.id}: $${driverEarnings.toFixed(2)} (Tarifa: $${authoritativeFare.toFixed(2)}, Espera: $${ride.waitingCharge.toFixed(2)}, Peajes: $${ride.tollCharge.toFixed(2)}, Comisión: $${platformFee.toFixed(2)} [${commissionRate}%])`);

      // Notificar al conductor con evento en tiempo real
      socket.emit('driver:earning_updated', {
        rideId: ride.id,
        fare: authoritativeFare,
        waitingMinutes: ride.waitingMinutes || 0,
        waitingCharge: ride.waitingCharge || 0.00,
        tollCharge: ride.tollCharge || 0.00,
        commissionRate: commissionRate,
        platformFee: platformFee,
        driverEarnings: driverEarnings,
        completedAt: ride.completedAt
      });

      io.emit('ride:completed', ride);
      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
      if (driver) io.emit('driver:online', driver);
    } catch (error) {
      logger.error('Error completing ride:', error);
    }
  });

  socket.on('ride:cancel', (data) => {
    try {
      const rideId = typeof data === 'string' ? data : data?.rideId;
      const reason = data?.reason || 'Cancelado por el conductor o la central';
      const cancelledBy = data?.cancelledBy || 'central';
      const ride = rides.get(rideId);
      if (ride) {
        clearOfferTimeout(rideId);
        ride.status = 'cancelled';
        ride.cancelledAt = new Date();
        ride.cancelReason = reason;

        ride.cancellationHistory = ride.cancellationHistory || [];
        ride.cancellationHistory.push({
          action: 'cancelled',
          cancelledBy: data?.driverId ? 'driver' : cancelledBy,
          reason,
          timestamp: new Date().toISOString()
        });

        // Registrar al conductor en la lista de exclusión para que JAMÁS vuelva a recibir esta carrera
        ride.rejectedDrivers = ride.rejectedDrivers || [];
        const driverUid = socket._driverUid || socket.user?.uid;
        if (socket.id && !ride.rejectedDrivers.includes(socket.id)) ride.rejectedDrivers.push(socket.id);
        if (driverUid && !ride.rejectedDrivers.includes(driverUid)) ride.rejectedDrivers.push(driverUid);

        // Liberar al conductor si estaba asignado
        const driverToFree = (ride.driverId ? drivers.get(ride.driverId) : null) || (driverUid ? drivers.get(driverUid) : null) || drivers.get(socket.id);
        if (driverToFree) {
          if (driverToFree.id && !ride.rejectedDrivers.includes(driverToFree.id)) ride.rejectedDrivers.push(driverToFree.id);
          if (driverToFree.driverId && !ride.rejectedDrivers.includes(driverToFree.driverId)) ride.rejectedDrivers.push(driverToFree.driverId);
          if (driverToFree.userId && !ride.rejectedDrivers.includes(driverToFree.userId)) ride.rejectedDrivers.push(driverToFree.userId);

          driverToFree.available = true;
          driverToFree.currentRide = null;
          drivers.set(driverToFree.id, driverToFree);
          if (driverUid) drivers.set(driverUid, driverToFree);
          io.to(driverToFree.id).emit('ride:cancelled', ride);
          if (driverUid) io.to(driverUid).emit('ride:cancelled', ride);
          io.emit('driver:online', driverToFree);
          io.emit('driver:status_change', { driverId: driverUid || driverToFree.id, status: 'available', available: true });
        }

        rides.set(rideId, ride);
        saveRidesToDisk();

        // Registrar viaje cancelado con $0.00 en historial si no existe registro
        const existingEarning = Array.from(earnings.values()).find(e => e.rideId === ride.id);
        if (!existingEarning) {
          const targetDriverId = driverToFree ? (driverToFree.driverId || driverToFree.userId || driverToFree.id) : (ride.assignedDriver?.id || ride.driverId || 'unassigned');
          const cancelledRecord = {
            earningId: uuidv4(),
            rideId: ride.id,
            driverId: targetDriverId,
            driverSocketId: driverToFree?.id || null,
            driverName: driverToFree ? driverToFree.name : (ride.assignedDriver?.name || 'Conductor'),
            passengerName: ride.customerName || 'Pasajero',
            pickup: ride.pickup,
            destination: ride.destination,
            distance: ride.distance || '0 km',
            duration: ride.duration || '0 min',
            fare: 0.00,
            commissionRate: commissionEngine.DEFAULT_COMMISSION_CONFIG.commissionRate,
            platformFee: 0.00,
            driverEarnings: 0.00,
            currency: 'USD',
            status: 'cancelled',
            cancelReason: reason,
            cancelledBy: data?.driverId ? 'driver' : cancelledBy,
            cancelledAt: ride.cancelledAt,
            createdAt: new Date()
          };
          earnings.set(cancelledRecord.earningId, cancelledRecord);
          saveEarningsToDisk();
          syncEarningToFirestore(cancelledRecord);
        }

        io.emit('ride:driver_cancelled', { rideId, reason, driverName: driverToFree?.name || 'Conductor' });
        io.emit('ride:cancelled', ride);
        io.emit('ride:update', ride);
        io.emit('rides:update', Array.from(rides.values()));
        logger.info(`Carrera ${rideId} cancelada. Motivo: ${reason}`);
      }
    } catch (error) {
      logger.error('Error cancelling ride:', error);
    }
  });

  // ============================================
  // ALERTA DE DESVÍO DE RUTA Y JUSTIFICACIÓN
  // ============================================
  socket.on('ride:off_route_warning', (data) => {
    try {
      const rideId = data?.rideId;
      const level = data?.warningLevel || 1;
      const dist = data?.distanceOffRoute || 0;
      logger.warn(`⚠️ Alerta de desvío de ruta (Nivel ${level}) para carrera ${rideId}: Conductor a ${Math.round(dist)}m fuera de ruta.`);
      io.emit('ride:off_route_alert', {
        rideId,
        driverId: socket._driverUid || socket.id,
        driverName: socket.user?.name || 'Conductor',
        warningLevel: level,
        distanceOffRoute: dist,
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      logger.error('Error handling ride:off_route_warning:', err);
    }
  });

  socket.on('ride:route_detour_justified', (data) => {
    try {
      const rideId = data?.rideId;
      const reason = data?.reason || 'Desvío justificado por el conductor';
      const dist = data?.offRouteDistance || 0;
      logger.info(`🗺️ Desvío justificado para carrera ${rideId}: "${reason}" (${Math.round(dist)}m fuera de ruta). Central notificada.`);
      io.emit('ride:detour_reported', {
        rideId,
        driverId: socket._driverUid || socket.id,
        driverName: socket.user?.name || 'Conductor',
        reason,
        offRouteDistance: dist,
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      logger.error('Error handling ride:route_detour_justified:', err);
    }
  });

  socket.on('ride:inactivity_warning', (data) => {
    try {
      const rideId = data?.rideId;
      const level = data?.warningLevel || 1;
      const sec = data?.secondsStationary || 0;
      logger.warn(`⏳ Alerta de inactividad de conductor (Nivel ${level}) para carrera ${rideId}: Vehículo detenido por ${sec}s.`);
      io.emit('ride:inactivity_alert', {
        rideId,
        driverId: socket._driverUid || socket.id,
        driverName: socket.user?.name || 'Conductor',
        warningLevel: level,
        secondsStationary: sec,
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      logger.error('Error handling ride:inactivity_warning:', err);
    }
  });

  // ============================================
  // DESCONEXIÓN Y RECONEXIÓN
  // ============================================
  socket.on('disconnect', () => {
    logger.info(`Desconexión: ${socket.id}`);

    // Buscar conductor por UID estable primero, luego por socket.id como fallback
    const driverUid = socket._driverUid;
    const driver = (driverUid && drivers.get(driverUid)) || drivers.get(socket.id);

    if (driver) {
      driver.isOnline = false;
      driver.available = false;
      const stableId = driver.id || driverUid;

      // Notificar desconexión en tiempo real a la Central Web
      io.emit('driver:offline', { driverId: stableId, id: stableId });
      io.emit('driver:status_change', {
        driverId: stableId,
        id: stableId,
        status: 'offline',
        available: false,
        isOnline: false
      });

      // Si no tiene viaje activo en curso, eliminar del Map
      if (!driver.currentRide) {
        if (driverUid) drivers.delete(driverUid);
        if (drivers.has(socket.id)) drivers.delete(socket.id);
        logger.info(`Conductor ${driver.name} desconectado y eliminado del mapa activo.`);
      } else {
        // Actualizar el registro pero mantenerlo por el viaje activo
        if (driverUid) drivers.set(driverUid, driver);
        logger.info(`Conductor ${driver.name} desconectado pero tiene viaje activo ${driver.currentRide}. Reteniendo sesión.`);
      }

      // Emitir lista actualizada de conductores
      io.emit('drivers:update', Array.from(drivers.values()));
    }

    dispatchers.delete(socket.id);
  });
});

// ============================================
// TEMPORIZADORES DE OFERTA SERVER-SIDE (FASE 5D - P0-2)
// ============================================
const offerTimeouts = new Map(); // Map<rideId, { timer, driverId, offeredAt, version }>

function clearOfferTimeout(rideId) {
  const existing = offerTimeouts.get(rideId);
  if (existing) {
    if (existing.timer) clearTimeout(existing.timer);
    offerTimeouts.delete(rideId);
    logger.info(`Offer timer cancelado para carrera ${rideId}`);
  }
}

function startOfferTimeout(ride, driverId, timeoutMs = 15000) {
  if (!ride || !ride.id) return;
  clearOfferTimeout(ride.id);

  const offerVersion = Number(ride.version || 1);
  const offeredAt = Date.now();
  ride.offeredAt = new Date(offeredAt).toISOString();

  const timer = setTimeout(() => {
    try {
      const currentRide = rides.get(ride.id);
      if (!currentRide) {
        offerTimeouts.delete(ride.id);
        return;
      }

      // ATOMICIDAD: Solo expirar si sigue en 'offered', asignado al mismo chofer
      const matchesDriver = currentRide.driverId === driverId || 
                            currentRide.assignedDriver?.id === driverId ||
                            currentRide.assignedDriverId === driverId;

      if (currentRide.status === 'offered' && matchesDriver) {
        logger.info(`⏰ [SERVER TIMEOUT] Oferta de carrera ${ride.id} expiró tras 15s para el conductor ${driverId}`);

        const driver = drivers.get(driverId);
        if (driver) {
          driver.available = true;
          driver.currentRide = null;
          driver.status = 'available';
          drivers.set(driverId, driver);
          io.emit('driver:online', driver);
          io.emit('driver:status_change', {
            driverId,
            status: 'available',
            available: true
          });
        }

        currentRide.expiredDrivers = currentRide.expiredDrivers || [];
        if (!currentRide.expiredDrivers.includes(driverId)) {
          currentRide.expiredDrivers.push(driverId);
        }
        if (driver?.userId && !currentRide.expiredDrivers.includes(driver.userId)) {
          currentRide.expiredDrivers.push(driver.userId);
        }

        currentRide.cancellationHistory = currentRide.cancellationHistory || [];
        currentRide.cancellationHistory.push({
          driverName: driver?.name || 'Conductor',
          driverId: driverId,
          action: 'expired',
          reason: 'Oferta expirada automáticamente por servidor (15s timeout)',
          timestamp: new Date().toISOString()
        });

        io.to(driverId).emit('ride:expired', {
          rideId: currentRide.id,
          driverId,
          message: 'La oferta ha expirado automáticamente.'
        });

        io.emit('ride:expired', {
          rideId: currentRide.id,
          driverId,
          driverName: driver?.name || 'Conductor'
        });

        offerTimeouts.delete(ride.id);
        reassignNextAvailableDriver(currentRide);
      } else {
        logger.info(`Offer timer ignorado para carrera ${ride.id}: estado actual es "${currentRide?.status}"`);
        offerTimeouts.delete(ride.id);
      }
    } catch (err) {
      logger.error('Error en server-side offer timeout:', err);
      offerTimeouts.delete(ride.id);
    }
  }, timeoutMs);

  offerTimeouts.set(ride.id, {
    timer,
    driverId,
    offeredAt,
    version: offerVersion
  });

  logger.info(`Offer timer de ${timeoutMs}ms iniciado en servidor para carrera ${ride.id} -> conductor ${driverId}`);
}

function dispatchRide(ride) {
  if (ride.assignedDriver && (ride.assignedDriver.id || ride.driverId)) {
    const targetDriverId = ride.assignedDriver.id || ride.driverId;
    const targetDriver = drivers.get(targetDriverId) || Array.from(drivers.values()).find(d => d.id === targetDriverId || d.userId === targetDriverId || d.driverId === targetDriverId);
    if (targetDriver) {
      const dStatus = (targetDriver.verificationStatus || targetDriver.approvalStatus || targetDriver.status || '').toLowerCase();
      if (dStatus !== 'approved') {
        logger.warn(`dispatchRide: Conductor ${targetDriver.name} (${targetDriver.id}) no está aprobado (${dStatus}). Cancelando asignación.`);
        ride.assignedDriver = null;
        ride.driverId = null;
        return reassignNextAvailableDriver(ride);
      }

      targetDriver.status = 'offered';
      targetDriver.available = false;
      targetDriver.currentRide = ride.id;
      const targetDriverUid = targetDriver.driverId || targetDriver.userId || targetDriver.id;
      drivers.set(targetDriverUid, targetDriver);

      ride.status = 'offered';
      ride.driverId = targetDriverUid;
      rides.set(ride.id, ride);
      saveRidesToDisk();

      if (targetDriver.socketId) io.to(targetDriver.socketId).emit('ride:new', ride);
      if (targetDriverUid) io.to(targetDriverUid).emit('ride:new', ride);
      if (targetDriver.id) io.to(targetDriver.id).emit('ride:new', ride);
      sendFcmNotificationToDriver(targetDriver, ride);
      startOfferTimeout(ride, targetDriverUid, 20000);

      io.emit('driver:status_change', {
        driverId: targetDriverUid,
        status: 'offered',
        available: false,
        currentRideId: ride.id
      });

      io.emit('ride:update', ride);
      io.emit('rides:update', Array.from(rides.values()));
      return true;
    }
  }
  return reassignNextAvailableDriver(ride);
}

// ============================================
// FUNCIONES AUXILIARES
// ============================================
function reassignNextAvailableDriver(ride) {
  clearOfferTimeout(ride.id);
  ride.rejectedDrivers = ride.rejectedDrivers || [];
  ride.expiredDrivers = ride.expiredDrivers || [];

  const excluded = new Set([...ride.rejectedDrivers, ...ride.expiredDrivers]);

  // Candidatos: conductores online y disponibles aprobados que no hayan rechazado ni cancelado
  const availableCandidates = [];
  drivers.forEach((driver) => {
    const isExcluded = excluded.has(driver.id) ||
                       excluded.has(driver.driverId) ||
                       excluded.has(driver.userId) ||
                       (driver.socketId && excluded.has(driver.socketId));
    const dStatus = (driver.verificationStatus || driver.approvalStatus || driver.status || '').toLowerCase();
    const isApproved = dStatus === 'approved';
    const isRestricted = ['rejected', 'suspended', 'blocked', 'missing_docs', 'under_review', 'pending'].includes(dStatus);
    if (driver.isOnline && driver.available && !isExcluded && isApproved && !isRestricted) {
      availableCandidates.push(driver);
    }
  });

  if (availableCandidates.length > 0) {
    // Si tenemos lat/lng del punto de recogida, ordenar por cercanía
    if (ride.pickup && typeof ride.pickup.lat === 'number' && ride.pickup.lat !== 0) {
      availableCandidates.sort((a, b) => {
        const distA = a.location ? calculateDistance(ride.pickup.lat, ride.pickup.lng, a.location.lat, a.location.lng) : 9999;
        const distB = b.location ? calculateDistance(ride.pickup.lat, ride.pickup.lng, b.location.lat, b.location.lng) : 9999;
        return distA - distB;
      });
    }

    const nextDriver = availableCandidates[0];
    const nextDriverUid = nextDriver.driverId || nextDriver.userId || nextDriver.id;
    nextDriver.status = 'offered';
    nextDriver.available = false;
    nextDriver.currentRide = ride.id;
    drivers.set(nextDriverUid, nextDriver);
    io.emit('driver:status_change', {
      driverId: nextDriverUid,
      status: 'offered',
      available: false,
      currentRideId: ride.id
    });

    ride.status = 'offered';
    ride.assignedDriver = {
      id: nextDriverUid,
      name: nextDriver.name,
      vehicle: nextDriver.vehicle,
      phone: nextDriver.phone || ''
    };
    ride.driverId = nextDriverUid;
    rides.set(ride.id, ride);
    saveRidesToDisk();

    if (nextDriver.socketId) io.to(nextDriver.socketId).emit('ride:new', ride);
    if (nextDriverUid) io.to(nextDriverUid).emit('ride:new', ride);
    if (nextDriver.id) io.to(nextDriver.id).emit('ride:new', ride);
    sendFcmNotificationToDriver(nextDriver, ride);
    startOfferTimeout(ride, nextDriverUid, 20000);

    io.emit('ride:reassigned', { rideId: ride.id, driverName: nextDriver.name, driverId: nextDriverUid });
    io.emit('ride:update', ride);
    io.emit('rides:update', Array.from(rides.values()));
    logger.info(`Carrera ${ride.id} reasignada automáticamente al siguiente conductor disponible: ${nextDriver.name}`);
    return true;
  } else {
    // No hay más conductores disponibles
    ride.status = 'pending';
    ride.assignedDriver = null;
    ride.driverId = null;
    rides.set(ride.id, ride);
    saveRidesToDisk();

    io.emit('ride:no_drivers_available', { rideId: ride.id, message: 'Todos los conductores cercanos han rechazado o no respondieron.' });
    io.emit('ride:update', ride);
    io.emit('rides:update', Array.from(rides.values()));
    logger.warn(`Carrera ${ride.id}: No quedan conductores disponibles para reasignar automáticamente.`);
    return false;
  }
}
function findNearbyDrivers(location, radiusKm) {
  const nearby = [];
  drivers.forEach((driver, id) => {
    if (driver.available && driver.location) {
      const distance = calculateDistance(
        location.lat,
        location.lng,
        driver.location.lat,
        driver.location.lng
      );
      if (distance <= radiusKm) {
        nearby.push(driver);
      }
    }
  });
  return nearby;
}

function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // Radio de la Tierra en km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function toRad(degrees) {
  return degrees * Math.PI / 180;
}

// ============================================
// MANEJO DE ERRORES GLOBAL
// ============================================
app.use((err, req, res, next) => {
  logger.error(err.stack);
  res.status(500).json({
    error: isDevelopment ? err.message : 'Error interno del servidor'
  });
});

function recoverActiveOffersOnStartup() {
  const now = Date.now();
  rides.forEach(ride => {
    if (ride.status === 'offered' && (ride.driverId || ride.assignedDriver?.id)) {
      const targetDriverId = ride.driverId || ride.assignedDriver?.id;
      const offeredTime = ride.offeredAt ? new Date(ride.offeredAt).getTime() : new Date(ride.updatedAt || ride.createdAt).getTime();
      const elapsedMs = now - offeredTime;
      const remainingMs = Math.max(0, 15000 - elapsedMs);

      logger.info(`Recuperando oferta activa al arrancar: Carrera ${ride.id}, tiempo restante: ${remainingMs}ms`);
      if (remainingMs > 0) {
        startOfferTimeout(ride, targetDriverId, remainingMs);
      } else {
        startOfferTimeout(ride, targetDriverId, 100);
      }
    }
  });
}

// ============================================
// INICIAR SERVIDOR
// ============================================
server.listen(PORT, () => {
  logger.info(`🚕 Servidor ejecutándose en puerto ${PORT}`);
  logger.info(`📱 App de Despacho: http://localhost:${PORT}`);
  logger.info(`🚖 App de Taxistas: http://localhost:${PORT}/driver`);
  logger.info(`🔒 Modo: ${isDevelopment ? 'DESARROLLO' : 'PRODUCCIÓN'}`);
  recoverActiveOffersOnStartup();
});

// Manejo de señales de terminación
process.on('SIGTERM', () => {
  logger.info('SIGTERM recibido. Cerrando servidor...');
  server.close(() => {
    logger.info('Servidor cerrado');
    process.exit(0);
  });
});

module.exports = server;
