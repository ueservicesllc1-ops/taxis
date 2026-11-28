import { db, auth, googleProvider, signInWithPopup, signOut, onAuthStateChanged, collection, query, where, onSnapshot, doc, updateDoc, getDoc } from '../../config/firebase.js';

// Conexión Socket.io autenticada (FASE 5A)
export let socket = null;
export let currentUserRole = 'dispatcher';


// Helper para obtener ID Token actual o refrescado de Firebase Auth (FASE 5A)
export async function getAuthToken(forceRefresh = false) {
    try {
        if (auth && auth.currentUser) {
            return await auth.currentUser.getIdToken(forceRefresh);
        }
    } catch (e) {
        console.warn("Error obteniendo Firebase ID Token:", e);
    }
    return null;
}

// Wrapper fetch autenticado con manejo de renovación automática (FASE 5A)
export async function authFetch(url, options = {}) {
    let token = await getAuthToken(false);
    const headers = { ...(options.headers || {}) };
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    let response = await fetch(url, { ...options, headers });

    // Si recibimos 401 Unauthorized, intentar renovar el token y reintentar una sola vez
    if (response.status === 401 && auth && auth.currentUser) {
        const freshToken = await getAuthToken(true);
        if (freshToken) {
            headers['Authorization'] = `Bearer ${freshToken}`;
            response = await fetch(url, { ...options, headers });
        }
    }

    return response;
}

// Estado
const state = {
    drivers: [],
    pendingDrivers: [],
    firestoreDrivers: [],
    rides: [],
    currentFilter: 'all',
    searchQuery: '',
    selectedRideId: null,
    activeTripRenderer: null,
    driverInfoWindow: null,
    currentInspectedDriverId: null,
    markers: {
        drivers: new Map(),
        pickup: null,
        destination: null
    },
    map: null,
    trafficLayer: null,
    connected: false,
    hasPannedToDriver: false
};

// Normalizador reutilizable para búsquedas textuales (FASE 4C-3)
export function normalizeSearchText(val) {
    if (val === null || val === undefined) return '';
    return String(val)
        .toLowerCase()
        .trim()
        .replace(/\s+/g, ' ');
}

// Comparador de búsqueda para carreras (FASE 4C-3)
export function matchesSearchQuery(ride, query) {
    if (!ride) return false;
    if (!query) return true;
    const q = normalizeSearchText(query);
    if (!q) return true;

    // 1. Comparar contra ID
    const idStr = normalizeSearchText(ride.id);
    if (idStr.includes(q)) return true;

    // 2. Comparar contra Nombre de Pasajero
    const nameStr = normalizeSearchText(ride.customerName || ride.customer?.name);
    if (nameStr.includes(q)) return true;

    // 3. Comparar contra Teléfono del Pasajero
    const phoneStr = normalizeSearchText(ride.customerPhone || ride.customer?.phone);
    if (phoneStr.includes(q)) return true;

    const cleanDigitsQuery = q.replace(/\D/g, '');
    const cleanDigitsPhone = phoneStr.replace(/\D/g, '');
    if (cleanDigitsQuery.length >= 3 && cleanDigitsPhone.length >= 3 && cleanDigitsPhone.includes(cleanDigitsQuery) && cleanDigitsQuery.length >= (q.length - 2)) {
        return true;
    }

    // 4. Comparar contra Dirección de Recogida
    const pickupStr = normalizeSearchText(typeof ride.pickup === 'string' ? ride.pickup : ride.pickup?.address);
    if (pickupStr.includes(q)) return true;

    // 5. Comparar contra Dirección de Destino
    const destStr = normalizeSearchText(typeof ride.destination === 'string' ? ride.destination : ride.destination?.address);
    if (destStr.includes(q)) return true;

    return false;
}

if (typeof window !== 'undefined') {
    window.normalizeSearchText = normalizeSearchText;
    window.matchesSearchQuery = matchesSearchQuery;
    window.authFetch = authFetch;
    window.getAuthToken = getAuthToken;
}

// Cargar datos iniciales protegidos (FASE 5A)
async function loadAuthenticatedData() {
    try {
        const [ridesRes, driversRes] = await Promise.all([
            authFetch('/api/rides'),
            authFetch('/api/drivers?all=true')
        ]);

        if (ridesRes.ok) {
            const rides = await ridesRes.json();
            if (Array.isArray(rides)) {
                state.rides = rides;
                renderJobsList();
                updateStats();
            }
        }

        if (driversRes.ok) {
            const driversList = await driversRes.json();
            if (Array.isArray(driversList)) {
                driversList.forEach(d => {
                    const existing = state.drivers.find(x => x.id === d.id || x.driverId === d.driverId);
                    if (existing) {
                        Object.assign(existing, d);
                        updateDriverMarker(existing);
                    } else {
                        state.drivers.push(d);
                        updateDriverMarker(d);
                    }
                });
                renderDriversList();
                updateDriverSelectOptions();
                updateStats();
            }
        }
    } catch (err) {
        console.warn("Error cargando datos autenticados:", err);
    }
}

// Inicialización
function init() {
    setupAuth();
    setupViewsNavigation();
    setupEventListeners();
    setupCancelModalListeners();
    setupEditModalListeners();
    setupDriverVerificationModal();
    setupNewClientModal();
    setupImageLightbox();
    setupAdminConfigModule();
    setupReportsModule();
    setupUsersModule();
    initMap();
    startClock();

    // Timer periódico para actualizar frescura GPS ("hace 2 seg", "⚠️ GPS SIN ACTUALIZAR")
    setInterval(updateGpsFreshnessTimer, 2000);

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// Autenticación de Despachador con Google (FASE 5A)
function setupAuth() {
    const loginOverlay = document.getElementById('loginOverlay');
    const googleLoginBtn = document.getElementById('googleLoginBtn');

    if (googleLoginBtn) {
        googleLoginBtn.addEventListener('click', async () => {
            try {
                const result = await signInWithPopup(auth, googleProvider);
                console.log("Despachador autenticado con Google:", result.user.displayName || result.user.email);
            } catch (err) {
                console.error("Error al iniciar sesión con Google:", err);
                alert("Error al iniciar sesión con Google: " + (err.message || err));
            }
        });
    }

    const btnLogout = document.getElementById('btnLogout');
    if (btnLogout) {
        btnLogout.addEventListener('click', async () => {
            try {
                await signOut(auth);
                state.drivers = [];
                state.rides = [];
                if (typeof renderDriversList === 'function') renderDriversList();
                if (typeof renderJobsList === 'function') renderJobsList();
                if (typeof updateStats === 'function') updateStats();
                if (loginOverlay) loginOverlay.classList.remove('hidden');
                console.log("Sesión cerrada por el operador.");
            } catch (err) {
                console.error("Error al cerrar sesión:", err);
            }
        });
    }

    let firestoreStarted = false;
    onAuthStateChanged(auth, async (user) => {
        if (user && user.isAnonymous) {
            console.log("Cerrando sesión anónima previa para exigir Google Login...");
            signOut(auth);
            return;
        }

        if (user && !user.isAnonymous) {
            console.log("Operador autenticado activo con Google:", user.displayName || user.email);
            if (loginOverlay) loginOverlay.classList.add('hidden');

            const dispatcherName = document.getElementById('dispatcherName');
            if (dispatcherName) {
                const name = user.displayName || (user.email ? user.email.split('@')[0] : 'Operador');
                dispatcherName.textContent = name;
            }

            // Obtener rol del ID Token y reflejarlo en la interfaz
            try {
                const tokenResult = await user.getIdTokenResult();
                const role = (tokenResult.claims.role || (tokenResult.claims.admin ? 'admin' : (tokenResult.claims.dispatcher ? 'dispatcher' : (tokenResult.claims.supervisor ? 'supervisor' : 'dispatcher')))).toLowerCase();
                currentUserRole = role;
                const dispatcherRole = document.getElementById('dispatcherRole');
                if (dispatcherRole) {
                    dispatcherRole.textContent = role.toUpperCase();
                    if (role === 'admin') {
                        dispatcherRole.style.background = '#dc2626'; // Rojo Admin
                    } else if (role === 'supervisor') {
                        dispatcherRole.style.background = '#d97706'; // Ámbar Supervisor
                    } else {
                        dispatcherRole.style.background = '#2563eb'; // Azul Despachador
                    }
                }
                if (typeof applyConfigRbacPermissions === 'function') {
                    applyConfigRbacPermissions();
                }
                if (typeof applyUserManagementRbacPermissions === 'function') {
                    applyUserManagementRbacPermissions();
                }
            } catch (roleErr) {
                console.warn("No se pudo obtener el rol detallado:", roleErr);
            }

            // Inicializar Socket autenticado con ID Token
            await initAuthenticatedSocket(user);

            // Cargar datos REST protegidos
            await loadAuthenticatedData();

            if (!firestoreStarted) {
                firestoreStarted = true;
                setupFirestoreListeners();
            }
        } else {
            console.log("Esperando inicio de sesión con Google en el Despacho...");
            if (loginOverlay) loginOverlay.classList.remove('hidden');
            if (socket) {
                socket.disconnect();
                socket = null;
            }
        }
    });
}

// Inicializar / Reconectar Socket autenticado (FASE 5A)
async function initAuthenticatedSocket(user) {
    const token = await user.getIdToken();

    // Si ya está conectado, solo refrescar token y re-registrar
    if (socket && socket.connected) {
        socket.auth = { token };
        socket.emit('register:dispatcher', { name: user.displayName || user.email });
        return;
    }

    // Destruir socket viejo si existe (para evitar listeners duplicados o estado corrupto)
    if (socket) {
        socket.removeAllListeners();
        socket.disconnect();
        socket = null;
    }

    // Crear socket nuevo limpio siempre
    socket = io({
        auth: { token },
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10000,
        transports: ['websocket', 'polling']
    });

    setupSocketListeners();
}

// 1. FIRESTORE LISTENERS (Metadatos de conductores y pendientes)
function normalizeFirestoreDriverForAdmin(data) {
    const docs = data.documents || {};
    const docKeys = ['license', 'insurance', 'registration', 'address_proof', 'identification'];
    let uploadedDocs = 0;
    docKeys.forEach(k => {
        const val = docs[k] || data[k + 'Url'] || data[k + '_url'];
        if (val && (typeof val === 'string' ? val.trim() !== '' : Boolean(val.url || val.secureUrl))) {
            uploadedDocs++;
        }
    });
    const docsPercent = data.docsPercent !== undefined
        ? data.docsPercent
        : Math.round((uploadedDocs / docKeys.length) * 100);
    const st = (data.approvalStatus || data.verificationStatus || data.status || 'pending').toLowerCase();

    return {
        ...data,
        id: data.id || data.driverId,
        driverId: data.driverId || data.id,
        approvalStatus: st,
        verificationStatus: st,
        status: data.status || st,
        docsPercent
    };
}

function mergeFirestoreDriversIntoAdmin(baseList = []) {
    const mergedMap = new Map();
    (baseList || []).forEach(d => {
        const id = d.id || d.driverId;
        if (id) mergedMap.set(id, d);
    });
    (state.firestoreDrivers || []).forEach(fsDoc => {
        const normalized = normalizeFirestoreDriverForAdmin(fsDoc);
        const id = normalized.id;
        if (!id) return;
        if (mergedMap.has(id)) {
            const existing = mergedMap.get(id);
            mergedMap.set(id, {
                ...existing,
                ...normalized,
                vehicle: { ...(existing.vehicle || {}), ...(normalized.vehicle || {}) },
                documents: { ...(existing.documents || {}), ...(normalized.documents || {}) }
            });
        } else {
            mergedMap.set(id, normalized);
        }
    });
    return Array.from(mergedMap.values());
}

function setupFirestoreListeners() {
    const driversRef = collection(db, "drivers");

    onSnapshot(driversRef, (snapshot) => {
        state.pendingDrivers = [];
        state.firestoreDrivers = [];

        snapshot.forEach(docSnap => {
            const data = docSnap.data();
            data.id = docSnap.id;
            data.driverId = docSnap.id;
            state.firestoreDrivers.push(data);

            const st = (data.approvalStatus || data.verificationStatus || data.status || 'pending').toLowerCase();
            const isPendingOrProvisional = st === 'pending' || st === 'under_review' || st === 'missing_docs' || st === 'provisional';
            if (isPendingOrProvisional) {
                state.pendingDrivers.push(data);
            }
            if (st === 'approved' || st === 'provisional_approved' || st === 'provisional' || data.provisionalApproved === true || data.isOnline === true || data.available === true) {
                const isOnline = data.available === true || data.isOnline === true;
                const existing = state.drivers.find(d => d.id === docSnap.id || d.driverId === docSnap.id || d.userId === docSnap.id);
                if (existing) {
                    if (data.phone) existing.phone = data.phone;
                    if (data.vehicle) existing.vehicle = data.vehicle;
                    if (data.plate) existing.plate = data.plate;
                    if (data.name) existing.name = data.name;
                    existing.isOnline = isOnline;
                    existing.available = data.available === true;
                    existing.status = isOnline ? (data.available ? 'available' : 'busy') : 'offline';
                    if (!existing.lastLocationAt && data.location && typeof data.location.lat === 'number' && data.location.lat !== 0) {
                        existing.location = data.location;
                    }
                    updateDriverMarker(existing);
                } else if (isOnline) {
                    const driver = {
                        ...data,
                        isOnline,
                        available: data.available === true,
                        status: isOnline ? (data.available ? 'available' : 'busy') : 'offline'
                    };
                    state.drivers.push(driver);
                    updateDriverMarker(driver);
                }
            }
        });

        // Sincronizar en tiempo real con el panel administrativo de conductores y KPIs
        adminDriversData = mergeFirestoreDriversIntoAdmin(adminDriversData);
        updateDriversKpis(adminDriversData);
        filterAndRenderAdminDrivers();

        renderDriversList();
        updateDriverSelectOptions();
        updateStats();
    }, (error) => {
        console.warn("Firestore listener warning:", error.message);
    });
}

// 2. SOCKET LISTENERS (TELEMETRÍA EN TIEMPO REAL Y DESPACHO)
function setupSocketListeners() {
    if (!socket) return;

    socket.on('connect', () => {
        state.connected = true;
        updateConnectionStatus();

        if (auth && auth.currentUser) {
            socket.emit('register:dispatcher', { name: auth.currentUser.displayName || auth.currentUser.email });
        }

        // Recuperar estado completo sin recarga F5
        socket.emit('rides:get');
        socket.emit('drivers:get');

        loadAuthenticatedData();
    });

    socket.io?.on('reconnect_attempt', async () => {
        updateConnectionStatus('reconnecting');
        if (auth && auth.currentUser) {
            const token = await auth.currentUser.getIdToken(true);
            if (socket) socket.auth = { token };
        }
    });

    socket.on('connect_error', async (err) => {
        console.warn("Socket connection error:", err.message);
        updateConnectionStatus('reconnecting');
        if (err.message && err.message.includes("Unauthorized") && auth && auth.currentUser) {
            const token = await auth.currentUser.getIdToken(true);
            if (socket) {
                socket.auth = { token };
            }
        }
    });

    socket.on('disconnect', (reason) => {
        state.connected = false;
        // Si el servidor desconectó, reconectar automáticamente
        const autoReconnect = reason !== 'io client disconnect' && reason !== 'io server disconnect';
        updateConnectionStatus(autoReconnect ? 'reconnecting' : 'disconnected');
        console.warn('Socket desconectado, razón:', reason);
    });

    // Telemetría GPS en tiempo real
    socket.on('driver:location_update', (data) => {
        const driverId = data.driverId || data.id;
        let driver = state.drivers.find(d => d.id === driverId || d.driverId === driverId || (d.userId && d.userId === data.userId));
        if (driver) {
            driver.location = data.location;
            if (data.heading !== undefined) driver.heading = data.heading;
            driver.lastLocationAt = Date.now();
            let changed = false;
            if (data.status && driver.status !== data.status) {
                driver.status = data.status;
                changed = true;
            }
            if (data.available !== undefined && driver.available !== data.available) {
                driver.available = data.available;
                changed = true;
            }
            updateDriverMarker(driver);
            if (changed) updateStats();
        } else {
            driver = {
                id: driverId,
                driverId: data.userId || driverId,
                name: data.name || 'Conductor',
                location: data.location,
                heading: data.heading || 0,
                status: data.status || (data.available ? 'available' : 'busy'),
                available: data.available !== undefined ? data.available : true,
                isOnline: true,
                lastLocationAt: Date.now()
            };
            state.drivers.push(driver);
            updateDriverMarker(driver);
            renderDriversList();
            updateDriverSelectOptions();
            updateStats();
        }

        // Si la InfoWindow está abierta para este conductor, actualizar su texto en vivo
        if (state.currentInspectedDriverId === driver.id && state.driverInfoWindow) {
            updateDriverInfoWindowContent(driver);
        }

        // Si este conductor está asignado a la carrera activa seleccionada, actualizar polilínea viva
        if (state.selectedRideId) {
            const selectedRide = state.rides.find(r => r.id === state.selectedRideId);
            if (selectedRide && (selectedRide.driverId === driverId || selectedRide.assignedDriver?.id === driverId)) {
                trackActiveRideOnMap(selectedRide);
            }
        }
    });

    socket.on('driver:online', (driverData) => {
        const id = driverData.id || driverData.driverId || driverData.userId;
        let driver = state.drivers.find(d => d.id === id || d.driverId === id || d.userId === id);
        if (driver) {
            Object.assign(driver, driverData);
            driver.isOnline = true;
            driver.available = true;
            driver.status = driverData.status || 'available';
            if (!driver.lastLocationAt) driver.lastLocationAt = Date.now();
        } else {
            driver = { ...driverData, isOnline: true, available: true, status: driverData.status || 'available', lastLocationAt: Date.now() };
            state.drivers.push(driver);
        }
        updateDriverMarker(driver);
        renderDriversList();
        updateDriverSelectOptions();
        updateStats();
        showToast('Taxista Conectado', `${driver.name} se ha conectado.`);
    });

    socket.on('driver:offline', (data) => {
        const offlineId = data.driverId || data.id;
        const driverIdx = state.drivers.findIndex(d => d.id === offlineId || d.driverId === offlineId || d.userId === offlineId);
        if (driverIdx !== -1) {
            const driver = state.drivers[driverIdx];
            driver.isOnline = false;
            driver.available = false;
            driver.status = 'offline';

            // Eliminar marcador del mapa inmediatamente
            const marker = state.markers.drivers.get(driver.id) || state.markers.drivers.get(offlineId);
            if (marker) {
                marker.setMap(null);
                state.markers.drivers.delete(driver.id);
                state.markers.drivers.delete(offlineId);
            }

            // Si no tiene carrera activa, eliminar de la lista de despacho
            if (!driver.currentRide && !driver.currentRideId) {
                state.drivers.splice(driverIdx, 1);
            }
            showToast('Taxista Desconectado', `${driver.name} se ha desconectado.`);
        }
        renderDriversList();
        updateDriverSelectOptions();
        updateStats();
    });

    socket.on('driver:status_change', (data) => {
        const id = data.driverId || data.id;
        const driver = state.drivers.find(d => d.id === id || d.driverId === id || d.userId === id);
        if (driver) {
            driver.status = data.status;
            driver.available = Boolean(data.available);
            driver.isOnline = (data.status !== 'offline' && data.available !== false);
            if (data.currentRideId !== undefined) driver.currentRideId = data.currentRideId;

            if (!driver.isOnline && !driver.currentRide && !driver.currentRideId) {
                const marker = state.markers.drivers.get(driver.id) || state.markers.drivers.get(id);
                if (marker) {
                    marker.setMap(null);
                    state.markers.drivers.delete(driver.id);
                    state.markers.drivers.delete(id);
                }
                const idx = state.drivers.indexOf(driver);
                if (idx !== -1) state.drivers.splice(idx, 1);
            } else {
                updateDriverMarker(driver);
            }
            renderDriversList();
            updateDriverSelectOptions();
            updateStats();
        }
    });

    socket.on('driver:status_updated', (data) => {
        const id = data.driverId || data.id;
        const target = state.drivers.find(d => d.id === id || d.driverId === id);
        if (target) {
            target.approvalStatus = data.status;
            if (data.status !== 'approved') {
                target.available = false;
                target.isOnline = false;
                target.status = data.status;
            }
            updateDriverMarker(target);
            renderDriversList();
            updateStats();
        }
        const adminD = adminDriversData.find(d => d.id === id || d.driverId === id);
        if (adminD) {
            adminD.approvalStatus = data.status;
            adminD.status = data.status;
            if (data.notes) adminD.verificationNotes = data.notes;
            updateDriversKpis(adminDriversData);
            filterAndRenderAdminDrivers();
        }
    });

    socket.on('config:updated', (newConfig) => {
        console.log('Configuración del sistema actualizada en tiempo real:', newConfig);
        if (typeof renderConfigValues === 'function') {
            renderConfigValues(newConfig);
        }
    });

    socket.on('tolls:updated', (tolls) => {
        console.log('Peajes actualizados en tiempo real:', tolls);
        if (typeof renderTollsTable === 'function') {
            renderTollsTable(tolls);
        }
    });

    socket.on('drivers:update', (driversList) => {
        if (Array.isArray(driversList)) {
            const serverDriverKeys = new Set();
            driversList.forEach(d => {
                const id = d.id || d.driverId || d.userId;
                if (id) serverDriverKeys.add(id);
                const existing = state.drivers.find(x => x.id === id || x.driverId === id || (x.userId && x.userId === id));
                if (existing) {
                    const lastLoc = existing.lastLocationAt;
                    Object.assign(existing, d);
                    existing.isOnline = d.isOnline !== undefined ? d.isOnline : true;
                    if (d.location && typeof d.location.lat === 'number' && d.location.lat !== 0) {
                        existing.location = d.location;
                        existing.lastLocationAt = Date.now();
                    } else if (lastLoc) {
                        existing.lastLocationAt = lastLoc;
                    }
                    updateDriverMarker(existing);
                } else {
                    const newD = { ...d, isOnline: d.isOnline !== undefined ? d.isOnline : true, lastLocationAt: Date.now() };
                    state.drivers.push(newD);
                    updateDriverMarker(newD);
                }
            });

            // Limpieza automática: Si el conductor ya no está en la lista del servidor y no tiene viaje, removerlo
            for (let i = state.drivers.length - 1; i >= 0; i--) {
                const localD = state.drivers[i];
                const key = localD.id || localD.driverId || localD.userId;
                if (!serverDriverKeys.has(key) && !localD.currentRide && !localD.currentRideId) {
                    const marker = state.markers.drivers.get(key) || state.markers.drivers.get(localD.id);
                    if (marker) {
                        marker.setMap(null);
                        state.markers.drivers.delete(key);
                        state.markers.drivers.delete(localD.id);
                    }
                    state.drivers.splice(i, 1);
                }
            }

            renderDriversList();
            updateDriverSelectOptions();
            updateStats();
        }
    });

    socket.on('rides:update', (rides) => {
        state.rides = rides || [];
        renderJobsList();
        updateStats();
        if (state.selectedRideId) {
            const selectedRide = state.rides.find(r => r.id === state.selectedRideId);
            if (selectedRide) trackActiveRideOnMap(selectedRide);
        }
    });

    socket.on('ride:created', (ride) => {
        const tempIdx = state.rides.findIndex(r => r.id === ride.id || r.id.startsWith('temp_'));
        if (tempIdx !== -1) {
            state.rides[tempIdx] = ride;
        } else {
            state.rides.unshift(ride);
        }
        renderJobsList();
        updateStats();
        showToast('Carrera Despachada', `ID #${ride.id.slice(0, 8)} asignada a la red`);
    });

    socket.on('ride:new', (ride) => {
        showToast('Nueva Carrera Activa', `De: ${ride.pickup?.address || 'Origen'}`);
        if (document.getElementById('notificationSound')) {
            document.getElementById('notificationSound').play().catch(e => { });
        }
    });

    socket.on('ride:assigned', (ride) => {
        updateRideInState(ride);
        showToast('Taxista Asignado', `Carrera asignada a ${ride.assignedDriver?.name || 'conductor'}`);
        state.selectedRideId = ride.id;
        trackActiveRideOnMap(ride);
    });

    socket.on('ride:accepted', (ride) => {
        updateRideInState(ride);
        showToast('🎉 Carrera Aceptada', `${ride.driver?.name || 'Un conductor'} aceptó la carrera`);
        if (document.getElementById('notificationSound')) {
            document.getElementById('notificationSound').play().catch(e => { });
        }
        state.selectedRideId = ride.id;
        trackActiveRideOnMap(ride);
    });

    socket.on('ride:arrived_at_pickup', (ride) => {
        updateRideInState(ride);
        showToast('📍 En Recogida', `El conductor llegó al punto de recogida`);
        state.selectedRideId = ride.id;
        trackActiveRideOnMap(ride);
    });

    socket.on('ride:picked_up', (ride) => {
        updateRideInState(ride);
        showToast('🚖 Pasajero a Bordo', `Viaje en curso hacia el destino`);
        state.selectedRideId = ride.id;
        trackActiveRideOnMap(ride);
    });

    socket.on('ride:started', (ride) => {
        updateRideInState(ride);
        showToast('🚖 En Curso', `El conductor inició el viaje`);
        state.selectedRideId = ride.id;
        trackActiveRideOnMap(ride);
    });

    socket.on('ride:completed', (ride) => {
        updateRideInState(ride);
        showToast('✅ Completada', `Carrera finalizada con éxito`);
        if (state.selectedRideId === ride.id) {
            trackActiveRideOnMap(ride);
            state.selectedRideId = null;
        }
    });

    socket.on('ride:cancelled', (ride) => {
        updateRideInState(ride);
        showToast('❌ Cancelada', `La carrera fue cancelada`);
        if (state.selectedRideId === ride.id) {
            trackActiveRideOnMap(ride);
            state.selectedRideId = null;
        }
    });

    socket.on('ride:rejected', (data) => {
        showToast('Oferta Rechazada', `Conductor ${data.driverName || 'asignado'} rechazó la carrera. Reasignando...`);
    });

    socket.on('ride:expired', (data) => {
        showToast('Oferta Expirada', `Oferta expiró para ${data.driverName || 'el conductor'} (15s). Reasignando...`);
    });

    socket.on('ride:reassigned', (data) => {
        showToast('🔄 Reasignada', `Carrera reasignada al conductor: ${data.driverName}`);
    });

    socket.on('ride:driver_cancelled', (data) => {
        showToast('⚠️ Cancelada por Conductor', `Conductor ${data.driverName} canceló viaje: ${data.reason}`);
    });

    socket.on('ride:no_drivers_available', (data) => {
        showToast('⚠️ Sin Conductores', data.message || 'No hay más conductores disponibles.');
    });

    socket.on('ride:update', (ride) => {
        updateRideInState(ride);
    });

    socket.on('ride:no_drivers', (data) => {
        showToast('Aviso de Despacho', data.message || 'Esperando que los conductores se conecten');
    });

    socket.on('error', (err) => {
        showToast('Aviso', err.message || 'Error en el sistema');
    });
}

function updateRideInState(updatedRide) {
    const idx = state.rides.findIndex(r => r.id === updatedRide.id);
    if (idx !== -1) {
        state.rides[idx] = updatedRide;
    } else {
        state.rides.unshift(updatedRide);
    }
    renderJobsList();
    updateStats();
}

// ============================================
// SERVICIOS DE GOOGLE MAPS Y TRAZADO DE RUTA
// ============================================
let directionsService;
let directionsRenderer;
let geocoder;

function initMap() {
    const mapEl = document.getElementById('map');
    if (!mapEl) return;

    if (typeof google === 'undefined' || !google.maps || typeof google.maps.Map !== 'function') {
        setTimeout(initMap, 150);
        return;
    }

    state.map = new google.maps.Map(mapEl, {
        center: { lat: 40.7128, lng: -74.0060 },
        zoom: 12,
        styles: [
            { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] }
        ],
        disableDefaultUI: true,
        zoomControl: true,
    });

    geocoder = new google.maps.Geocoder();
    directionsService = new google.maps.DirectionsService();
    directionsRenderer = new google.maps.DirectionsRenderer({
        map: state.map,
        suppressMarkers: false,
        polylineOptions: { strokeColor: '#2563eb', strokeWeight: 5, strokeOpacity: 0.9 }
    });

    setupAutocomplete();
}

function setupAutocomplete() {
    if (typeof google === 'undefined' || !google.maps || !google.maps.places) {
        setTimeout(setupAutocomplete, 200);
        return;
    }

    const pickupInput = document.getElementById('pickupAddress');
    const destInput = document.getElementById('destinationAddress');

    if (pickupInput) {
        const pickupAutocomplete = new google.maps.places.Autocomplete(pickupInput, {
            fields: ["formatted_address", "geometry"]
        });
        pickupAutocomplete.addListener("place_changed", () => {
            const place = pickupAutocomplete.getPlace();
            if (place.geometry) {
                pickupInput.dataset.lat = place.geometry.location.lat();
                pickupInput.dataset.lng = place.geometry.location.lng();
                checkAndTraceRoute();
            }
        });

        // Prevenir Enter y mover cursor a destino
        pickupInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                ensureGeocodeAndTrace('pickup');
                if (destInput) destInput.focus();
            }
        });

        pickupInput.addEventListener('blur', () => ensureGeocodeAndTrace('pickup'));
        pickupInput.addEventListener('change', () => ensureGeocodeAndTrace('pickup'));
    }

    if (destInput) {
        const destAutocomplete = new google.maps.places.Autocomplete(destInput, {
            fields: ["formatted_address", "geometry"]
        });
        destAutocomplete.addListener("place_changed", () => {
            const place = destAutocomplete.getPlace();
            if (place.geometry) {
                destInput.dataset.lat = place.geometry.location.lat();
                destInput.dataset.lng = place.geometry.location.lng();
                checkAndTraceRoute();
            }
        });

        // Prevenir Enter y trazar ruta de inmediato
        destInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                ensureGeocodeAndTrace('destination');
            }
        });

        destInput.addEventListener('blur', () => ensureGeocodeAndTrace('destination'));
        destInput.addEventListener('change', () => ensureGeocodeAndTrace('destination'));
    }
}

function ensureGeocodeAndTrace(type) {
    const input = type === 'pickup' ? document.getElementById('pickupAddress') : document.getElementById('destinationAddress');
    const text = input ? input.value.trim() : '';

    if (!text) return;

    if (!geocoder) geocoder = new google.maps.Geocoder();

    geocoder.geocode({ address: text }, (results, status) => {
        if (status === 'OK' && results[0] && results[0].geometry) {
            input.dataset.lat = results[0].geometry.location.lat();
            input.dataset.lng = results[0].geometry.location.lng();
            checkAndTraceRoute();
        } else {
            checkAndTraceRoute();
        }
    });
}

function checkAndTraceRoute() {
    const pickupInput = document.getElementById('pickupAddress');
    const destInput = document.getElementById('destinationAddress');

    const pickupVal = pickupInput ? pickupInput.value.trim() : '';
    const destVal = destInput ? destInput.value.trim() : '';

    if (!pickupVal || !destVal) return;

    const pLat = pickupInput?.dataset?.lat;
    const pLng = pickupInput?.dataset?.lng;
    const dLat = destInput?.dataset?.lat;
    const dLng = destInput?.dataset?.lng;

    const origin = (pLat && pLng) ? { lat: parseFloat(pLat), lng: parseFloat(pLng) } : pickupVal;
    const destination = (dLat && dLng) ? { lat: parseFloat(dLat), lng: parseFloat(dLng) } : destVal;

    calculateRoute(origin, destination);
}

function calculateRoute(origin, destination) {
    if (!directionsService || !directionsRenderer) {
        directionsService = new google.maps.DirectionsService();
        directionsRenderer = new google.maps.DirectionsRenderer({
            map: state.map,
            suppressMarkers: false,
            polylineOptions: { strokeColor: '#2563eb', strokeWeight: 5, strokeOpacity: 0.9 }
        });
    }

    directionsService.route({
        origin: origin,
        destination: destination,
        travelMode: google.maps.TravelMode.DRIVING
    }, (response, status) => {
        if (status === 'OK') {
            directionsRenderer.setDirections(response);

            if (state.map && response.routes && response.routes[0]) {
                state.map.fitBounds(response.routes[0].bounds);
            }

            const route = response.routes[0].legs[0];
            const distanceKm = route.distance.value / 1000;
            const durationMins = route.duration.value / 60;

            const pickupInput = document.getElementById('pickupAddress');
            const destInput = document.getElementById('destinationAddress');

            if (route.start_location && pickupInput) {
                pickupInput.dataset.lat = route.start_location.lat();
                pickupInput.dataset.lng = route.start_location.lng();
            }
            if (route.end_location && destInput) {
                destInput.dataset.lat = route.end_location.lat();
                destInput.dataset.lng = route.end_location.lng();
            }

            updateRouteInfo(distanceKm, durationMins);
        } else {
            console.warn('No se pudo calcular la ruta de Google Maps:', status);
        }
    });
}

function updateRouteInfo(distanceKm, durationMins) {
    const baseFare = 3.00;
    const costPerKm = 1.40;
    const costPerMin = 0.30;
    const minimumFare = 8.00;

    const calculated = baseFare + (distanceKm * costPerKm) + (durationMins * costPerMin);
    const total = Math.max(minimumFare, calculated);

    const btn = document.getElementById('btnSubmitJob') || document.querySelector('.btn-create-job');
    if (btn) {
        btn.innerHTML = `
            <span>Crear Carrera ($${total.toFixed(2)} • ${distanceKm.toFixed(1)} km)</span>
            <i data-lucide="arrow-right"></i>
        `;
        btn.dataset.fare = total.toFixed(2);
        btn.dataset.distance = distanceKm.toFixed(1);
        btn.dataset.duration = Math.round(durationMins);
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ============================================
// MARCADORES DE CONDUCTORES EN VIVO (FASE 4A)
// ============================================
const CAR_PATH = "M17.402,0H5.643C2.526,0,0,3.467,0,6.584v34.804c0,3.116,2.526,5.644,5.643,5.644h11.759c3.116,0,5.644-2.527,5.644-5.644 V6.584C23.044,3.467,20.518,0,17.402,0z M22.057,14.188v11.665l-2.729,0.351v-4.806L22.057,14.188z M20.625,10.773 c-1.016,3.9-2.219,8.51-2.219,8.51H4.638l-2.222-8.51C2.417,10.773,11.3,7.755,20.625,10.773z M3.748,21.713v4.492l-2.73-0.349 V14.502L3.748,21.713z M23.044,9.425H0.69l1.206-6.662c0.645-3.324,5.086-2.435,5.086-2.435h9.106 c0,0,4.45-0.9,5.097,2.435L23.044,9.425z";

// Colores según Estado Operativo (Requerimiento 4):
// 🟢 VERDE: ONLINE + AVAILABLE
// 🟡 ÁMBAR: ONLINE + OFFERED / ASSIGNED
// 🔴 ROJO: ONLINE + BUSY / ACTIVE RIDE
// ⚫ GRIS: OFFLINE
const STATUS_COLORS = {
    available: '#10B981', // Verde
    offered: '#F59E0B',   // Ámbar
    busy: '#EF4444',      // Rojo
    offline: '#6B7280'    // Gris
};

const STATUS_LABELS = {
    available: '🟢 DISPONIBLE',
    offered: '🟡 OFERTADO / ASIGNADO',
    busy: '🔴 EN VIAJE ACTIVO',
    offline: '⚫ DESCONECTADO'
};

function getDriverOperationalStatus(driver) {
    if (!driver.isOnline || driver.status === 'offline') return 'offline';
    if (driver.status === 'offered' || driver.status === 'assigned') return 'offered';
    if (driver.status === 'busy' || driver.status === 'in_progress' || driver.status === 'arrived_at_pickup' || driver.currentRide || driver.currentRideId) return 'busy';
    if (driver.available !== false) return 'available';
    return 'busy';
}

function getDriverCarIcon(driver) {
    const opStatus = getDriverOperationalStatus(driver);
    const fillColor = STATUS_COLORS[opStatus] || STATUS_COLORS.available;
    return {
        path: CAR_PATH,
        scale: 0.65,
        fillColor: fillColor,
        fillOpacity: 1.0,
        strokeWeight: 1.5,
        strokeColor: '#FFFFFF',
        rotation: driver.heading || 0,
        anchor: new google.maps.Point(11.5, 23.5)
    };
}

function updateDriverMarker(driver) {
    if (!state.map) return;

    const driverKey = driver.id || driver.driverId;
    let marker = state.markers.drivers.get(driverKey);
    const pos = driver.location || { lat: 0, lng: 0 };
    const hasValidCoords = typeof pos.lat === 'number' && typeof pos.lng === 'number' && (pos.lat !== 0 || pos.lng !== 0);

    // Si el conductor está desconectado/offline, quitar el marcador del mapa
    const isOffline = driver.isOnline === false || driver.status === 'offline';
    if (!hasValidCoords || isOffline) {
        if (marker) {
            marker.setMap(null);
            state.markers.drivers.delete(driverKey);
        }
        return;
    }

    const icon = getDriverCarIcon(driver);
    const opStatus = getDriverOperationalStatus(driver);

    if (marker) {
        marker.setPosition(pos);
        marker.setIcon(icon);
        marker.setTitle(`${driver.name} (${STATUS_LABELS[opStatus]})`);
        marker.setMap(state.map);
    } else {
        marker = new google.maps.Marker({
            position: pos,
            map: state.map,
            icon: icon,
            title: `${driver.name} (${STATUS_LABELS[opStatus]})`,
            zIndex: opStatus === 'busy' ? 120 : (opStatus === 'offered' ? 110 : 100)
        });

        // Evento click directo en el vehículo del mapa
        marker.addListener('click', () => {
            openDriverInfoWindow(driver, marker);
        });

        state.markers.drivers.set(driverKey, marker);
    }

    if (state.map && (!state.hasPannedToDriver || state.drivers.length === 1)) {
        state.map.panTo(pos);
        if (state.map.getZoom() < 13) state.map.setZoom(14);
        state.hasPannedToDriver = true;
    }

    // Si la InfoWindow está abierta para este conductor, actualizarla de inmediato
    if (state.currentInspectedDriverId === driverKey && state.driverInfoWindow) {
        updateDriverInfoWindowContent(driver);
    }
}

// InfoWindow para click en vehículo
function openDriverInfoWindow(driver, marker) {
    if (!state.map) return;
    if (!state.driverInfoWindow) {
        state.driverInfoWindow = new google.maps.InfoWindow();
        state.driverInfoWindow.addListener('closeclick', () => {
            state.currentInspectedDriverId = null;
        });
    }

    state.currentInspectedDriverId = driver.id || driver.driverId;
    updateDriverInfoWindowContent(driver);
    state.driverInfoWindow.open(state.map, marker);
}

function updateDriverInfoWindowContent(driver) {
    if (!state.driverInfoWindow) return;

    const opStatus = getDriverOperationalStatus(driver);
    const statusColor = STATUS_COLORS[opStatus] || '#10B981';
    const statusLabel = STATUS_LABELS[opStatus] || 'DISPONIBLE';

    // Cálculo de frescura del GPS
    const now = Date.now();
    const lastGps = driver.lastLocationAt || (driver.lastUpdate ? new Date(driver.lastUpdate).getTime() : now);
    const diffSec = Math.max(0, Math.round((now - lastGps) / 1000));

    let gpsText = 'Actualizado ahora';
    let isGpsStale = false;
    if (diffSec > 3) {
        gpsText = `hace ${diffSec} seg`;
    }
    if (diffSec > 30) {
        isGpsStale = true;
        gpsText = `⚠️ GPS SIN ACTUALIZAR (${diffSec}s)`;
    }

    // Vehículo
    let vehicleDesc = 'Taxi';
    if (driver.vehicle && typeof driver.vehicle === 'object') {
        vehicleDesc = `${driver.vehicle.brand || ''} ${driver.vehicle.model || ''} ${driver.vehicle.year || ''}`.trim();
    } else if (typeof driver.vehicle === 'string') {
        vehicleDesc = driver.vehicle;
    }

    // Información del viaje actual si existe
    const activeRideId = driver.currentRide || driver.currentRideId;
    let rideInfoHtml = '';
    if (activeRideId) {
        const currentRide = state.rides.find(r => r.id === activeRideId);
        if (currentRide) {
            rideInfoHtml = `
                <div style="margin-top:8px; padding:8px; background:#F0FDF4; border:1px solid #BBF7D0; border-radius:6px;">
                    <div style="font-weight:bold; color:#166534; font-size:12px;">🚕 VIAJE ACTIVO #${currentRide.id.slice(0, 8)}</div>
                    <div style="font-size:11px; color:#374151; margin-top:2px;">👤 <strong>Pasajero:</strong> ${escapeHtml(currentRide.customerName || 'Cliente')}</div>
                    <div style="font-size:11px; color:#374151; margin-top:2px;">🏁 <strong>Destino:</strong> ${escapeHtml(currentRide.destination?.address || 'Destino')}</div>
                </div>
            `;
        }
    }

    const html = `
        <div style="color:#111827; font-family:system-ui, sans-serif; min-width:240px; padding:4px;">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #E5E7EB; padding-bottom:6px; margin-bottom:8px;">
                <h3 style="margin:0; font-size:15px; font-weight:bold; color:#111827;">${escapeHtml(driver.name)}</h3>
                <span style="background:${statusColor}20; color:${statusColor}; border:1px solid ${statusColor}; font-size:10px; font-weight:bold; padding:2px 8px; border-radius:12px;">${statusLabel}</span>
            </div>
            <div style="font-size:12px; line-height:1.6; color:#374151;">
                <div>📞 <strong>Tel:</strong> ${escapeHtml(driver.phone || 'N/A')}</div>
                <div>🚗 <strong>Vehículo:</strong> ${escapeHtml(vehicleDesc)}</div>
                <div>🔢 <strong>Placa:</strong> <span style="background:#F3F4F6; padding:1px 5px; border-radius:4px; font-weight:bold;">${escapeHtml(driver.plate || 'N/A')}</span></div>
                ${(driver.vehicle && driver.vehicle.vin) ? `<div>🔑 <strong>VIN:</strong> <span style="font-family:monospace; font-size:10px; background:#f1f5f9; padding:1px 4px; border-radius:3px;">${escapeHtml(driver.vehicle.vin)}</span></div>` : ''}
                <div>🛡️ <strong>Estado:</strong> <span style="font-weight:700; color:${driver.approvalStatus === 'approved' ? '#10b981' : '#f59e0b'};">${escapeHtml((driver.approvalStatus || driver.status || 'pending').toUpperCase())}</span></div>
                <div style="margin-top:4px; font-weight:600; color:${isGpsStale ? '#D97706' : '#2563EB'};">
                    📡 <strong>GPS:</strong> ${gpsText}
                </div>
                ${rideInfoHtml}
            </div>
            <div style="margin-top:10px; display:flex; justify-content:flex-end; gap:6px;">
                <button type="button" onclick="window.openDriverProfileModal('${driver.id || driver.driverId}')" style="background:#0f172a; color:#38bdf8; border:1px solid #38bdf8; border-radius:6px; padding:5px 10px; font-size:11px; font-weight:bold; cursor:pointer;">
                    📋 Expediente
                </button>
                <button type="button" onclick="window.selectDriverForJob('${driver.id}')" style="background:#2563EB; color:#fff; border:none; border-radius:6px; padding:5px 12px; font-size:11px; font-weight:bold; cursor:pointer;">
                    Asignar a Carrera
                </button>
            </div>
        </div>
    `;

    state.driverInfoWindow.setContent(html);
}

function updateGpsFreshnessTimer() {
    if (state.currentInspectedDriverId && state.driverInfoWindow) {
        const driver = state.drivers.find(d => (d.id || d.driverId) === state.currentInspectedDriverId);
        if (driver) {
            updateDriverInfoWindowContent(driver);
        }
    }
    renderAttentionAlerts();
}

// Trazado en mapa de la carrera activa
function trackActiveRideOnMap(ride) {
    if (!state.map || !ride) return;

    if (ride.status === 'completed' || ride.status === 'cancelled') {
        if (state.activeTripRenderer) {
            state.activeTripRenderer.setMap(null);
            state.activeTripRenderer = null;
        }
        return;
    }

    if (!state.activeTripRenderer) {
        state.activeTripRenderer = new google.maps.DirectionsRenderer({
            map: state.map,
            suppressMarkers: false,
            polylineOptions: { strokeColor: '#2563EB', strokeWeight: 5, strokeOpacity: 0.85 }
        });
    } else {
        state.activeTripRenderer.setMap(state.map);
    }

    const driverId = ride.driverId || ride.assignedDriver?.id;
    const driver = state.drivers.find(d => d.id === driverId || d.driverId === driverId);
    const driverPos = (driver && driver.location && typeof driver.location.lat === 'number' && driver.location.lat !== 0) ? driver.location : null;

    let origin = null;
    let destination = null;
    let strokeColor = '#2563EB';

    if (ride.status === 'accepted' || ride.status === 'assigned' || ride.status === 'offered') {
        // Fase 1: Conductor -> Recogida
        origin = driverPos || ride.pickup;
        destination = ride.pickup;
        strokeColor = '#2563EB'; // Azul (hacia la recogida)
    } else if (ride.status === 'arrived_at_pickup') {
        // En recogida esperando al pasajero
        origin = ride.pickup;
        destination = ride.destination;
        strokeColor = '#8B5CF6'; // Púrpura
    } else if (ride.status === 'in_progress') {
        // Fase 2: Conductor -> Destino
        origin = driverPos || ride.pickup;
        destination = ride.destination;
        strokeColor = '#10B981'; // Verde (en viaje al destino)
    }

    if (origin && destination) {
        state.activeTripRenderer.setOptions({
            polylineOptions: { strokeColor, strokeWeight: 5, strokeOpacity: 0.85 }
        });

        if (!directionsService) directionsService = new google.maps.DirectionsService();

        const reqOrigin = (origin.lat && origin.lng) ? { lat: parseFloat(origin.lat), lng: parseFloat(origin.lng) } : (origin.address || origin);
        const reqDest = (destination.lat && destination.lng) ? { lat: parseFloat(destination.lat), lng: parseFloat(destination.lng) } : (destination.address || destination);

        directionsService.route({
            origin: reqOrigin,
            destination: reqDest,
            travelMode: google.maps.TravelMode.DRIVING
        }, (response, status) => {
            if (status === 'OK' && state.activeTripRenderer) {
                state.activeTripRenderer.setDirections(response);
            }
        });
    }
}

window.focusRideOnMap = function(rideId) {
    const ride = state.rides.find(r => r.id === rideId);
    if (!ride || !state.map) return;

    state.selectedRideId = rideId;
    trackActiveRideOnMap(ride);

    const bounds = new google.maps.LatLngBounds();
    const driverId = ride.driverId || ride.assignedDriver?.id;
    const driver = state.drivers.find(d => d.id === driverId || d.driverId === driverId);

    if (driver && driver.location && typeof driver.location.lat === 'number' && driver.location.lat !== 0) {
        bounds.extend(new google.maps.LatLng(driver.location.lat, driver.location.lng));
    }
    if (ride.pickup && typeof ride.pickup.lat === 'number' && ride.pickup.lat !== 0) {
        bounds.extend(new google.maps.LatLng(ride.pickup.lat, ride.pickup.lng));
    }
    if (ride.destination && typeof ride.destination.lat === 'number' && ride.destination.lat !== 0) {
        bounds.extend(new google.maps.LatLng(ride.destination.lat, ride.destination.lng));
    }

    if (!bounds.isEmpty()) {
        state.map.fitBounds(bounds);
    }
};

function renderDriversList() {
    const listEl = document.getElementById('driversList');
    if (!listEl) return;

    const pendingHtml = state.pendingDrivers.map(driver => {
        const isProv = driver.approvalStatus === 'provisional';
        const vText = (driver.vehicle && typeof driver.vehicle === 'object') 
            ? `${driver.vehicle.brand || ''} ${driver.vehicle.model || ''}`.trim()
            : (driver.vehicle || 'Vehículo Taxi');
        const pText = driver.plate || (driver.vehicle && driver.vehicle.plate) || 'Sin placa';

        return `
        <div class="driver-item pending" onclick="window.viewPendingDriver('${driver.id}')" style="cursor: pointer; background: #1c1917; border-left: 3px solid #f59e0b; padding: 10px; margin-bottom: 8px; border-radius: 8px; transition: background 0.2s;">
            <div style="display:flex; align-items:center; gap:8px;">
                <div class="driver-avatar" style="background: #f59e0b; color: #fff; font-weight: bold;">${getInitials(driver.name)}</div>
                <div class="driver-info" style="flex:1;">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <h4 style="color: #fff; font-size: 13px; margin: 0;">${escapeHtml(driver.name)}</h4>
                        <span style="font-size:9px; font-weight:700; color:#f59e0b; background:#f59e0b20; border:1px solid #f59e0b40; padding:1px 5px; border-radius:6px;">${isProv ? 'REVISIÓN 24H' : 'NUEVO'}</span>
                    </div>
                    <p style="color: #cbd5e1; font-size: 11px; margin: 2px 0 0;">${escapeHtml(vText)} • <strong style="color:#f59e0b;">${escapeHtml(pText)}</strong></p>
                    <p style="color: #38bdf8; font-size: 10px; margin: 3px 0 0; font-weight:600;">👉 Clic para revisar y activar conductor</p>
                </div>
                <i data-lucide="chevron-right" style="color: #9ca3af; width: 16px; height: 16px;"></i>
            </div>
        </div>
        `;
    }).join('');

    const now = Date.now();
    const activeHtml = state.drivers.map(driver => {
        let vehicleText = 'Taxi';
        if (driver.vehicle && typeof driver.vehicle === 'object') {
            vehicleText = `${driver.vehicle.brand || ''} ${driver.vehicle.model || ''} ${driver.vehicle.year || ''}`.trim();
        } else if (typeof driver.vehicle === 'string') {
            vehicleText = driver.vehicle;
        }

        const opStatus = getDriverOperationalStatus(driver);
        const dotColor = STATUS_COLORS[opStatus] || '#10B981';
        const label = STATUS_LABELS[opStatus] || '🟢 DISPONIBLE';

        // Frescura de GPS
        const lastGps = driver.lastLocationAt || (driver.lastUpdate ? new Date(driver.lastUpdate).getTime() : now);
        const diffSec = Math.max(0, Math.round((now - lastGps) / 1000));
        let gpsText = 'GPS: hace 1s';
        let isGpsStale = false;
        if (diffSec > 2) gpsText = `GPS: hace ${diffSec}s`;
        if (diffSec > 30) {
            isGpsStale = true;
            gpsText = `⚠️ GPS (${diffSec}s)`;
        }

        // Carrera activa si existe
        const activeRideId = driver.currentRide || driver.currentRideId;
        let rideSnippet = '';
        if (activeRideId) {
            rideSnippet = `<div style="font-size:10px; color:#38bdf8; font-weight:600; margin-top:3px;">🚕 Carrera #${activeRideId.slice(0, 8)}</div>`;
        }

        const driverKey = driver.id || driver.driverId;
        const shortId = (driver.driverId || driver.id || '').slice(0, 8);

        return `
        <div class="driver-item" data-driver-key="${driverKey}" style="cursor: pointer; background: #18181b; border: 1px solid #27272a; padding: 10px; margin-bottom: 8px; border-radius: 8px; display: flex; align-items: center; justify-content: space-between; transition: border-color 0.2s;">
            <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0;">
                <div class="driver-avatar" style="width: 36px; height: 36px; border-radius: 50%; background: #27272a; border: 2px solid ${dotColor}; color: #fff; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 12px; flex-shrink: 0;">
                    ${getInitials(driver.name)}
                </div>
                <div class="driver-info" style="flex: 1; min-width: 0;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <h4 style="color: #f4f4f5; font-size: 13px; font-weight: 600; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(driver.name)}</h4>
                        <span style="font-size: 9px; color: ${dotColor}; background: ${dotColor}20; border: 1px solid ${dotColor}40; padding: 1px 5px; border-radius: 10px; font-weight: 700;">${label}</span>
                    </div>
                    <p style="color: #a1a1aa; font-size: 11px; margin: 2px 0 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                        ${escapeHtml(vehicleText)} • <span style="font-weight: 600; color: #e4e4e7;">${escapeHtml(driver.plate || 'N/A')}</span>
                    </p>
                    <div style="display: flex; align-items: center; gap: 8px; font-size: 10px; margin-top: 3px;">
                        <span style="color: ${isGpsStale ? '#f59e0b' : '#38bdf8'}; font-weight: ${isGpsStale ? 'bold' : 'normal'};">${gpsText}</span>
                        <span style="color: #71717a;">ID: #${escapeHtml(shortId)}</span>
                    </div>
                    ${rideSnippet}
                </div>
            </div>
            <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 6px; margin-left: 8px; flex-shrink: 0;">
                <button type="button" class="btn-assign-job" data-driver-key="${driverKey}" title="Asignar a nueva carrera" style="background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 4px 10px; font-size: 11px; font-weight: bold; cursor: pointer;">
                    Asignar
                </button>
            </div>
        </div>
    `}).join('');

    listEl.innerHTML = pendingHtml + activeHtml;

    listEl.querySelectorAll('.btn-assign-job').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const key = btn.dataset.driverKey;
            if (key) window.selectDriverForJob(key);
        });
    });

    listEl.querySelectorAll('.driver-item').forEach(item => {
        item.addEventListener('click', () => {
            const key = item.dataset.driverKey;
            if (key) window.focusDriver(key);
        });
    });

    if (state.pendingDrivers.length === 0 && state.drivers.length === 0) {
        listEl.innerHTML = '<div class="empty-state"><p style="color:#71717a; font-size:12px; text-align:center; padding:12px;">No hay taxistas registrados</p></div>';
    }

    const availableCountEl = document.getElementById('availableCount');
    if (availableCountEl) {
        const availCount = state.drivers.filter(d => getDriverOperationalStatus(d) === 'available').length;
        availableCountEl.textContent = String(availCount);
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function updateDriverSelectOptions() {
    const select = document.getElementById('assignedDriverSelect');
    if (!select) return;

    const currentVal = select.value;
    let html = '<option value="">⚡ Enviar a todos los taxistas activos (Automático)</option>';

    state.drivers.forEach(driver => {
        let vehicleText = '';
        if (driver.vehicle && typeof driver.vehicle === 'object') {
            vehicleText = ` • ${driver.vehicle.brand || ''} ${driver.vehicle.model || ''}`;
        } else if (typeof driver.vehicle === 'string') {
            vehicleText = ` • ${driver.vehicle}`;
        }
        const opStatus = getDriverOperationalStatus(driver);
        const label = STATUS_LABELS[opStatus] || '🟢 Disponible';
        const isApproved = (driver.approvalStatus || driver.verificationStatus || driver.status) === 'approved';

        if (!isApproved) {
            const stLabel = (driver.approvalStatus || driver.status || 'pending').toUpperCase();
            html += `<option value="${driver.id}" disabled style="color:#ef4444; background:#18181b;">🚕 ${escapeHtml(driver.name)}${escapeHtml(vehicleText)} (⛔ NO APROBADO: ${stLabel})</option>`;
        } else {
            html += `<option value="${driver.id}">🚕 ${escapeHtml(driver.name)}${escapeHtml(vehicleText)} (${label})</option>`;
        }
    });

    select.innerHTML = html;
    if (currentVal) select.value = currentVal;
}

window.selectDriverForJob = function(driverId) {
    const driver = state.drivers.find(d => d.id === driverId || d.driverId === driverId);
    if (driver) {
        const isApproved = (driver.approvalStatus || driver.verificationStatus || driver.status) === 'approved';
        if (!isApproved) {
            const st = (driver.approvalStatus || driver.status || 'pending').toUpperCase();
            alert(`Este conductor no está aprobado para operar.\nEstado actual: ${st}`);
            showToast('Conductor No Aprobado', `Este conductor no está aprobado para operar. Estado: ${st}`);
            return;
        }
    }
    const select = document.getElementById('assignedDriverSelect');
    if (select) {
        select.value = driverId;
        showToast('Taxista Seleccionado', 'Se asignará este taxista al crear la carrera');
    }
};

window.focusDriver = function (driverId) {
    const driver = state.drivers.find(d => d.id === driverId || d.driverId === driverId);
    const marker = state.markers.drivers.get(driverId) || (driver ? state.markers.drivers.get(driver.id) : null);
    if (marker && state.map) {
        state.map.panTo(marker.getPosition());
        state.map.setZoom(17);
        marker.setAnimation(google.maps.Animation.BOUNCE);
        setTimeout(() => marker.setAnimation(null), 1500);
        if (driver) {
            openDriverInfoWindow(driver, marker);
        }
    } else {
        showToast('Info', 'Ubicación del conductor no disponible');
    }
};

// ============================================
// LISTA DE CARRERAS (RIGHT SIDEBAR)
// ============================================
function renderJobsList() {
    const container = document.getElementById('jobsList');
    if (!container) return;

    let filtered = state.rides;

    // 1. Filtrado por Estado (Tabs / Chips)
    if (state.currentFilter !== 'all') {
        if (state.currentFilter === 'assigned') {
            filtered = state.rides.filter(r => r.status === 'assigned' || r.status === 'accepted');
        } else {
            filtered = state.rides.filter(r => r.status === state.currentFilter);
        }
    }

    // 2. Filtrado por Búsqueda Textual (FASE 4C-3)
    if (state.searchQuery) {
        filtered = filtered.filter(r => matchesSearchQuery(r, state.searchQuery));
    }

    if (filtered.length === 0) {
        const isSearching = Boolean(state.searchQuery);
        container.innerHTML = `
            <div class="empty-state">
                <svg width="64" height="64" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
                        d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                <p>${isSearching ? 'No se encontraron servicios que coincidan con la búsqueda.' : `No hay carreras ${state.currentFilter === 'all' ? 'activas' : state.currentFilter}`}</p>
            </div>
        `;
        return;
    }

    const statusBadge = {
        scheduled: '<span class="status-badge scheduled" style="background:#0284c7; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">📅 Programada</span>',
        pending: '<span class="status-badge pending" style="background:#f59e0b; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">⏳ Pendiente</span>',
        offered: '<span class="status-badge offered" style="background:#8b5cf6; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">⚡ Ofertando...</span>',
        assigned: '<span class="status-badge assigned" style="background:#3b82f6; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">👤 Asignada</span>',
        accepted: '<span class="status-badge accepted" style="background:#0284c7; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">🚕 En camino a recoger</span>',
        arrived_at_pickup: '<span class="status-badge arrived" style="background:#8b5cf6; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">📍 En recogida</span>',
        in_progress: '<span class="status-badge in-progress" style="background:#16a34a; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">🚖 Pasajero a bordo</span>',
        completed: '<span class="status-badge completed" style="background:#6b7280; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">✅ Completada</span>',
        cancelled: '<span class="status-badge cancelled" style="background:#ef4444; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">❌ Cancelada</span>',
        reassigned: '<span class="status-badge reassigned" style="background:#d97706; color:#fff; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:bold;">🔄 Reasignada</span>'
    };

    container.innerHTML = filtered.map(ride => {
        let driverInfoHtml = '';
        const driverName = ride.assignedDriver?.name || ride.driver?.name || '';
        
        if (driverName) {
            driverInfoHtml = `<div style="font-size:12px; color:#60a5fa; margin-top:6px; font-weight:600;">🚕 Taxista: ${escapeHtml(driverName)}</div>`;
        } else if (ride.status === 'pending') {
            driverInfoHtml = `
                <div style="margin-top:8px; display:flex; gap:6px; align-items:center;">
                    <select class="assign-ride-select" data-ride-id="${ride.id}" style="width:100%; padding:4px 8px; background:#1e1e1e; color:#fff; border:1px solid #3b82f6; border-radius:6px; font-size:11px;">
                        <option value="">⚡ Asignar taxista manualmente...</option>
                        ${state.drivers.map(d => `<option value="${d.id}">🚕 ${escapeHtml(d.name)}</option>`).join('')}
                    </select>
                </div>
            `;
        }

        // Tiempos específicos por etapa
        let etaDetailsHtml = '';
        const estPickupMins = Math.max(2, Math.round((ride.distance || 5.0) * 0.25 * 2.5));

        if (ride.status === 'scheduled') {
            const schedDate = ride.scheduledAt ? new Date(ride.scheduledAt).toLocaleString() : 'Pendiente';
            const leadMin = ride.dispatchLeadTime || 15;
            etaDetailsHtml = `
                <div style="background:#082f49; border-left:3px solid #0284c7; border-radius:4px; padding:6px 8px; margin-top:8px; font-size:11px; color:#e0f2fe;">
                    <strong>📅 Reserva Programada:</strong> Recogida: ${escapeHtml(schedDate)}
                    <div style="font-size:10px; color:#7dd3fc; margin-top:2px;">Despacho automático ~${leadMin} min antes</div>
                </div>
            `;
        } else if (ride.status === 'accepted' || ride.status === 'assigned') {
            etaDetailsHtml = `
                <div style="background:#0c4a6e; border-left:3px solid #38bdf8; border-radius:4px; padding:6px 8px; margin-top:8px; font-size:11px; color:#e0f2fe;">
                    <strong>⏱️ 1ª Parada (Recogida):</strong> Llega en ~${estPickupMins} min
                </div>
                <div style="font-size:11px; color:#94a3b8; margin-top:4px;">
                    🏁 Tiempo luego al destino: ~${ride.duration || 15} min (${ride.distance || 5.0} km)
                </div>
            `;
        } else if (ride.status === 'arrived_at_pickup') {
            etaDetailsHtml = `
                <div style="background:#2e1065; border-left:3px solid #c084fc; border-radius:4px; padding:6px 8px; margin-top:8px; font-size:11px; color:#f3e8ff;">
                    <strong>📍 En el punto de encuentro:</strong> Conductor esperando al pasajero
                </div>
                <div style="font-size:11px; color:#94a3b8; margin-top:4px;">
                    🏁 Siguiente parada: Destino final (~${ride.duration || 15} min)
                </div>
            `;
        } else if (ride.status === 'in_progress') {
            etaDetailsHtml = `
                <div style="background:#064e3b; border-left:3px solid #34d399; border-radius:4px; padding:6px 8px; margin-top:8px; font-size:11px; color:#ecfdf5;">
                    <strong>🚖 2ª Parada (En viaje al destino):</strong> Llega en ~${ride.duration || 15} min (${ride.distance || 5.0} km)
                </div>
            `;
        } else {
            etaDetailsHtml = `
                <div style="font-size:11px; color:#94a3b8; margin-top:6px;">
                    ⏱️ Estimado total: ~${ride.duration || 15} min • ${ride.distance || 5.0} km
                </div>
            `;
        }

        return `
        <div class="job-card" data-ride-id="${ride.id}" onclick="window.focusRideOnMap('${ride.id}')" style="background:#18181b; border:1px solid #27272a; border-radius:10px; padding:12px; margin-bottom:10px; cursor:pointer;">
            <div class="job-header" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span class="job-id" style="font-weight:bold; font-size:12px; color:#a1a1aa;">#${ride.id.slice(0, 8)}</span>
                ${statusBadge[ride.status] || ''}
            </div>
            <div class="job-locations" style="display:flex; flex-direction:column; gap:6px; font-size:13px;">
                <div class="location-row" style="display:flex; align-items:center; gap:6px;">
                    <span style="color:#22c55e;">📍</span>
                    <span class="address" style="color:#f4f4f5; font-weight:500;">${escapeHtml(ride.pickup?.address || 'Origen')}</span>
                </div>
                <div class="location-row" style="display:flex; align-items:center; gap:6px;">
                    <span style="color:#ef4444;">🏁</span>
                    <span class="address" style="color:#f4f4f5; font-weight:500;">${escapeHtml(ride.destination?.address || 'Destino')}</span>
                </div>
            </div>
            ${etaDetailsHtml}
            <div class="job-footer" style="display:flex; justify-content:space-between; align-items:center; margin-top:10px; border-top:1px solid #27272a; padding-top:8px;">
                <div class="customer-info" style="font-size:12px; color:#a1a1aa;">
                    <strong style="color:#fff;">${escapeHtml(ride.customerName || 'Cliente')}</strong>
                    ${ride.customerPhone ? `<span style="margin-left:4px;">(${escapeHtml(ride.customerPhone)})</span>` : ''}
                </div>
                <div class="job-fare" style="font-size:15px; font-weight:bold; color:#facc15;">
                    $${parseFloat(ride.fare || 8.00).toFixed(2)}
                </div>
            </div>
            ${driverInfoHtml}
            <div style="margin-top:8px; display:flex; justify-content:flex-end; gap:6px; flex-wrap:wrap;">
                ${['scheduled', 'pending', 'offered', 'assigned', 'accepted', 'arrived_at_pickup'].includes(ride.status) ? `
                    <button type="button" class="btn-edit-ride" data-ride-id="${ride.id}" style="background:#1e293b; color:#93c5fd; border:1px solid #3b82f6; border-radius:6px; padding:4px 9px; font-size:11px; font-weight:bold; cursor:pointer; display:flex; align-items:center; gap:4px;">
                        <span>✏️ Editar</span>
                    </button>
                ` : ''}
                ${(ride.status === 'scheduled') ? `
                    <button type="button" class="btn-cancel-scheduled" data-ride-id="${ride.id}" style="background:#450a0a; color:#fca5a5; border:1px solid #dc2626; border-radius:6px; padding:4px 9px; font-size:11px; font-weight:bold; cursor:pointer; display:flex; align-items:center; gap:4px;">
                        <span>❌ Cancelar</span>
                    </button>
                ` : ''}
                ${(ride.status === 'assigned' || ride.status === 'accepted' || ride.status === 'arrived_at_pickup' || ride.status === 'in_progress') ? `
                    <button type="button" class="btn-cancel-assignment" data-ride-id="${ride.id}" style="background:#450a0a; color:#fca5a5; border:1px solid #dc2626; border-radius:6px; padding:4px 9px; font-size:11px; font-weight:bold; cursor:pointer; display:flex; align-items:center; gap:4px;">
                        <span>⚠️ Cancelar Asignación</span>
                    </button>
                ` : ''}
            </div>
        </div>
    `}).join('');

    // Listener para editar servicio
    container.querySelectorAll('.btn-edit-ride').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const rideId = btn.dataset.rideId;
            openEditRideModal(rideId);
        });
    });

    // Listener para asignar manualmente taxista desde la tarjeta
    container.querySelectorAll('.assign-ride-select').forEach(sel => {
        sel.addEventListener('click', (e) => e.stopPropagation());
        sel.addEventListener('change', (e) => {
            e.stopPropagation();
            const rideId = sel.dataset.rideId;
            const driverId = e.target.value;
            if (rideId && driverId) {
                socket.emit('ride:assign', { rideId, driverId });
                showToast('Asignando', 'Asignando carrera al taxista seleccionado...');
            }
        });
    });

    // Listener para botón Cancelar Asignación / Incidencia
    container.querySelectorAll('.btn-cancel-assignment').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const rideId = btn.dataset.rideId;
            openCancelAssignmentModal(rideId);
        });
    });

    // Listener para botón Cancelar Reserva Programada
    container.querySelectorAll('.btn-cancel-scheduled').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const rideId = btn.dataset.rideId;
            socket.emit('ride:unassign', {
                rideId,
                reason: 'Cancelada por el despachador (reserva programada)',
                reassignMode: 'cancel'
            });
            showToast('Reserva Cancelada', 'La reserva programada fue cancelada exitosamente.');
        });
    });

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

window.openCancelAssignmentModal = function(rideId) {
    const ride = state.rides.find(r => r.id === rideId);
    if (!ride) return;

    const modal = document.getElementById('cancelAssignmentModal');
    const rideInfoEl = document.getElementById('cancelModalRideInfo');
    const driverInfoEl = document.getElementById('cancelModalDriverInfo');
    const rideIdInput = document.getElementById('cancelModalRideId');
    const manualDriverSelect = document.getElementById('cancelReassignDriverSelect');

    if (rideIdInput) rideIdInput.value = ride.id;
    if (rideInfoEl) rideInfoEl.textContent = `Carrera #${ride.id.slice(0, 8)} • De: ${ride.pickup?.address || 'Origen'} -> A: ${ride.destination?.address || 'Destino'}`;
    
    const driverName = ride.assignedDriver?.name || ride.driver?.name || 'Taxista asignado';
    if (driverInfoEl) driverInfoEl.textContent = `Taxista actual: ${driverName}`;

    // Llenar selector de taxistas alternativos disponibles
    if (manualDriverSelect) {
        let html = '<option value="">-- Seleccionar taxista disponible --</option>';
        state.drivers.forEach(d => {
            html += `<option value="${d.id}">🚕 ${escapeHtml(d.name)} (${d.available ? 'Disponible' : 'Ocupado'})</option>`;
        });
        manualDriverSelect.innerHTML = html;
        manualDriverSelect.style.display = 'none';
    }

    // Resetear opciones del modal
    const autoRadio = document.querySelector('input[name="reassignAction"][value="auto"]');
    if (autoRadio) autoRadio.checked = true;

    const reasonSelect = document.getElementById('cancelReasonSelect');
    if (reasonSelect) reasonSelect.value = 'Accidente o falla mecánica del vehículo';

    const reasonOther = document.getElementById('cancelReasonOther');
    if (reasonOther) {
        reasonOther.value = '';
        reasonOther.style.display = 'none';
    }

    if (modal) {
        modal.style.display = 'flex';
        modal.classList.remove('hidden');
    }
};

function setupCancelModalListeners() {
    const modal = document.getElementById('cancelAssignmentModal');
    const closeBtn = document.getElementById('btnCloseCancelModal');
    const dismissBtn = document.getElementById('btnDismissCancelModal');
    const confirmBtn = document.getElementById('btnConfirmCancelAssignment');
    const reasonSelect = document.getElementById('cancelReasonSelect');
    const reasonOther = document.getElementById('cancelReasonOther');
    const actionRadios = document.querySelectorAll('input[name="reassignAction"]');
    const manualDriverSelect = document.getElementById('cancelReassignDriverSelect');

    const closeModal = () => {
        if (modal) {
            modal.style.display = 'none';
            modal.classList.add('hidden');
        }
    };

    closeBtn?.addEventListener('click', closeModal);
    dismissBtn?.addEventListener('click', closeModal);

    reasonSelect?.addEventListener('change', () => {
        if (reasonSelect.value === 'otro') {
            if (reasonOther) reasonOther.style.display = 'block';
        } else {
            if (reasonOther) reasonOther.style.display = 'none';
        }
    });

    actionRadios.forEach(radio => {
        radio.addEventListener('change', () => {
            if (radio.value === 'manual') {
                if (manualDriverSelect) manualDriverSelect.style.display = 'block';
            } else {
                if (manualDriverSelect) manualDriverSelect.style.display = 'none';
            }
        });
    });

    confirmBtn?.addEventListener('click', () => {
        const rideId = document.getElementById('cancelModalRideId')?.value;
        if (!rideId) return;

        let reason = reasonSelect?.value || 'Cancelado por despachador';
        if (reason === 'otro') {
            reason = reasonOther?.value.trim() || 'Incidencia no especificada';
        }

        let reassignMode = 'auto';
        actionRadios.forEach(r => {
            if (r.checked) reassignMode = r.value;
        });

        const newDriverId = manualDriverSelect?.value || null;

        socket.emit('ride:unassign', {
            rideId,
            reason,
            reassignMode,
            newDriverId
        });

        closeModal();

        const actionText = reassignMode === 'auto' ? 
            'Asignación cancelada. Reasignando automáticamente a la flota activa...' :
            (reassignMode === 'manual' ? 'Asignación cancelada y transferida al nuevo taxista.' : 'Carrera cancelada definitivamente.');
        
        showToast('Incidencia Procesada', actionText);
    });
}

// ============================================
// FASE 4C-4 - EDICIÓN SEGURA DE SERVICIOS
// ============================================
let editInitialSnapshot = null;

function getEditFormData() {
    return {
        customerName: document.getElementById('editCustomerName')?.value?.trim() || '',
        customerPhone: document.getElementById('editCustomerPhone')?.value?.trim() || '',
        pickupAddress: document.getElementById('editPickupAddress')?.value?.trim() || '',
        destAddress: document.getElementById('editDestinationAddress')?.value?.trim() || '',
        passengerCount: document.getElementById('editPassengerCount')?.value || '1',
        vehicleCategory: document.getElementById('editVehicleCategory')?.value || 'standard',
        paymentMethod: document.getElementById('editPaymentMethod')?.value || 'cash',
        fare: document.getElementById('editFare')?.value || '15',
        isManualFare: Boolean(document.getElementById('editIsManualFare')?.checked),
        notes: document.getElementById('editNotes')?.value?.trim() || '',
        scheduledDate: document.getElementById('editScheduledDate')?.value || '',
        scheduledTime: document.getElementById('editScheduledTime')?.value || '',
        dispatchLeadTime: document.getElementById('editDispatchLeadTime')?.value || '15'
    };
}

function openEditRideModal(rideId) {
    const ride = state.rides.find(r => r.id === rideId);
    if (!ride) {
        showToast('Error', 'Carrera no encontrada');
        return;
    }

    const BLOCKED_STATES = ['in_progress', 'completed', 'cancelled', 'expired'];
    if (BLOCKED_STATES.includes(ride.status)) {
        showToast('No Editable', `Los servicios en estado "${ride.status}" no pueden ser editados.`);
        return;
    }

    const modal = document.getElementById('editRideModal');
    if (!modal) return;

    // Poblar campos
    const idInput = document.getElementById('editRideId');
    const versionInput = document.getElementById('editRideVersion');
    const badgeEl = document.getElementById('editRideIdBadge');
    const statusTextEl = document.getElementById('editRideStatusText');

    if (idInput) idInput.value = ride.id;
    if (versionInput) versionInput.value = ride.version || 1;
    if (badgeEl) badgeEl.textContent = `#${ride.id.slice(0, 8)}`;
    if (statusTextEl) statusTextEl.textContent = (ride.status || 'PENDING').toUpperCase();

    const nameInput = document.getElementById('editCustomerName');
    const phoneInput = document.getElementById('editCustomerPhone');
    const pickupInput = document.getElementById('editPickupAddress');
    const destInput = document.getElementById('editDestinationAddress');
    const passengersInput = document.getElementById('editPassengerCount');
    const vehicleInput = document.getElementById('editVehicleCategory');
    const paymentInput = document.getElementById('editPaymentMethod');
    const fareInput = document.getElementById('editFare');
    const isManualInput = document.getElementById('editIsManualFare');
    const notesInput = document.getElementById('editNotes');

    const schedSection = document.getElementById('editScheduledSection');
    const schedDateInput = document.getElementById('editScheduledDate');
    const schedTimeInput = document.getElementById('editScheduledTime');
    const leadTimeInput = document.getElementById('editDispatchLeadTime');

    if (nameInput) nameInput.value = ride.customerName || '';
    if (phoneInput) phoneInput.value = ride.customerPhone || '';
    if (pickupInput) pickupInput.value = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || '');
    if (destInput) destInput.value = typeof ride.destination === 'string' ? ride.destination : (ride.destination?.address || '');
    if (passengersInput) passengersInput.value = ride.passengerCount || '1';
    if (vehicleInput) vehicleInput.value = ride.vehicleCategory || 'standard';
    if (paymentInput) paymentInput.value = ride.paymentMethod || 'cash';
    if (fareInput) fareInput.value = ride.fare || 8.00;
    if (isManualInput) isManualInput.checked = Boolean(ride.isManualFare);
    if (notesInput) notesInput.value = ride.notes || '';

    // Manejo de estado scheduled
    if (ride.status === 'scheduled' && ride.isScheduled) {
        if (schedSection) schedSection.style.display = 'block';
        if (ride.scheduledAt) {
            const dt = new Date(ride.scheduledAt);
            if (!isNaN(dt.getTime())) {
                const year = dt.getFullYear();
                const month = String(dt.getMonth() + 1).padStart(2, '0');
                const day = String(dt.getDate()).padStart(2, '0');
                const hours = String(dt.getHours()).padStart(2, '0');
                const minutes = String(dt.getMinutes()).padStart(2, '0');
                if (schedDateInput) schedDateInput.value = `${year}-${month}-${day}`;
                if (schedTimeInput) schedTimeInput.value = `${hours}:${minutes}`;
            }
        }
        if (leadTimeInput) leadTimeInput.value = ride.dispatchLeadTime || '15';
    } else {
        if (schedSection) schedSection.style.display = 'none';
    }

    // Permisos por estado en UI
    const isOfferedOrAssigned = ['offered', 'assigned'].includes(ride.status);
    const isAcceptedOrArrived = ['accepted', 'arrived_at_pickup'].includes(ride.status);

    if (pickupInput) pickupInput.disabled = isOfferedOrAssigned || isAcceptedOrArrived;
    if (destInput) destInput.disabled = isOfferedOrAssigned || isAcceptedOrArrived;
    if (vehicleInput) vehicleInput.disabled = isOfferedOrAssigned || isAcceptedOrArrived;
    if (fareInput) fareInput.disabled = isOfferedOrAssigned || isAcceptedOrArrived;
    if (isManualInput) isManualInput.disabled = isOfferedOrAssigned || isAcceptedOrArrived;
    if (schedDateInput) schedDateInput.disabled = ride.status !== 'scheduled';
    if (schedTimeInput) schedTimeInput.disabled = ride.status !== 'scheduled';
    if (leadTimeInput) leadTimeInput.disabled = ride.status !== 'scheduled';

    if (passengersInput) passengersInput.disabled = isAcceptedOrArrived;
    if (paymentInput) paymentInput.disabled = isAcceptedOrArrived;

    // Snapshot para detectar cambios sin guardar
    editInitialSnapshot = JSON.stringify(getEditFormData());

    modal.style.display = 'flex';
}

function closeEditModal(force = false) {
    const modal = document.getElementById('editRideModal');
    if (!modal || modal.style.display === 'none') return;

    if (!force && editInitialSnapshot) {
        const currentData = JSON.stringify(getEditFormData());
        if (currentData !== editInitialSnapshot) {
            if (!confirm('Hay cambios sin guardar. ¿Deseas salir sin guardar?')) {
                return;
            }
        }
    }

    modal.style.display = 'none';
    editInitialSnapshot = null;
}

function setupEditModalListeners() {
    const btnClose = document.getElementById('btnCloseEditModal');
    const btnCancel = document.getElementById('btnCancelEdit');
    const form = document.getElementById('editRideForm');

    btnClose?.addEventListener('click', () => closeEditModal());
    btnCancel?.addEventListener('click', () => closeEditModal());

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById('btnSaveEdit');
        if (saveBtn?.disabled) return;

        const rideId = document.getElementById('editRideId')?.value;
        const version = parseInt(document.getElementById('editRideVersion')?.value) || 1;
        const ride = state.rides.find(r => r.id === rideId);
        if (!ride) {
            showToast('Error', 'Carrera no encontrada en estado local');
            return;
        }

        const changes = {};
        const formData = getEditFormData();

        if (formData.customerName !== (ride.customerName || '')) changes.customerName = formData.customerName;
        if (formData.customerPhone !== (ride.customerPhone || '')) changes.customerPhone = formData.customerPhone;
        if (formData.notes !== (ride.notes || '')) changes.notes = formData.notes;
        if (parseInt(formData.passengerCount) !== (ride.passengerCount || 1)) changes.passengerCount = parseInt(formData.passengerCount);
        if (formData.vehicleCategory !== (ride.vehicleCategory || 'standard')) changes.vehicleCategory = formData.vehicleCategory;
        if (formData.paymentMethod !== (ride.paymentMethod || 'cash')) changes.paymentMethod = formData.paymentMethod;

        const currentPickup = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || '');
        if (formData.pickupAddress && formData.pickupAddress !== currentPickup) {
            changes.pickup = formData.pickupAddress;
        }

        const currentDest = typeof ride.destination === 'string' ? ride.destination : (ride.destination?.address || '');
        if (formData.destAddress && formData.destAddress !== currentDest) {
            changes.destination = formData.destAddress;
        }

        if (formData.isManualFare !== Boolean(ride.isManualFare)) {
            changes.isManualFare = formData.isManualFare;
            if (formData.isManualFare) {
                changes.manualFare = parseFloat(formData.fare) || 0;
            }
        } else if (formData.isManualFare && parseFloat(formData.fare) !== ride.fare) {
            changes.manualFare = parseFloat(formData.fare) || 0;
        }

        if (ride.status === 'scheduled' && ride.isScheduled) {
            if (formData.scheduledDate && formData.scheduledTime) {
                const localDt = new Date(`${formData.scheduledDate}T${formData.scheduledTime}`);
                if (!isNaN(localDt.getTime())) {
                    const newIso = localDt.toISOString();
                    if (newIso !== ride.scheduledAt) {
                        changes.scheduledAt = newIso;
                    }
                }
            }
            const lt = parseInt(formData.dispatchLeadTime) || 15;
            if (lt !== (ride.dispatchLeadTime || 15)) {
                changes.dispatchLeadTime = lt;
            }
        }

        if (Object.keys(changes).length === 0) {
            showToast('Sin Cambios', 'No se realizaron modificaciones.');
            closeEditModal(true);
            return;
        }

        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = `<span>Guardando...</span>`;
        }

        const onEditedHandler = (updatedRide) => {
            if (updatedRide.id === rideId) {
                socket.off('ride:edited', onEditedHandler);
                socket.off('error', onErrorHandler);
                if (saveBtn) {
                    saveBtn.disabled = false;
                    saveBtn.innerHTML = `<span>💾 Guardar Cambios</span>`;
                }
                showToast('Servicio Actualizado', 'Los cambios fueron guardados exitosamente.');
                closeEditModal(true);
            }
        };

        const onErrorHandler = (err) => {
            socket.off('ride:edited', onEditedHandler);
            socket.off('error', onErrorHandler);
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = `<span>💾 Guardar Cambios</span>`;
            }
            showToast('Error al Guardar', err?.message || 'No se pudo guardar la edición.');
        };

        socket.once('ride:edited', onEditedHandler);
        socket.once('error', onErrorHandler);

        setTimeout(() => {
            if (saveBtn && saveBtn.disabled) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = `<span>💾 Guardar Cambios</span>`;
            }
        }, 6000);

        socket.emit('ride:edit', {
            rideId,
            version,
            changes
        });
    });
}

if (typeof window !== 'undefined') {
    window.openEditRideModal = openEditRideModal;
    window.closeEditModal = closeEditModal;
}

// ============================================
// FASE 4B - DASHBOARD OPERATIVO Y CONTADORES
// ============================================
function updateStats() {
    const rides = state.rides || [];
    const drivers = state.drivers || [];

    // 1. DASHBOARD DE CARRERAS (Estados reales existentes)
    const pendingCount = rides.filter(r => r.status === 'pending').length;
    const offeredCount = rides.filter(r => r.status === 'offered').length;
    const assignedCount = rides.filter(r => r.status === 'assigned' || r.status === 'accepted' || r.status === 'arrived_at_pickup').length;
    const activeCount = rides.filter(r => r.status === 'in_progress').length;
    const completedCount = rides.filter(r => r.status === 'completed').length;
    const cancelledCount = rides.filter(r => r.status === 'cancelled').length;

    // Desglose de contadores para filtros
    const assignedOnlyCount = rides.filter(r => r.status === 'assigned' || r.status === 'accepted').length;
    const arrivedCount = rides.filter(r => r.status === 'arrived_at_pickup').length;

    // 2. DASHBOARD DE CONDUCTORES (Estado local state.drivers)
    const onlineDrivers = drivers.filter(d => getDriverOperationalStatus(d) !== 'offline');
    const onlineCount = onlineDrivers.length;
    const availableCount = drivers.filter(d => getDriverOperationalStatus(d) === 'available').length;
    const offeredDriversCount = drivers.filter(d => getDriverOperationalStatus(d) === 'offered').length;
    const busyCount = drivers.filter(d => getDriverOperationalStatus(d) === 'busy').length;
    const offlineCount = drivers.filter(d => getDriverOperationalStatus(d) === 'offline').length;

    // 3. ACTUALIZACIÓN DOM - DASHBOARD OPERATIVO
    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(Math.max(0, val));
    };

    // Strip de Carreras
    setText('statPendingRides', pendingCount);
    setText('statOfferedRides', offeredCount);
    setText('statAssignedRides', assignedCount);
    setText('statActiveRides', activeCount);
    setText('statCompletedRides', completedCount);
    setText('statCancelledRides', cancelledCount);

    // Strip de Conductores
    setText('statOnlineDrivers', onlineCount);
    setText('statAvailableDrivers', availableCount);
    setText('statOfferedDrivers', offeredDriversCount);
    setText('statBusyDrivers', busyCount);
    setText('statOfflineDrivers', offlineCount);

    // Compatibilidad retroactiva
    setText('pendingRides', pendingCount);
    setText('activeRides', activeCount);
    setText('totalDrivers', drivers.length);
    setText('availableCount', availableCount);
    setText('pendingCounter', `${pendingCount} pendientes`);

    // 4. ACTUALIZACIÓN DOM - FILTROS OPERATIVOS
    setText('countAll', rides.length);
    setText('countPending', pendingCount);
    setText('countOffered', offeredCount);
    setText('countAssigned', assignedOnlyCount);
    setText('countArrived', arrivedCount);
    setText('countInProgress', activeCount);
    setText('countCompleted', completedCount);
    setText('countCancelled', cancelledCount);

    // 5. INDICADORES DE ATENCIÓN OPERATIVA
    renderAttentionAlerts();
}

function calculateAttentionAlerts() {
    const alerts = [];
    const now = Date.now();
    const rides = state.rides || [];
    const drivers = state.drivers || [];

    // A. Carreras pendientes sin conductor asignado
    const unassignedPending = rides.filter(r => r.status === 'pending' && !r.assignedDriver && !r.driverId);
    if (unassignedPending.length > 0) {
        alerts.push({
            type: 'warning',
            message: `${unassignedPending.length} carrera${unassignedPending.length > 1 ? 's' : ''} pendiente${unassignedPending.length > 1 ? 's' : ''} sin conductor`,
            filter: 'pending'
        });
    }

    // B. Carreras ofrecidas esperando aceptación
    const offeredAwaiting = rides.filter(r => r.status === 'offered');
    if (offeredAwaiting.length > 0) {
        alerts.push({
            type: 'info',
            message: `${offeredAwaiting.length} carrera${offeredAwaiting.length > 1 ? 's' : ''} en proceso de oferta`,
            filter: 'offered'
        });
    }

    // C. Carreras reasignadas
    const reassignedRides = rides.filter(r => (r.rejectedDrivers && r.rejectedDrivers.length > 0) || r.status === 'reassigned');
    if (reassignedRides.length > 0) {
        alerts.push({
            type: 'warning',
            message: `${reassignedRides.length} carrera${reassignedRides.length > 1 ? 's' : ''} reasignada${reassignedRides.length > 1 ? 's' : ''}`,
            filter: 'all'
        });
    }

    // D. Conductores con GPS obsoleto (>30s sin actualización)
    const staleGpsDrivers = drivers.filter(d => {
        const isOnline = d.isOnline || d.status !== 'offline';
        if (!isOnline) return false;
        const lastLoc = d.lastLocationAt || (d.lastUpdate ? new Date(d.lastUpdate).getTime() : 0);
        return (now - lastLoc) > 30000;
    });
    if (staleGpsDrivers.length > 0) {
        alerts.push({
            type: 'danger',
            message: `${staleGpsDrivers.length} conductor${staleGpsDrivers.length > 1 ? 'es' : ''} con ⚠️ GPS sin actualizar (>30s)`,
            driverId: staleGpsDrivers[0].id || staleGpsDrivers[0].driverId
        });
    }

    // E. Conductores online sin señal GPS válida
    const noGpsDrivers = drivers.filter(d => {
        const isOnline = d.isOnline || d.status !== 'offline';
        if (!isOnline) return false;
        return !d.location || typeof d.location.lat !== 'number' || (d.location.lat === 0 && d.location.lng === 0);
    });
    if (noGpsDrivers.length > 0) {
        alerts.push({
            type: 'warning',
            message: `${noGpsDrivers.length} conductor${noGpsDrivers.length > 1 ? 'es' : ''} online sin señal GPS`,
            driverId: noGpsDrivers[0].id || noGpsDrivers[0].driverId
        });
    }

    return alerts;
}

function renderAttentionAlerts() {
    const banner = document.getElementById('attentionAlertsBar');
    if (!banner) return;

    const alerts = calculateAttentionAlerts();
    if (alerts.length === 0) {
        banner.innerHTML = `
            <div style="display:inline-flex; align-items:center; gap:8px; font-size:11px; color:#10b981; padding:4px 12px; background:rgba(6, 78, 59, 0.6); border:1px solid rgba(5, 150, 105, 0.4); border-radius:20px; backdrop-filter:blur(8px);">
                <span>🟢</span>
                <span>Operación en orden: Red de despacho activa y al día.</span>
            </div>
        `;
        return;
    }

    const alertsHtml = alerts.map(a => {
        const bg = a.type === 'danger' ? 'rgba(127, 29, 29, 0.75)' : (a.type === 'warning' ? 'rgba(120, 53, 15, 0.75)' : 'rgba(30, 58, 138, 0.75)');
        const border = a.type === 'danger' ? '#dc2626' : (a.type === 'warning' ? '#d97706' : '#2563eb');
        const text = a.type === 'danger' ? '#fca5a5' : (a.type === 'warning' ? '#fde68a' : '#bfdbfe');
        const clickHandler = a.filter ? `onclick="window.applyJobFilter('${a.filter}')"` : (a.driverId ? `onclick="window.focusDriver('${a.driverId}')"` : '');

        return `
            <div class="attention-chip" ${clickHandler} style="cursor:pointer; display:inline-flex; align-items:center; gap:6px; font-size:11px; font-weight:600; color:${text}; background:${bg}; border:1px solid ${border}; padding:4px 10px; border-radius:20px; backdrop-filter:blur(8px); margin-right:6px; margin-bottom:4px; transition:transform 0.15s;" onmouseover="this.style.transform='scale(1.03)'" onmouseout="this.style.transform='scale(1)'">
                <span>⚠️</span>
                <span>${escapeHtml(a.message)}</span>
            </div>
        `;
    }).join('');

    banner.innerHTML = `<div style="display:flex; flex-wrap:wrap; align-items:center;">${alertsHtml}</div>`;
}

window.applyJobFilter = function(filterName) {
    state.currentFilter = filterName;
    document.querySelectorAll('.filter-chip').forEach(btn => {
        if (btn.dataset.filter === filterName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    renderJobsList();
};

// ============================================
// EVENT LISTENERS DEL DESPACHO
// ============================================
// ============================================
// EVENT LISTENERS DEL DESPACHO & FORMULARIO AVANZADO
// ============================================
function setupEventListeners() {
    // 1. Selector de Modo: Inmediato vs Programado
    const btnModeImmediate = document.getElementById('btnModeImmediate');
    const btnModeScheduled = document.getElementById('btnModeScheduled');
    const serviceModeInput = document.getElementById('serviceMode');
    const scheduledFields = document.getElementById('scheduledFieldsContainer');
    const scheduledDateInput = document.getElementById('scheduledDate');
    const scheduledTimeInput = document.getElementById('scheduledTime');
    const dispatchLeadTimeSelect = document.getElementById('dispatchLeadTime');

    const updateServiceMode = (mode) => {
        if (!serviceModeInput) return;
        serviceModeInput.value = mode;

        if (mode === 'scheduled') {
            btnModeScheduled?.classList.add('active');
            if (btnModeScheduled) {
                btnModeScheduled.style.background = '#0284c7';
                btnModeScheduled.style.color = '#ffffff';
            }
            btnModeImmediate?.classList.remove('active');
            if (btnModeImmediate) {
                btnModeImmediate.style.background = 'transparent';
                btnModeImmediate.style.color = '#a1a1aa';
            }
            if (scheduledFields) scheduledFields.style.display = 'block';

            // Autocompletar fecha de hoy y hora + 30 minutos si están vacíos
            if (scheduledDateInput && !scheduledDateInput.value) {
                const now = new Date();
                scheduledDateInput.value = now.toISOString().split('T')[0];
                scheduledDateInput.min = now.toISOString().split('T')[0];
            }
            if (scheduledTimeInput && !scheduledTimeInput.value) {
                const future = new Date(Date.now() + 30 * 60 * 1000);
                const hh = String(future.getHours()).padStart(2, '0');
                const mm = String(future.getMinutes()).padStart(2, '0');
                scheduledTimeInput.value = `${hh}:${mm}`;
            }
        } else {
            btnModeImmediate?.classList.add('active');
            if (btnModeImmediate) {
                btnModeImmediate.style.background = '#2563eb';
                btnModeImmediate.style.color = '#ffffff';
            }
            btnModeScheduled?.classList.remove('active');
            if (btnModeScheduled) {
                btnModeScheduled.style.background = 'transparent';
                btnModeScheduled.style.color = '#a1a1aa';
            }
            if (scheduledFields) scheduledFields.style.display = 'none';
        }

        updateLiveSummary();
    };

    btnModeImmediate?.addEventListener('click', () => updateServiceMode('immediate'));
    btnModeScheduled?.addEventListener('click', () => updateServiceMode('scheduled'));

    // 2. Control de Tarifa: Calculada vs Manual
    const fareTypeCalculated = document.getElementById('fareTypeCalculated');
    const fareTypeManual = document.getElementById('fareTypeManual');
    const manualFareContainer = document.getElementById('manualFareContainer');
    const manualFareInput = document.getElementById('manualFareInput');

    const updateFareMode = () => {
        const isManual = fareTypeManual?.checked;
        if (manualFareContainer) {
            manualFareContainer.style.display = isManual ? 'block' : 'none';
        }
        updateLiveSummary();
    };

    fareTypeCalculated?.addEventListener('change', updateFareMode);
    fareTypeManual?.addEventListener('change', updateFareMode);
    manualFareInput?.addEventListener('input', updateLiveSummary);

    // 3. Actualizador de Resumen en Vivo
    function updateLiveSummary() {
        const mode = serviceModeInput?.value || 'immediate';
        const isScheduled = mode === 'scheduled';
        const isManual = fareTypeManual?.checked;

        // Tipo
        const typeEl = document.getElementById('summaryServiceType');
        if (typeEl) {
            typeEl.innerHTML = isScheduled ? '📅 SERVICIO PROGRAMADO' : '⚡ SERVICIO INMEDIATO';
            typeEl.style.color = isScheduled ? '#38bdf8' : '#60a5fa';
        }

        // Fila Programación
        const schedRow = document.getElementById('summaryScheduleRow');
        const pickupTimeEl = document.getElementById('summaryPickupTime');
        const dispatchTimeEl = document.getElementById('summaryDispatchTime');

        if (schedRow && pickupTimeEl && dispatchTimeEl) {
            if (isScheduled && scheduledDateInput?.value && scheduledTimeInput?.value) {
                schedRow.style.display = 'block';
                const localStr = `${scheduledDateInput.value}T${scheduledTimeInput.value}`;
                const dt = new Date(localStr);
                const lead = parseInt(dispatchLeadTimeSelect?.value || '15');
                const dispatchDt = new Date(dt.getTime() - lead * 60 * 1000);

                pickupTimeEl.textContent = !isNaN(dt.getTime()) ? `${scheduledDateInput.value} ${scheduledTimeInput.value}` : '--:--';
                dispatchTimeEl.textContent = !isNaN(dispatchDt.getTime()) ? `${String(dispatchDt.getHours()).padStart(2, '0')}:${String(dispatchDt.getMinutes()).padStart(2, '0')} (~${lead} min antes)` : '--:--';
            } else {
                schedRow.style.display = 'none';
            }
        }

        // Tarifa
        const fareEl = document.getElementById('summaryFare');
        const submitBtn = document.getElementById('btnSubmitJob') || document.querySelector('.btn-create-job');
        let currentFare = parseFloat(submitBtn?.dataset?.fare || '8.00');

        if (isManual && manualFareInput?.value && !isNaN(parseFloat(manualFareInput.value))) {
            currentFare = parseFloat(manualFareInput.value);
        }

        if (fareEl) {
            fareEl.textContent = `$${currentFare.toFixed(2)}`;
        }

        // Pasajero
        const passEl = document.getElementById('summaryPassenger');
        const cName = document.getElementById('customerName')?.value?.trim() || 'Cliente en Espera';
        const cPhone = document.getElementById('customerPhone')?.value?.trim();
        if (passEl) {
            passEl.textContent = cPhone ? `${cName} (${cPhone})` : cName;
        }

        // Ruta
        const routeEl = document.getElementById('summaryRoute');
        const pAddr = document.getElementById('pickupAddress')?.value?.trim() || 'Origen';
        const dAddr = document.getElementById('destinationAddress')?.value?.trim() || 'Destino';
        const dist = submitBtn?.dataset?.distance || '5.0';
        const dur = submitBtn?.dataset?.duration || '15';
        if (routeEl) {
            routeEl.textContent = `${pAddr} ➔ ${dAddr} (~${dist} km • ~${dur} min)`;
        }

        // Detalles
        const vehicleEl = document.getElementById('summaryVehicle');
        const passengersEl = document.getElementById('summaryPassengers');
        const paymentEl = document.getElementById('summaryPayment');

        const vSel = document.getElementById('vehicleCategory');
        const pCount = document.getElementById('passengerCount')?.value || '1';
        const paySel = document.getElementById('paymentMethod');

        if (vehicleEl && vSel) vehicleEl.textContent = vSel.options[vSel.selectedIndex]?.text || 'Standard';
        if (passengersEl) passengersEl.textContent = `${pCount} Pasajero${pCount > 1 ? 's' : ''}`;
        if (paymentEl && paySel) paymentEl.textContent = paySel.options[paySel.selectedIndex]?.text || 'Efectivo';
    }

    // Listeners para actualizar resumen en vivo
    ['customerName', 'customerPhone', 'pickupAddress', 'destinationAddress', 'scheduledDate', 'scheduledTime', 'passengerCount'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', updateLiveSummary);
    });
    ['dispatchLeadTime', 'vehicleCategory', 'paymentMethod'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', updateLiveSummary);
    });

    // Prevenir envío accidental con Enter en campos de cliente
    document.getElementById('customerName')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('customerPhone')?.focus();
        }
    });

    document.getElementById('customerPhone')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('pickupAddress')?.focus();
        }
    });

    // 4. Envío y Validación del Formulario de Creación
    const handleJobSubmit = async (e) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }

        const btn = document.getElementById('btnSubmitJob') || document.querySelector('.btn-create-job');
        if (btn?.disabled) return; // Protección contra doble click

        const customerName = document.getElementById('customerName')?.value?.trim() || '';
        const customerPhone = document.getElementById('customerPhone')?.value?.trim() || '';
        const pickupInput = document.getElementById('pickupAddress');
        const destInput = document.getElementById('destinationAddress');
        const pickupAddress = pickupInput?.value?.trim() || '';
        const destAddress = destInput?.value?.trim() || '';
        const notes = document.getElementById('notes')?.value?.trim() || '';
        const assignedDriverId = document.getElementById('assignedDriverSelect')?.value || null;

        // Gatekeeper: validar aprobación del conductor antes de asignar
        if (assignedDriverId) {
            const targetDriver = state.drivers.find(d => d.id === assignedDriverId || d.driverId === assignedDriverId);
            if (targetDriver) {
                const isApproved = (targetDriver.approvalStatus || targetDriver.verificationStatus || targetDriver.status) === 'approved';
                if (!isApproved) {
                    const st = (targetDriver.approvalStatus || targetDriver.status || 'pending').toUpperCase();
                    alert(`Este conductor no está aprobado para operar.\nEstado actual: ${st}`);
                    showToast('Conductor No Aprobado', `Este conductor no está aprobado para operar. Estado actual: ${st}`);
                    return;
                }
            }
        }

        const mode = serviceModeInput?.value || 'immediate';
        const isScheduled = mode === 'scheduled';

        // Validar direcciones
        if (!pickupAddress || !destAddress) {
            showToast('Direcciones Requeridas', 'Por favor ingresa punto de recogida y destino');
            return;
        }

        // Validar programación si es modo programado
        let scheduledAtIso = null;
        let leadTimeMinutes = 15;

        if (isScheduled) {
            const sDate = scheduledDateInput?.value;
            const sTime = scheduledTimeInput?.value;

            if (!sDate) {
                showToast('Fecha Requerida', 'Por favor selecciona la fecha de recogida');
                scheduledDateInput?.focus();
                return;
            }

            if (!sTime) {
                showToast('Hora Requerida', 'Por favor selecciona la hora de recogida');
                scheduledTimeInput?.focus();
                return;
            }

            const localDateTime = new Date(`${sDate}T${sTime}`);
            if (isNaN(localDateTime.getTime())) {
                showToast('Fecha Inválida', 'La fecha u hora seleccionada no es válida');
                return;
            }

            const now = Date.now();
            if (localDateTime.getTime() <= now) {
                showToast('Fecha en el Pasado', 'La hora de recogida no puede ser en el pasado');
                return;
            }

            const diffMinutes = (localDateTime.getTime() - now) / (60 * 1000);
            if (diffMinutes < 10) {
                showToast('Anticipación Insuficiente', 'El servicio programado debe tener al menos 10 minutos de anticipación');
                return;
            }

            scheduledAtIso = localDateTime.toISOString();
            leadTimeMinutes = parseInt(dispatchLeadTimeSelect?.value || '15') || 15;
        }

        // Validar pasajeros
        const passengerCount = parseInt(document.getElementById('passengerCount')?.value || '1') || 1;
        if (passengerCount < 1 || passengerCount > 8) {
            showToast('Pasajeros Inválido', 'La cantidad de pasajeros debe estar entre 1 y 8');
            return;
        }

        // Validar categoría y método de pago
        const vehicleCategory = document.getElementById('vehicleCategory')?.value || 'standard';
        const paymentMethod = document.getElementById('paymentMethod')?.value || 'cash';

        // Validar tarifa
        const isManualFare = Boolean(fareTypeManual?.checked);
        let finalFare = parseFloat(btn?.dataset?.fare || '8.00');
        let manualFareVal = null;

        if (isManualFare) {
            const mVal = parseFloat(manualFareInput?.value);
            if (isNaN(mVal) || mVal < 0) {
                showToast('Tarifa Inválida', 'Por favor ingresa un monto válido y no negativo para la tarifa manual');
                manualFareInput?.focus();
                return;
            }
            finalFare = mVal;
            manualFareVal = mVal;
        }

        const distance = parseFloat(btn?.dataset?.distance || '5.0');
        const duration = parseInt(btn?.dataset?.duration || '15');
        const pLat = parseFloat(pickupInput?.dataset?.lat || '0');
        const pLng = parseFloat(pickupInput?.dataset?.lng || '0');
        const dLat = parseFloat(destInput?.dataset?.lat || '0');
        const dLng = parseFloat(destInput?.dataset?.lng || '0');

        const clientNameFinal = customerName || 'Cliente en Espera';
        const clientPhoneFinal = customerPhone || '';

        // Bloquear botón contra doble click
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span>⏳ Procesando servicio...</span>`;
        }

        const payload = {
            customerName: clientNameFinal,
            customerPhone: clientPhoneFinal,
            pickup: { address: pickupAddress, lat: pLat, lng: pLng },
            destination: { address: destAddress, lat: dLat, lng: dLng },
            assignedDriverId: assignedDriverId || null,
            fare: finalFare,
            isManualFare,
            manualFare: manualFareVal,
            passengerCount,
            vehicleCategory,
            paymentMethod,
            distance,
            duration,
            notes,
            isScheduled,
            scheduledAt: scheduledAtIso,
            dispatchLeadTime: isScheduled ? leadTimeMinutes : 0
        };

        // Escuchar confirmación o error del backend
        const onCreatedHandler = (createdRide) => {
            socket.off('ride:created', onCreatedHandler);
            socket.off('error', onErrorHandler);

            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<span>✓ ¡Servicio Creado!</span><i data-lucide="check"></i>`;
                setTimeout(() => {
                    btn.innerHTML = `<span>Crear Servicio</span><i data-lucide="arrow-right"></i>`;
                    if (typeof lucide !== 'undefined') lucide.createIcons();
                }, 2500);
            }

            // Limpiar campos principales
            if (pickupInput) pickupInput.value = '';
            if (destInput) destInput.value = '';
            document.getElementById('notes').value = '';
            showToast('Servicio Creado', isScheduled ? '📅 Reserva programada guardada exitosamente.' : '⚡ Servicio creado y emitido.');
            updateLiveSummary();
        };

        const onErrorHandler = (err) => {
            socket.off('ride:created', onCreatedHandler);
            socket.off('error', onErrorHandler);

            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<span>Crear Servicio</span><i data-lucide="arrow-right"></i>`;
                if (typeof lucide !== 'undefined') lucide.createIcons();
            }

            showToast('Error', err?.message || 'No se pudo crear el servicio.');
        };

        socket.once('ride:created', onCreatedHandler);
        socket.once('error', onErrorHandler);

        // Timeout de seguridad para desbloquear el botón si no responde el servidor en 6s
        setTimeout(() => {
            if (btn && btn.disabled) {
                btn.disabled = false;
                btn.innerHTML = `<span>Crear Servicio</span><i data-lucide="arrow-right"></i>`;
                if (typeof lucide !== 'undefined') lucide.createIcons();
            }
        }, 6000);

        // Emitir al servidor
        socket.emit('ride:create', payload);
    };

    const submitBtn = document.getElementById('btnSubmitJob') || document.querySelector('.btn-create-job');
    if (submitBtn) {
        submitBtn.addEventListener('click', handleJobSubmit);
    }

    const jobForm = document.getElementById('newJobForm');
    if (jobForm) {
        jobForm.addEventListener('submit', handleJobSubmit);
    }

    // Inicializar resumen en vivo
    updateLiveSummary();

    // 5. Filtros de carreras
    document.querySelectorAll('.filter-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            window.applyJobFilter(chip.dataset.filter || 'all');
        });
    });

    // 6. Búsqueda de Servicios en Tiempo Real (FASE 4C-3)
    const searchInput = document.getElementById('jobSearchInput');
    const searchClearBtn = document.getElementById('btnSearchClear');

    if (searchInput) {
        let searchDebounce = null;
        searchInput.addEventListener('input', (e) => {
            const val = e.target.value;
            if (searchClearBtn) {
                searchClearBtn.style.display = val.trim() ? 'flex' : 'none';
            }
            clearTimeout(searchDebounce);
            searchDebounce = setTimeout(() => {
                state.searchQuery = val.trim();
                renderJobsList();
            }, 60);
        });

        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                searchInput.value = '';
                if (searchClearBtn) searchClearBtn.style.display = 'none';
                state.searchQuery = '';
                renderJobsList();
            }
        });
    }

    if (searchClearBtn) {
        searchClearBtn.addEventListener('click', () => {
            if (searchInput) {
                searchInput.value = '';
                searchClearBtn.style.display = 'none';
                searchInput.focus();
            }
            state.searchQuery = '';
            renderJobsList();
        });
    }

    // 7. Controles del mapa
    const centerBtn = document.getElementById('centerMap');
    if (centerBtn) {
        centerBtn.addEventListener('click', () => {
            if (state.drivers.length > 0 && state.drivers[0].location) {
                state.map.panTo(state.drivers[0].location);
                state.map.setZoom(14);
            } else if (state.map) {
                state.map.panTo({ lat: 40.7128, lng: -74.0060 });
                state.map.setZoom(12);
            }
        });
    }

    const trafficBtn = document.getElementById('toggleTraffic');
    if (trafficBtn) {
        trafficBtn.addEventListener('click', () => {
            if (!state.trafficLayer) {
                state.trafficLayer = new google.maps.TrafficLayer();
                state.trafficLayer.setMap(state.map);
                trafficBtn.classList.add('active');
            } else {
                state.trafficLayer.setMap(null);
                state.trafficLayer = null;
                trafficBtn.classList.remove('active');
            }
        });
    }
}

// UI & Utils
function startClock() {
    function update() {
        const timeEl = document.getElementById('currentTime');
        if (timeEl) {
            timeEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
    }
    update();
    setInterval(update, 1000);
}

function updateConnectionStatus(state_override) {
    const statusEl = document.getElementById('connectionStatus');
    if (!statusEl) return;
    const dot = statusEl.querySelector('.status-dot');
    const text = statusEl.querySelector('span');
    if (dot && text) {
        const s = state_override || (state.connected ? 'connected' : 'disconnected');
        if (s === 'connected') {
            dot.style.background = '#10b981';
            dot.style.animation = '';
            text.textContent = 'Sistema Online';
        } else if (s === 'reconnecting') {
            dot.style.background = '#f59e0b';
            dot.style.animation = 'pulse 1s infinite';
            text.textContent = 'Reconectando...';
        } else {
            dot.style.background = '#ef4444';
            dot.style.animation = '';
            text.textContent = 'Desconectado';
        }
    }
}

function showToast(title, message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `
        <div class="toast-content">
            <div class="toast-text">
                <div class="toast-title">${escapeHtml(title)}</div>
                <div class="toast-message">${escapeHtml(message)}</div>
            </div>
        </div>`;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4500);
}

function getInitials(name) { return name ? name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) : 'TX'; }
function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text || ''; return div.innerHTML; }

// ============================================
// GESTIÓN DE VISTAS: DESPACHO / CONDUCTORES / CLIENTES
// ============================================
let adminDriversData = [];
let adminDriversFilter = 'all';
let adminClientsData = [];
let currentInspectedDriver = null;
let currentInspectedClient = null;

const VERIFICATION_META = {
    pending: { label: 'PENDIENTE', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.15)', border: '#f59e0b' },
    under_review: { label: 'EN REVISIÓN', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.15)', border: '#38bdf8' },
    missing_docs: { label: 'DOCS FALTANTES', color: '#fb923c', bg: 'rgba(251, 146, 60, 0.15)', border: '#fb923c' },
    approved: { label: 'APROBADO', color: '#10b981', bg: 'rgba(16, 185, 129, 0.15)', border: '#10b981' },
    rejected: { label: 'RECHAZADO', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.15)', border: '#ef4444' },
    suspended: { label: 'SUSPENDIDO', color: '#f97316', bg: 'rgba(249, 115, 22, 0.15)', border: '#f97316' },
    blocked: { label: 'BLOQUEADO', color: '#b91c1c', bg: 'rgba(185, 28, 28, 0.15)', border: '#b91c1c' }
};

export function setupViewsNavigation() {
    const navBtnDispatch = document.getElementById('navBtnDispatch');
    const navBtnDrivers = document.getElementById('navBtnDrivers');
    const navBtnClients = document.getElementById('navBtnClients');
    const navBtnReports = document.getElementById('navBtnReports');
    const navBtnConfig = document.getElementById('navBtnConfig');
    const navBtnUsers = document.getElementById('navBtnUsers');

    const viewDispatch = document.getElementById('viewDispatch');
    const viewDrivers = document.getElementById('viewDrivers');
    const viewClients = document.getElementById('viewClients');
    const viewReports = document.getElementById('viewReports');
    const viewConfig = document.getElementById('viewConfig');
    const viewUsers = document.getElementById('viewUsers');

    window.switchView = function(viewName) {
        [navBtnDispatch, navBtnDrivers, navBtnClients, navBtnReports, navBtnConfig, navBtnUsers].forEach(btn => {
            if (!btn) return;
            if (btn.dataset.view === viewName) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });

        if (viewDispatch) viewDispatch.style.display = (viewName === 'dispatch') ? 'grid' : 'none';
        if (viewDrivers) viewDrivers.style.display = (viewName === 'drivers') ? 'block' : 'none';
        if (viewClients) viewClients.style.display = (viewName === 'clients') ? 'block' : 'none';
        if (viewReports) viewReports.style.display = (viewName === 'reports') ? 'block' : 'none';
        if (viewConfig) viewConfig.style.display = (viewName === 'config') ? 'block' : 'none';
        if (viewUsers) viewUsers.style.display = (viewName === 'users') ? 'block' : 'none';

        if (viewName === 'drivers') {
            fetchAndRenderAdminDrivers();
        } else if (viewName === 'clients') {
            fetchAndRenderAdminClients();
        } else if (viewName === 'reports') {
            fetchAndRenderReportsData();
        } else if (viewName === 'config') {
            fetchAndRenderAdminConfig();
        } else if (viewName === 'users') {
            fetchAndRenderAdminUsers();
        }
    };

    navBtnDispatch?.addEventListener('click', () => window.switchView('dispatch'));
    navBtnDrivers?.addEventListener('click', () => window.switchView('drivers'));
    navBtnClients?.addEventListener('click', () => window.switchView('clients'));
    navBtnReports?.addEventListener('click', () => window.switchView('reports'));
    navBtnConfig?.addEventListener('click', () => window.switchView('config'));
    navBtnUsers?.addEventListener('click', () => window.switchView('users'));

    // Filtros de pestañas de conductores
    document.querySelectorAll('.driver-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.driver-tab-btn').forEach(b => {
                b.classList.remove('active');
                b.style.background = '#1e293b';
                b.style.color = '#94a3b8';
            });
            btn.classList.add('active');
            btn.style.background = '#2563eb';
            btn.style.color = '#ffffff';

            adminDriversFilter = btn.dataset.status || 'all';
            filterAndRenderAdminDrivers();
        });
    });

    // Búsqueda en tabla de conductores
    const driverSearchInput = document.getElementById('driverSearchInput');
    driverSearchInput?.addEventListener('input', () => {
        filterAndRenderAdminDrivers();
    });

    // Botón actualizar conductores
    document.getElementById('btnRefreshDrivers')?.addEventListener('click', () => {
        fetchAndRenderAdminDrivers();
    });

    // Filtros combinables de marca y color (Fase 4)
    const driverFilterBrand = document.getElementById('driverFilterBrand');
    const driverFilterColor = document.getElementById('driverFilterColor');
    driverFilterBrand?.addEventListener('change', () => filterAndRenderAdminDrivers());
    driverFilterColor?.addEventListener('change', () => filterAndRenderAdminDrivers());

    // Filtros y búsqueda de clientes
    const clientSearchInput = document.getElementById('clientSearchInput');
    const clientStatusFilter = document.getElementById('clientStatusFilter');
    clientSearchInput?.addEventListener('input', () => filterAndRenderAdminClients());
    clientStatusFilter?.addEventListener('change', () => filterAndRenderAdminClients());
    document.getElementById('btnRefreshClients')?.addEventListener('click', () => fetchAndRenderAdminClients());
}

// ============================================
// CONDUCTORES ADMINISTRATIVOS (CENTRAL)
// ============================================
export async function fetchAndRenderAdminDrivers() {
    try {
        const [driversRes, alertsRes] = await Promise.all([
            authFetch('/api/admin/drivers'),
            authFetch('/api/admin/alerts').catch(() => null)
        ]);

        if (!driversRes.ok) throw new Error('Error al consultar conductores');
        const data = await driversRes.json();
        const apiList = Array.isArray(data) ? data : (data.drivers || []);
        adminDriversData = mergeFirestoreDriversIntoAdmin(apiList);

        let alertsData = null;
        if (alertsRes && alertsRes.ok) {
            alertsData = await alertsRes.json().catch(() => null);
        }

        // Actualizar KPIs de conductores y alertas (Fase 9)
        updateDriversKpis(adminDriversData, alertsData);

        // Renderizar sección de Acciones Pendientes y Alertas Prioritarias (Fase 13)
        renderPendingActionsSection(alertsData, adminDriversData);

        // Filtrar y renderizar filas
        filterAndRenderAdminDrivers();
    } catch (err) {
        console.warn('Error fetching admin drivers:', err);
        if (state.firestoreDrivers.length > 0) {
            adminDriversData = mergeFirestoreDriversIntoAdmin(adminDriversData);
            updateDriversKpis(adminDriversData);
            filterAndRenderAdminDrivers();
        }
    }
}

function renderPendingActionsSection(alerts, drivers = []) {
    const section = document.getElementById('pendingActionsSection');
    const list = document.getElementById('pendingActionsList');
    const badge = document.getElementById('pendingActionsCountBadge');
    if (!section || !list) return;

    const actionItems = [];

    // 1. Posibles vehículos duplicados
    const duplicateVehicles = alerts?.duplicateVehicles || drivers.filter(d => d.possibleDuplicateVehicle);
    duplicateVehicles.forEach(item => {
        actionItems.push({
            type: 'duplicate_vehicle',
            tag: 'VEHÍCULO DUPLICADO',
            tagBg: 'rgba(239, 68, 68, 0.2)',
            tagColor: '#ef4444',
            driverId: item.driverId || item.id,
            title: item.name || 'Conductor',
            description: item.alert?.reason || 'Posible coincidencia de placa o VIN con otro conductor',
            icon: 'alert-triangle'
        });
    });

    // 2. Documentos vencidos
    (alerts?.expiredDocs || []).forEach(item => {
        actionItems.push({
            type: 'doc_expired',
            tag: 'DOC VENCIDO',
            tagBg: 'rgba(239, 68, 68, 0.2)',
            tagColor: '#ef4444',
            driverId: item.driverId,
            title: item.driverName || 'Conductor',
            description: `Documento expirado (${item.docType}): Venció el ${item.expiryDate ? item.expiryDate.split('T')[0] : ''}`,
            icon: 'file-x'
        });
    });

    // 3. Documentos por vencer (<30 días)
    (alerts?.expiringSoonDocs || []).forEach(item => {
        actionItems.push({
            type: 'doc_expiring',
            tag: 'POR VENCER',
            tagBg: 'rgba(245, 158, 11, 0.2)',
            tagColor: '#f59e0b',
            driverId: item.driverId,
            title: item.driverName || 'Conductor',
            description: `${item.docType} vence en ${item.daysRemaining} días (${item.expiryDate ? item.expiryDate.split('T')[0] : ''})`,
            icon: 'clock'
        });
    });

    // 4. Documentación faltante
    (alerts?.missingDocsDrivers || []).forEach(item => {
        actionItems.push({
            type: 'missing_docs',
            tag: 'DOC FALTANTE',
            tagBg: 'rgba(245, 158, 11, 0.2)',
            tagColor: '#f59e0b',
            driverId: item.id || item.driverId,
            title: item.name || 'Conductor',
            description: item.observations || 'Documentación incompleta requerida para operar',
            icon: 'file-warning'
        });
    });

    // 5. Conductores pendientes de revisión
    (alerts?.pendingReviewDrivers || []).forEach(item => {
        actionItems.push({
            type: 'pending_review',
            tag: 'REVISIÓN PENDIENTE',
            tagBg: 'rgba(56, 189, 248, 0.2)',
            tagColor: '#38bdf8',
            driverId: item.id || item.driverId,
            title: item.name || 'Conductor',
            description: 'Expediente listo para inspección y validación de requisitos',
            icon: 'user-check'
        });
    });

    // 6. Conductores suspendidos
    (alerts?.suspendedDrivers || []).forEach(item => {
        actionItems.push({
            type: 'suspended',
            tag: 'SUSPENDIDO',
            tagBg: 'rgba(239, 68, 68, 0.2)',
            tagColor: '#ef4444',
            driverId: item.driverId || item.id,
            title: item.name || 'Conductor',
            description: item.observations ? `Motivo: ${item.observations}` : 'Conductor temporalmente suspendido de operar',
            icon: 'pause-circle'
        });
    });

    // 7. Conductores bloqueados
    (alerts?.blockedDrivers || []).forEach(item => {
        actionItems.push({
            type: 'blocked',
            tag: 'BLOQUEADO',
            tagBg: 'rgba(239, 68, 68, 0.3)',
            tagColor: '#ef4444',
            driverId: item.driverId || item.id,
            title: item.name || 'Conductor',
            description: item.observations ? `Motivo: ${item.observations}` : 'Acceso bloqueado por administración',
            icon: 'shield-off'
        });
    });

    // 8. Cambios recientes de información crítica
    (alerts?.criticalChanges || []).slice(0, 5).forEach(item => {
        actionItems.push({
            type: 'critical_change',
            tag: 'CAMBIO CRÍTICO',
            tagBg: 'rgba(168, 85, 247, 0.2)',
            tagColor: '#c084fc',
            driverId: item.targetId,
            title: item.targetName || 'Conductor',
            description: item.observations || 'Datos sensibles o críticos modificados recientemente',
            icon: 'edit-3'
        });
    });

    if (badge) {
        badge.textContent = `${actionItems.length} alerta${actionItems.length === 1 ? '' : 's'}`;
    }

    if (actionItems.length === 0) {
        section.style.display = 'none';
        list.innerHTML = '';
        return;
    }

    section.style.display = 'block';
    list.innerHTML = actionItems.map(item => `
        <div style="background:#0f172a; border:1px solid #1e293b; border-radius:10px; padding:12px 14px; display:flex; flex-direction:column; justify-content:space-between; gap:10px; transition:border-color 0.2s;" onmouseover="this.style.borderColor='#334155'" onmouseout="this.style.borderColor='#1e293b'">
            <div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                    <span style="background:${item.tagBg}; color:${item.tagColor}; font-size:10px; font-weight:800; padding:2px 6px; border-radius:4px; letter-spacing:0.4px;">${item.tag}</span>
                    <span style="color:#64748b; font-size:11px;">#${String(item.driverId || '').slice(-6)}</span>
                </div>
                <div style="font-size:13px; font-weight:700; color:#f8fafc; margin-bottom:4px;">${escapeHtml(item.title)}</div>
                <div style="font-size:11px; color:#94a3b8; line-height:1.4;">${escapeHtml(item.description)}</div>
            </div>
            <button type="button" class="btn-open-dossier" data-driver-id="${item.driverId}" style="background:#1e293b; border:1px solid #334155; color:#f8fafc; padding:6px 10px; border-radius:6px; font-size:11px; font-weight:600; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; transition:background 0.2s;" onmouseover="this.style.background='#2563eb'; this.style.borderColor='#2563eb'" onmouseout="this.style.background='#1e293b'; this.style.borderColor='#334155'">
                <i data-lucide="external-link" style="width:13px; height:13px;"></i>
                <span>Abrir Expediente</span>
            </button>
        </div>
    `).join('');

    list.querySelectorAll('.btn-open-dossier').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const dId = btn.getAttribute('data-driver-id');
            if (dId && typeof window.openDriverProfileModal === 'function') {
                window.openDriverProfileModal(dId);
            }
        });
    });

    if (window.lucide) window.lucide.createIcons();
}

function updateDriversKpis(drivers = [], alerts = null) {
    const total = drivers.length;
    let approved = 0;
    let review = 0;
    let missing = 0;
    let blocked = 0;

    drivers.forEach(d => {
        const s = (d.approvalStatus || d.status || 'pending').toLowerCase();
        if (s === 'approved') approved++;
        else if (s === 'under_review' || s === 'pending') review++;
        else if (s === 'missing_docs') missing++;
        else if (s === 'blocked' || s === 'suspended') blocked++;
    });

    const kpiTotal = document.getElementById('kpiDriversTotal');
    const kpiApproved = document.getElementById('kpiDriversApproved');
    const kpiReview = document.getElementById('kpiDriversReview');
    const kpiMissing = document.getElementById('kpiDriversMissing');
    const kpiBlocked = document.getElementById('kpiDriversBlocked');
    const kpiExpiring = document.getElementById('kpiDriversExpiringDocs');

    if (kpiTotal) kpiTotal.textContent = total;
    if (kpiApproved) kpiApproved.textContent = approved;
    if (kpiReview) kpiReview.textContent = review;
    if (kpiMissing) kpiMissing.textContent = missing;
    if (kpiBlocked) kpiBlocked.textContent = blocked;
    if (kpiExpiring && alerts?.summary) {
        kpiExpiring.textContent = alerts.summary.expiringSoonDocsCount || 0;
    }

    const badge = document.getElementById('pendingDriversBadge');
    if (badge) {
        const pendingCount = review + missing;
        if (pendingCount > 0) {
            badge.style.display = 'inline-block';
            badge.textContent = pendingCount;
        } else {
            badge.style.display = 'none';
        }
    }
}

function filterAndRenderAdminDrivers() {
    const tableBody = document.getElementById('driversTableBody');
    if (!tableBody) return;

    const q = (document.getElementById('driverSearchInput')?.value || '').toLowerCase().trim();
    const brandFilter = (document.getElementById('driverFilterBrand')?.value || 'all').toLowerCase().trim();
    const colorFilter = (document.getElementById('driverFilterColor')?.value || 'all').toLowerCase().trim();

    const filtered = adminDriversData.filter(d => {
        const s = (d.approvalStatus || d.status || 'pending').toLowerCase();
        if (adminDriversFilter !== 'all' && s !== adminDriversFilter) {
            return false;
        }

        const v = d.vehicle || {};
        const vBrand = (v.brand || v.make || '').toLowerCase().trim();
        const vColor = (v.color || '').toLowerCase().trim();

        if (brandFilter !== 'all' && vBrand !== brandFilter) {
            return false;
        }

        if (colorFilter !== 'all' && vColor !== colorFilter) {
            return false;
        }

        if (q) {
            const name = (d.name || '').toLowerCase();
            const phone = (d.phone || '').toLowerCase();
            const email = (d.email || '').toLowerCase();
            const id = (d.id || '').toLowerCase();
            const plate = (d.plate || v.plate || '').toLowerCase();
            const brand = vBrand;
            const model = (v.model || '').toLowerCase();
            const color = vColor;
            const vin = (v.vin || d.vin || '').toLowerCase();
            const licenseNum = (d.licenseNumber || d.license || d.documents?.licenseNumber || '').toLowerCase();
            const statusStr = s;

            const matches = name.includes(q) || phone.includes(q) || email.includes(q) ||
                            id.includes(q) || plate.includes(q) || brand.includes(q) ||
                            model.includes(q) || color.includes(q) || vin.includes(q) ||
                            licenseNum.includes(q) || statusStr.includes(q);
            if (!matches) return false;
        }

        return true;
    });

    if (filtered.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="9" style="padding:32px; text-align:center; color:#64748b;">
                    No se encontraron conductores con los criterios y filtros seleccionados.
                </td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = filtered.map(d => {
        const st = (d.approvalStatus || d.status || 'pending').toLowerCase();
        const meta = VERIFICATION_META[st] || VERIFICATION_META.pending;

        const v = d.vehicle || {};
        const vehicleDesc = `${v.brand || v.make || ''} ${v.model || ''} ${v.year || ''}`.trim() || 'No asignado';
        const plate = d.plate || v.plate || 'SIN PLACA';
        const color = v.color || 'No especificado';
        const vin = v.vin || d.vin || null;

        const docsPercent = d.docsPercent !== undefined ? d.docsPercent : (d.approvalStatus === 'approved' ? 100 : 50);
        let docsColor = '#ef4444';
        if (docsPercent === 100) docsColor = '#10b981';
        else if (docsPercent >= 60) docsColor = '#f59e0b';

        const lastActive = d.updatedAt || d.lastLocationAt || d.registeredAt || d.createdAt;
        const lastActiveStr = lastActive ? new Date(lastActive).toLocaleDateString() : '-';

        return `
            <tr style="border-bottom:1px solid #1e293b; transition:background 0.15s;" onmouseover="this.style.background='rgba(30, 41, 59, 0.4)'" onmouseout="this.style.background='transparent'">
                <td style="padding:14px 16px;">
                    <div style="display:flex; align-items:center; gap:12px;">
                        <div style="width:38px; height:38px; border-radius:50%; background:#2563eb; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:bold; font-size:14px; flex-shrink:0;">
                            ${getInitials(d.name)}
                        </div>
                        <div>
                            <div style="font-weight:700; color:#f8fafc; font-size:13px;">${escapeHtml(d.name || 'Sin Nombre')}</div>
                            <div style="color:#64748b; font-size:10px;">ID: ${escapeHtml(d.id)}</div>
                        </div>
                    </div>
                </td>
                <td style="padding:14px 16px; color:#cbd5e1; font-size:12px;">
                    📞 ${escapeHtml(d.phone || 'N/A')}
                </td>
                <td style="padding:14px 16px;">
                    <div style="font-weight:600; color:#f1f5f9; font-size:12px;">${escapeHtml(vehicleDesc)}</div>
                    <div style="color:#94a3b8; font-size:11px;">Año: ${escapeHtml(v.year || '-')}</div>
                </td>
                <td style="padding:14px 16px; color:#cbd5e1; font-size:12px;">
                    <span style="background:#0f172a; border:1px solid #334155; padding:2px 8px; border-radius:6px; font-size:11px;">
                        ${escapeHtml(color)}
                    </span>
                </td>
                <td style="padding:14px 16px;">
                    <div style="display:flex; flex-direction:column; gap:2px;">
                        <span style="background:#0f172a; border:1px solid #334155; color:#f59e0b; padding:2px 6px; border-radius:4px; font-weight:700; font-size:11px; width:fit-content;">
                            ${escapeHtml(plate)}
                        </span>
                        ${vin ? `<span style="color:#64748b; font-size:10px; font-family:monospace;">VIN: ***${escapeHtml(vin.slice(-6))}</span>` : ''}
                    </div>
                </td>
                <td style="padding:14px 16px;">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <div style="flex:1; max-width:80px; height:6px; background:#1e293b; border-radius:3px; overflow:hidden;">
                            <div style="width:${docsPercent}%; height:100%; background:${docsColor}; border-radius:3px;"></div>
                        </div>
                        <span style="font-size:11px; font-weight:700; color:${docsColor};">${docsPercent}%</span>
                    </div>
                    <span style="font-size:10px; color:#64748b;">${d.docsCount || 0}/5 verificados</span>
                </td>
                <td style="padding:14px 16px;">
                    <span style="background:${meta.bg}; color:${meta.color}; border:1px solid ${meta.border}; padding:3px 8px; border-radius:6px; font-size:10px; font-weight:700; display:inline-block;">
                        ${meta.label}
                    </span>
                </td>
                <td style="padding:14px 16px; color:#94a3b8; font-size:11px;">
                    ${escapeHtml(lastActiveStr)}
                </td>
                <td style="padding:14px 16px; text-align:right;">
                    <button type="button" onclick="window.openDriverProfileModal('${d.id}')" style="background:#2563eb; color:#fff; border:none; padding:6px 12px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;">
                        Ver Expediente
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

// ============================================
// EXPEDIENTE Y VERIFICACIÓN COMPLETA DEL CONDUCTOR (8 Pestañas)
// ============================================
export async function openDriverProfileModal(driverId) {
    const modal = document.getElementById('driverVerificationModal');
    if (!modal) return;

    let driver = adminDriversData.find(d => d.id === driverId) ||
                 state.drivers.find(d => d.id === driverId || d.driverId === driverId) ||
                 state.pendingDrivers.find(d => d.id === driverId || d.driverId === driverId);

    if (!driver) {
        try {
            const res = await authFetch(`/api/admin/drivers/${driverId}`);
            if (res.ok) {
                const data = await res.json();
                driver = data.driver;
            }
        } catch (e) {
            console.warn("Error buscando conductor por API:", e);
        }
    }

    if (!driver) {
        try {
            const docSnap = await getDoc(doc(db, "drivers", driverId));
            if (docSnap.exists()) {
                driver = { id: docSnap.id, ...docSnap.data() };
            }
        } catch (e) {
            console.warn("Error buscando conductor en Firestore:", e);
        }
    }

    if (!driver) {
        showToast("Error", "No se encontró el expediente del conductor.");
        return;
    }

    currentInspectedDriver = driver;

    // Header del modal
    const dpAvatar = document.getElementById('dpAvatar');
    const dpName = document.getElementById('dpName');
    const dpMeta = document.getElementById('dpMeta');
    const dpStatusBadge = document.getElementById('dpStatusBadge');

    if (dpAvatar) dpAvatar.textContent = getInitials(driver.name);
    if (dpName) dpName.textContent = driver.name || 'Conductor';
    if (dpMeta) dpMeta.textContent = `📞 ${driver.phone || 'Sin tel'} • ✉️ ${driver.email || 'Sin email'} • ID: #${(driver.id || '').slice(0, 10)}`;

    const st = (driver.approvalStatus || driver.status || 'pending').toLowerCase();
    const meta = VERIFICATION_META[st] || VERIFICATION_META.pending;
    if (dpStatusBadge) {
        dpStatusBadge.textContent = meta.label;
        dpStatusBadge.style.color = meta.color;
        dpStatusBadge.style.background = meta.bg;
        dpStatusBadge.style.borderColor = meta.border;
    }

    // Pestaña 1: Datos Personales
    const dpFullName = document.getElementById('dpFullName');
    const dpDob = document.getElementById('dpDob');
    const dpPhoneVal = document.getElementById('dpPhoneVal');
    const dpEmailVal = document.getElementById('dpEmailVal');
    const dpAddressVal = document.getElementById('dpAddressVal');
    const dpCityVal = document.getElementById('dpCityVal');
    const dpStateZipVal = document.getElementById('dpStateZipVal');
    const dpSsnVal = document.getElementById('dpSsnVal');
    const dpRegDateVal = document.getElementById('dpRegDateVal');
    const dpSelfieContainer = document.getElementById('dpSelfieContainer');

    if (dpFullName) dpFullName.textContent = driver.name || '-';
    if (dpDob) dpDob.textContent = driver.dob || driver.birthDate || 'No especificada';
    if (dpPhoneVal) dpPhoneVal.textContent = driver.phone || '-';
    if (dpEmailVal) dpEmailVal.textContent = driver.email || '-';
    if (dpAddressVal) dpAddressVal.textContent = driver.address || driver.residentialAddress || 'No registrada';
    if (dpCityVal) dpCityVal.textContent = driver.city || '-';
    if (dpStateZipVal) dpStateZipVal.textContent = `${driver.state || ''} ${driver.zip || ''}`.trim() || '-';
    if (dpSsnVal) dpSsnVal.textContent = driver.ssnItinMasked || (driver.ssn ? `***-**-${driver.ssn.slice(-4)}` : '***-**-****');

    const regAt = driver.registeredAt || driver.createdAt;
    if (dpRegDateVal) dpRegDateVal.textContent = regAt ? new Date(regAt).toLocaleDateString() : '-';

    const extractDocUrl = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val.trim();
        if (typeof val === 'object') return String(val.secureUrl || val.url || '').trim();
        return '';
    };
    const extractDocExpiry = (val, fallback) => {
        if (val && typeof val === 'object' && val.expiryDate) return val.expiryDate;
        return fallback || null;
    };
    const extractDocStatus = (val, fallback, hasUrl) => {
        if (!hasUrl) return 'FALTANTE';
        if (val && typeof val === 'object' && val.status) return String(val.status).toUpperCase();
        if (fallback) return String(fallback).toUpperCase();
        return 'SUBIDO';
    };

    const docs = driver.documents || {};
    const selfieUrl = extractDocUrl(docs.selfie) || extractDocUrl(driver.selfieUrl) || extractDocUrl(driver.selfie_url);
    if (dpSelfieContainer) {
        if (selfieUrl) {
            dpSelfieContainer.innerHTML = `
                <img src="${escapeHtml(selfieUrl)}" alt="Selfie" onclick="window.openImageLightbox('${escapeHtml(selfieUrl)}', 'Selfie / Foto Oficial')" style="width:120px; height:120px; border-radius:50%; object-fit:cover; margin:0 auto; border:3px solid #38bdf8; display:block; cursor:pointer;" />
                <span style="font-size:10px; color:#38bdf8; display:block; margin-top:4px; cursor:pointer;" onclick="window.openImageLightbox('${escapeHtml(selfieUrl)}', 'Selfie / Foto Oficial')">🔍 Ampliar HD</span>
            `;
        } else {
            dpSelfieContainer.innerHTML = `
                <div style="width:120px; height:120px; border-radius:50%; background:#1e293b; margin:0 auto; display:flex; align-items:center; justify-content:center; border:2px solid #334155; overflow:hidden;">
                    <span style="color:#64748b; font-size:11px;">Sin selfie</span>
                </div>
            `;
        }
    }

    // Pestaña 2: Vehículo (Ficha Técnica Completa) (Fase 3)
    const v = driver.vehicle || {};
    const dpVehMakeModel = document.getElementById('dpVehMakeModel');
    const dpVehYear = document.getElementById('dpVehYear');
    const dpVehColor = document.getElementById('dpVehColor');
    const dpVehPlate = document.getElementById('dpVehPlate');
    const dpVehPlateState = document.getElementById('dpVehPlateState');
    const dpVehVin = document.getElementById('dpVehVin');
    const dpVehType = document.getElementById('dpVehType');
    const dpVehCapacity = document.getElementById('dpVehCapacity');
    const dpVehDoors = document.getElementById('dpVehDoors');
    const dpVehFuel = document.getElementById('dpVehFuel');
    const dpVehVerifBadge = document.getElementById('dpVehVerifBadge');
    const dpVehMainPhoto = document.getElementById('dpVehMainPhoto');

    const vehicleDesc = `${v.brand || v.make || ''} ${v.model || ''}`.trim() || 'Vehículo';
    if (dpVehMakeModel) dpVehMakeModel.textContent = `${v.brand || v.make || ''} ${v.model || ''}`.trim() || 'No registrado';
    if (dpVehYear) dpVehYear.textContent = v.year || '-';
    if (dpVehColor) dpVehColor.textContent = v.color || '-';
    if (dpVehPlate) dpVehPlate.textContent = driver.plate || v.plate || '-';
    if (dpVehPlateState) dpVehPlateState.textContent = v.plateState || 'NJ';
    if (dpVehVin) dpVehVin.textContent = v.vin || driver.vin || 'No registrado';
    if (dpVehType) dpVehType.textContent = v.type || 'Sedan';
    if (dpVehCapacity) dpVehCapacity.textContent = `${v.capacity || 4} Pasajeros`;
    if (dpVehDoors) dpVehDoors.textContent = v.doors || 4;
    if (dpVehFuel) dpVehFuel.textContent = v.fuelType || 'Gasolina';
    if (dpVehVerifBadge) {
        dpVehVerifBadge.textContent = meta.label;
        dpVehVerifBadge.style.color = meta.color;
        dpVehVerifBadge.style.background = meta.bg;
    }

    const vPhotos = v.photos || driver.vehiclePhotos || {};
    const frontPhotoUrl = extractDocUrl(vPhotos.front) || extractDocUrl(v.frontPhotoUrl) || extractDocUrl(driver.vehicleFrontUrl) || extractDocUrl(docs.vehicle_front);
    if (dpVehMainPhoto) {
        if (frontPhotoUrl) {
            dpVehMainPhoto.innerHTML = `
                <img src="${escapeHtml(frontPhotoUrl)}" alt="Foto Principal" onclick="window.openImageLightbox('${escapeHtml(frontPhotoUrl)}', 'Foto Principal - ${escapeHtml(vehicleDesc)}')" style="width:100%; height:100%; object-fit:cover; border-radius:6px; cursor:pointer;" />
            `;
        } else {
            dpVehMainPhoto.innerHTML = `<span style="color:#64748b; font-size:11px;">Sin foto frontal</span>`;
        }
    }

    // Pestaña 3: Fotografías de Inspección (4 Ángulos Oficiales) (Fase 3)
    const dpVehPhotosGallery = document.getElementById('dpVehPhotosGallery');
    if (dpVehPhotosGallery) {
        const angles = [
            { label: 'Frontal', url: extractDocUrl(vPhotos.front) || extractDocUrl(v.frontPhotoUrl) || extractDocUrl(driver.vehicleFrontUrl) || extractDocUrl(docs.vehicle_front) },
            { label: 'Trasera', url: extractDocUrl(vPhotos.back) || extractDocUrl(v.backPhotoUrl) || extractDocUrl(driver.vehicleBackUrl) || extractDocUrl(docs.vehicle_back) },
            { label: 'Lateral', url: extractDocUrl(vPhotos.side) || extractDocUrl(v.sidePhotoUrl) || extractDocUrl(driver.vehicleSideUrl) || extractDocUrl(docs.vehicle_side) },
            { label: 'Interior', url: extractDocUrl(vPhotos.interior) || extractDocUrl(v.interiorPhotoUrl) || extractDocUrl(driver.vehicleInteriorUrl) || extractDocUrl(docs.vehicle_interior) }
        ];

        dpVehPhotosGallery.innerHTML = angles.map(ang => {
            if (ang.url) {
                return `
                    <div style="background:#0b0f19; border:1px solid #1e293b; border-radius:8px; padding:8px; text-align:center;">
                        <span style="font-size:11px; font-weight:700; color:#38bdf8; display:block; margin-bottom:6px;">${ang.label}</span>
                        <div onclick="window.openImageLightbox('${escapeHtml(ang.url)}', '${ang.label} - ${escapeHtml(vehicleDesc)}')" style="cursor:pointer;">
                            <img src="${escapeHtml(ang.url)}" alt="${ang.label}" style="width:100%; height:110px; object-fit:cover; border-radius:6px; border:1px solid #334155;" />
                            <span style="display:block; margin-top:4px; font-size:10px; color:#38bdf8; font-weight:bold;">🔍 Ver HD</span>
                        </div>
                    </div>
                `;
            } else {
                return `
                    <div style="background:#0b0f19; border:1px dashed #334155; border-radius:8px; padding:12px; text-align:center; min-height:130px; display:flex; flex-direction:column; justify-content:center; align-items:center;">
                        <span style="font-size:11px; font-weight:700; color:#64748b; display:block;">${ang.label}</span>
                        <span style="font-size:10px; color:#475569; margin-top:4px;">No adjuntada</span>
                    </div>
                `;
            }
        }).join('');
    }

    // Pestaña 4: Documentos Oficiales (Fase 1 y 2)
    const dpDocsGrid = document.getElementById('dpDocsGrid');
    const dpDocsPercentage = document.getElementById('dpDocsPercentage');
    if (dpDocsGrid) {
        const licenseUrl = extractDocUrl(docs.license) || extractDocUrl(docs.licenseUrl) || extractDocUrl(driver.licenseUrl);
        const registrationUrl = extractDocUrl(docs.registration) || extractDocUrl(docs.registrationUrl) || extractDocUrl(driver.registrationUrl);
        const insuranceUrl = extractDocUrl(docs.insurance) || extractDocUrl(docs.insuranceUrl) || extractDocUrl(driver.insuranceUrl);
        const addressProofUrl = extractDocUrl(docs.address_proof) || extractDocUrl(docs.addressProofUrl) || extractDocUrl(docs.proofOfAddress) || extractDocUrl(driver.proofOfAddressUrl);
        const identificationUrl = extractDocUrl(docs.identification) || extractDocUrl(docs.identificationUrl) || extractDocUrl(docs.officialId) || extractDocUrl(driver.officialIdUrl);

        const docList = [
            { id: 'license', label: 'Licencia de Conducir', url: licenseUrl, exp: extractDocExpiry(docs.license, docs.licenseExp || driver.licenseExp), status: extractDocStatus(docs.license, docs.licenseStatus, !!licenseUrl) },
            { id: 'registration', label: 'Registración del Vehículo', url: registrationUrl, exp: extractDocExpiry(docs.registration, docs.registrationExp || driver.registrationExp), status: extractDocStatus(docs.registration, docs.registrationStatus, !!registrationUrl) },
            { id: 'insurance', label: 'Póliza de Seguro', url: insuranceUrl, exp: extractDocExpiry(docs.insurance, docs.insuranceExp || driver.insuranceExp), status: extractDocStatus(docs.insurance, docs.insuranceStatus, !!insuranceUrl) },
            { id: 'address_proof', label: 'Comprobante de Domicilio', url: addressProofUrl, exp: null, status: extractDocStatus(docs.address_proof, docs.addressStatus, !!addressProofUrl) },
            { id: 'identification', label: 'Identificación Oficial / SSN', url: identificationUrl, exp: null, status: extractDocStatus(docs.identification, docs.idStatus, !!identificationUrl) }
        ];

        let uploadedCount = 0;
        dpDocsGrid.innerHTML = docList.map(docItem => {
            const hasDoc = !!docItem.url;
            if (hasDoc) uploadedCount++;

            return `
                <div style="background:#0f172a; border:1px solid ${hasDoc ? '#334155' : '#1e293b'}; border-radius:10px; padding:14px; display:flex; flex-direction:column; justify-content:space-between;">
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <strong style="font-size:12px; color:#f8fafc;">${docItem.label}</strong>
                            <span style="font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px; ${hasDoc ? 'background:#10b98120; color:#10b981; border:1px solid #10b98140;' : 'background:#ef444420; color:#ef4444; border:1px solid #ef444440;'}">
                                ${hasDoc ? (docItem.status || 'SUBIDO') : 'FALTANTE'}
                            </span>
                        </div>
                        ${docItem.exp ? `<div style="font-size:11px; color:#94a3b8; margin-bottom:6px;">📅 Vence: <strong>${escapeHtml(docItem.exp)}</strong></div>` : ''}
                    </div>

                    ${hasDoc ? `
                        <div style="margin-top:8px;">
                            <div onclick="window.openImageLightbox('${escapeHtml(docItem.url)}', '${docItem.label}')" style="cursor:pointer; color:#38bdf8; font-size:11px; font-weight:600; display:inline-flex; align-items:center; gap:4px; margin-bottom:6px;">
                                <span>👁️ Inspeccionar Documento HD</span>
                            </div>
                            ${docItem.url.match(/\.(jpeg|jpg|png|webp)($|\?)/i) ? `
                                <img src="${escapeHtml(docItem.url)}" alt="${docItem.label}" onclick="window.openImageLightbox('${escapeHtml(docItem.url)}', '${docItem.label}')" style="width:100%; height:90px; object-fit:cover; border-radius:6px; border:1px solid #334155; cursor:pointer;" />
                            ` : ''}
                        </div>
                    ` : `
                        <div style="margin-top:10px; color:#64748b; font-size:11px; font-style:italic;">
                            Pendiente de subida por el taxista
                        </div>
                    `}
                </div>
            `;
        }).join('');

        const pct = Math.round((uploadedCount / docList.length) * 100);
        if (dpDocsPercentage) {
            dpDocsPercentage.textContent = `${pct}% Completado (${uploadedCount}/${docList.length})`;
            dpDocsPercentage.style.color = (pct === 100) ? '#10b981' : (pct >= 60 ? '#f59e0b' : '#ef4444');
        }
    }

    // Pestaña 5: Verificación
    const dpStatusSelect = document.getElementById('dpStatusSelect');
    const dpObservationsInput = document.getElementById('dpObservationsInput') || document.getElementById('dpObservations');
    if (dpStatusSelect) dpStatusSelect.value = st;
    if (dpObservationsInput) dpObservationsInput.value = driver.verificationNotes || driver.observations || '';

    // Pestaña 6: Operación
    const dpOpLiveStatus = document.getElementById('dpOpLiveStatus');
    const dpOpTotalRides = document.getElementById('dpOpTotalRides');
    const dpOpCompletedRides = document.getElementById('dpOpCompletedRides');
    const dpOpTotalEarnings = document.getElementById('dpOpTotalEarnings') || document.getElementById('dpOpEarnings');
    const dpOpLastGps = document.getElementById('dpOpLastGps') || document.getElementById('dpOpLastSeen');

    if (dpOpLiveStatus) dpOpLiveStatus.innerHTML = driver.isOnline ? '<span style="color:#10b981;">🟢 En Línea</span>' : '<span style="color:#64748b;">⚪ Desconectado</span>';
    if (dpOpTotalRides) dpOpTotalRides.textContent = driver.totalRides || 0;
    if (dpOpCompletedRides) dpOpCompletedRides.textContent = driver.completedRides || driver.totalRides || 0;
    if (dpOpTotalEarnings) dpOpTotalEarnings.textContent = `$${(driver.totalEarnings || 0).toFixed(2)}`;
    const lastGpsTime = driver.lastLocationAt || (driver.lastUpdate ? new Date(driver.lastUpdate).getTime() : null);
    if (dpOpLastGps) dpOpLastGps.textContent = lastGpsTime ? new Date(lastGpsTime).toLocaleString() : 'Reciente';

    // Pestaña 7: Historial Administrativo
    const dpHistoryTableBody = document.getElementById('dpHistoryTableBody');
    if (dpHistoryTableBody) {
        const historyList = driver.history || [];
        if (historyList.length === 0) {
            dpHistoryTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:16px; color:#64748b;">Sin historial registrado</td></tr>`;
        } else {
            dpHistoryTableBody.innerHTML = historyList.slice().reverse().map(h => `
                <tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:8px; color:#cbd5e1;">${new Date(h.timestamp || h.date).toLocaleString()}</td>
                    <td style="padding:8px; font-weight:bold; color:#f8fafc;">${escapeHtml(h.event || h.action || 'Cambio')}</td>
                    <td style="padding:8px;"><span style="background:#1e293b; padding:2px 6px; border-radius:4px; font-size:10px; text-transform:uppercase;">${escapeHtml(h.toStatus || h.status || '-')}</span></td>
                    <td style="padding:8px; color:#38bdf8;">${escapeHtml(h.adminName || h.admin || h.by || 'Sistema')}</td>
                    <td style="padding:8px; color:#94a3b8; font-size:11px;">${escapeHtml(h.notes || h.observations || '-')}</td>
                </tr>
            `).join('');
        }
    }

    // Pestaña 8: Auditoría RBAC
    const dpAuditTableBody = document.getElementById('dpAuditTableBody');
    if (dpAuditTableBody) {
        dpAuditTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:16px; color:#64748b;">Consultando registros de auditoría...</td></tr>`;
        authFetch(`/api/admin/audit-logs?targetId=${driver.id}`)
            .then(res => res.json())
            .then(data => {
                const logs = data.logs || [];
                if (logs.length === 0) {
                    dpAuditTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:16px; color:#64748b;">No hay registros de auditoría para este conductor.</td></tr>`;
                } else {
                    dpAuditTableBody.innerHTML = logs.map(l => `
                        <tr style="border-bottom:1px solid #1e293b;">
                            <td style="padding:8px; color:#cbd5e1;">${new Date(l.timestamp).toLocaleString()}</td>
                            <td style="padding:8px; font-weight:bold; color:#f8fafc;">${escapeHtml(l.action)}</td>
                            <td style="padding:8px; color:#38bdf8;">${escapeHtml(l.actorName || l.actorEmail || 'Admin')}</td>
                            <td style="padding:8px; color:#f59e0b;">${escapeHtml(l.actorRole || 'admin')}</td>
                            <td style="padding:8px; color:#94a3b8; font-size:11px;">${escapeHtml(l.notes || JSON.stringify(l.details || ''))}</td>
                        </tr>
                    `).join('');
                }
            })
            .catch(() => {
                dpAuditTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:16px; color:#64748b;">No se pudieron cargar los registros de auditoría.</td></tr>`;
            });
    }

    // Mostrar pestaña personal por defecto
    document.querySelectorAll('.dp-tab-btn').forEach(b => {
        b.classList.remove('active');
        b.style.background = '#1e293b';
        b.style.color = '#94a3b8';
    });
    const firstTabBtn = document.querySelector('.dp-tab-btn[data-dptab="personal"]');
    if (firstTabBtn) {
        firstTabBtn.classList.add('active');
        firstTabBtn.style.background = '#2563eb';
        firstTabBtn.style.color = '#ffffff';
    }

    document.querySelectorAll('.dp-tab-pane').forEach(p => p.style.display = 'none');
    const firstPane = document.getElementById('dpTabPersonal');
    if (firstPane) firstPane.style.display = 'block';

    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

window.openDriverProfileModal = openDriverProfileModal;
window.viewPendingDriver = openDriverProfileModal; // Compatibilidad regresiva

export function setupDriverVerificationModal() {
    const modal = document.getElementById('driverVerificationModal');
    if (!modal) return;

    const closeBtn = document.getElementById('btnCloseDriverProfile') || modal.querySelector('.close-modal');
    const closeModal = () => {
        modal.classList.add('hidden');
        modal.style.display = 'none';
        currentInspectedDriver = null;
    };

    closeBtn?.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    // Pestañas internas del modal (8 Pestañas)
    document.querySelectorAll('.dp-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tabKey = btn.dataset.dptab;
            document.querySelectorAll('.dp-tab-btn').forEach(b => {
                b.classList.remove('active');
                b.style.background = '#1e293b';
                b.style.color = '#94a3b8';
            });
            btn.classList.add('active');
            btn.style.background = '#2563eb';
            btn.style.color = '#ffffff';

            document.querySelectorAll('.dp-tab-pane').forEach(p => p.style.display = 'none');
            const targetPane = document.getElementById(`dpTab${tabKey.charAt(0).toUpperCase() + tabKey.slice(1)}`);
            if (targetPane) targetPane.style.display = 'block';
        });
    });

    // Helper para enviar actualización de estado al backend
    const updateDriverStatusOnServer = async (newStatus, customMsg) => {
        if (!currentInspectedDriver) return;
        const driverId = currentInspectedDriver.id;
        const notes = document.getElementById('dpObservationsInput')?.value?.trim() || document.getElementById('dpObservations')?.value?.trim() || '';

        try {
            let serverOk = false;
            try {
                const res = await authFetch(`/api/admin/drivers/${driverId}/status`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status: newStatus, notes })
                });
                if (res.ok) {
                    serverOk = true;
                } else {
                    const errData = await res.json().catch(() => ({}));
                    console.warn('Backend status update warning:', errData.error || res.status);
                }
            } catch (apiErr) {
                console.warn('Backend status update error:', apiErr);
            }

            // Sincronizar estado también directamente en Firestore para que la app del conductor se actualice de inmediato
            let firestoreOk = false;
            try {
                await updateDoc(doc(db, 'drivers', driverId), {
                    approvalStatus: newStatus,
                    verificationStatus: newStatus,
                    status: newStatus,
                    verificationNotes: notes,
                    updatedAt: new Date().toISOString()
                });
                firestoreOk = true;
            } catch (fsErr) {
                console.warn('Firestore status update warning:', fsErr);
            }

            if (!serverOk && !firestoreOk) {
                throw new Error('No se pudo guardar el cambio de estado ni en el servidor ni en Firestore.');
            }

            showToast('Estado Actualizado', customMsg || `Conductor ${newStatus.toUpperCase()}`);

            // Actualizar estado en memoria
            currentInspectedDriver.approvalStatus = newStatus;
            currentInspectedDriver.status = (newStatus === 'approved') ? 'available' : newStatus;
            currentInspectedDriver.verificationNotes = notes;

            // Refrescar vistas
            fetchAndRenderAdminDrivers();
            closeModal();
        } catch (err) {
            console.error('Error actualizando estado del conductor:', err);
            alert(`No se pudo actualizar el estado: ${err.message}`);
        }
    };

    // Cambio directo desde el selector de estado
    document.getElementById('dpStatusSelect')?.addEventListener('change', (e) => {
        const newStatus = e.target.value;
        if (newStatus && confirm(`¿Deseas cambiar el estado a ${newStatus.toUpperCase()}?`)) {
            updateDriverStatusOnServer(newStatus, `Estado actualizado a ${newStatus.toUpperCase()}`);
        }
    });

    // Acciones RBAC
    document.getElementById('btnActionApprove')?.addEventListener('click', () => {
        updateDriverStatusOnServer('approved', '¡Conductor APROBADO! Ya puede conectarse y recibir carreras.');
    });

    document.getElementById('btnActionUnderReview')?.addEventListener('click', () => {
        updateDriverStatusOnServer('under_review', 'Expediente marcado EN REVISIÓN.');
    });

    document.getElementById('btnActionMissingDocs')?.addEventListener('click', () => {
        const notes = document.getElementById('dpObservationsInput')?.value?.trim() || document.getElementById('dpObservations')?.value?.trim();
        if (!notes) {
            alert('Por favor especifica en las observaciones cuáles documentos faltan antes de notificar al conductor.');
            (document.getElementById('dpObservationsInput') || document.getElementById('dpObservations'))?.focus();
            return;
        }
        updateDriverStatusOnServer('missing_docs', 'Solicitud de documentación enviada al conductor.');
    });

    document.getElementById('btnActionSuspend')?.addEventListener('click', () => {
        if (!confirm(`¿Deseas suspender temporalmente al conductor ${currentInspectedDriver?.name}?`)) return;
        updateDriverStatusOnServer('suspended', 'Conductor SUSPENDIDO de forma temporal.');
    });

    document.getElementById('btnActionBlock')?.addEventListener('click', () => {
        if (!confirm(`¿BLOQUEAR permanentemente al conductor ${currentInspectedDriver?.name}?`)) return;
        updateDriverStatusOnServer('blocked', 'Conductor BLOQUEADO en el sistema.');
    });

    document.getElementById('btnActionReject')?.addEventListener('click', () => {
        if (!confirm(`¿Rechazar la solicitud de ingreso de ${currentInspectedDriver?.name}?`)) return;
        updateDriverStatusOnServer('rejected', 'Solicitud de conductor RECHAZADA.');
    });
}

// ============================================
// MODAL VISOR DE IMÁGENES HD (LIGHTBOX) (Fase 3)
// ============================================
export function setupImageLightbox() {
    const modal = document.getElementById('imageLightboxModal');
    if (!modal) return;

    window.openImageLightbox = function(imageUrl, caption) {
        if (!imageUrl) return;
        const img = document.getElementById('lightboxImage');
        const cap = document.getElementById('lightboxCaption');
        const link = document.getElementById('lightboxOriginalLink');
        if (img) img.src = imageUrl;
        if (cap) cap.textContent = caption || 'Fotografía de Inspección / Documento';
        if (link) link.href = imageUrl;
        modal.classList.remove('hidden');
        modal.style.display = 'flex';
    };

    const closeLightbox = () => {
        modal.classList.add('hidden');
        modal.style.display = 'none';
        const img = document.getElementById('lightboxImage');
        if (img) img.src = '';
    };

    document.getElementById('btnCloseLightbox')?.addEventListener('click', closeLightbox);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeLightbox();
    });
}

// ============================================
// CLIENTES ADMINISTRATIVOS (CENTRAL)
// ============================================
export async function fetchAndRenderAdminClients() {
    try {
        const res = await authFetch('/api/admin/clients');
        if (!res.ok) throw new Error('Error consultando clientes');
        const data = await res.json();
        adminClientsData = Array.isArray(data) ? data : (data.clients || []);

        // Actualizar KPIs
        updateClientsKpis(adminClientsData);

        // Renderizar tabla
        filterAndRenderAdminClients();
    } catch (err) {
        console.warn('Error fetching admin clients:', err);
    }
}

function updateClientsKpis(clients) {
    const total = clients.length;
    let vip = 0;
    let active = 0;

    clients.forEach(c => {
        const s = (c.status || 'active').toLowerCase();
        if (s === 'vip') vip++;
        if (s === 'active' || s === 'vip') active++;
    });

    const kpiTotal = document.getElementById('kpiClientsTotal');
    const kpiVip = document.getElementById('kpiClientsVip');
    const kpiActive = document.getElementById('kpiClientsActive');

    if (kpiTotal) kpiTotal.textContent = total;
    if (kpiVip) kpiVip.textContent = vip;
    if (kpiActive) kpiActive.textContent = active;
}

function filterAndRenderAdminClients() {
    const tableBody = document.getElementById('clientsTableBody');
    if (!tableBody) return;

    const q = (document.getElementById('clientSearchInput')?.value || '').toLowerCase().trim();
    const statusFilter = document.getElementById('clientStatusFilter')?.value || 'all';

    const filtered = adminClientsData.filter(c => {
        const s = (c.status || 'active').toLowerCase();
        if (statusFilter !== 'all' && s !== statusFilter) return false;

        if (q) {
            const name = (c.name || '').toLowerCase();
            const phone = (c.phone || '').toLowerCase();
            const addr = (c.defaultAddress || c.address || '').toLowerCase();
            const id = (c.id || '').toLowerCase();

            const matches = name.includes(q) || phone.includes(q) || addr.includes(q) || id.includes(q);
            if (!matches) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="7" style="padding:32px; text-align:center; color:#64748b;">
                    No se encontraron clientes con los filtros indicados.
                </td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = filtered.map(c => {
        const st = (c.status || 'active').toLowerCase();
        const isVip = st === 'vip';
        const isBlocked = st === 'blocked';
        const statusBadge = isVip 
            ? '<span style="background:rgba(245, 158, 11, 0.15); color:#f59e0b; border:1px solid #f59e0b; padding:2px 8px; border-radius:6px; font-size:10px; font-weight:700;">⭐ VIP</span>'
            : (isBlocked 
                ? '<span style="background:rgba(239, 68, 68, 0.15); color:#ef4444; border:1px solid #ef4444; padding:2px 8px; border-radius:6px; font-size:10px; font-weight:700;">BLOQUEADO</span>'
                : '<span style="background:rgba(16, 185, 129, 0.15); color:#10b981; border:1px solid #10b981; padding:2px 8px; border-radius:6px; font-size:10px; font-weight:700;">ACTIVO</span>');

        const lastRideStr = c.lastRideAt ? new Date(c.lastRideAt).toLocaleDateString() : 'Sin viajes';
        const totalSpentStr = `$${(c.totalSpent || 0).toFixed(2)}`;
        const habitualAddr = c.defaultAddress || c.address || 'No especificada';

        return `
            <tr style="border-bottom:1px solid #1e293b; transition:background 0.15s;" onmouseover="this.style.background='rgba(30, 41, 59, 0.4)'" onmouseout="this.style.background='transparent'">
                <td style="padding:14px 16px;">
                    <div style="display:flex; align-items:center; gap:12px;">
                        <div style="width:36px; height:36px; border-radius:50%; background:#2563eb; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:bold; font-size:13px; flex-shrink:0;">
                            ${getInitials(c.name)}
                        </div>
                        <div>
                            <div style="font-weight:700; color:#f8fafc; font-size:13px;">${escapeHtml(c.name || 'Cliente')}</div>
                            <div style="color:#64748b; font-size:10px;">ID: ${escapeHtml(c.id)}</div>
                        </div>
                    </div>
                </td>
                <td style="padding:14px 16px; font-size:12px; color:#cbd5e1; font-weight:600;">
                    ${escapeHtml(c.phone || '-')}
                </td>
                <td style="padding:14px 16px; font-size:12px; color:#94a3b8; max-width:200px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                    ${escapeHtml(habitualAddr)}
                </td>
                <td style="padding:14px 16px; text-align:center;">
                    <span style="background:#0f172a; border:1px solid #334155; padding:2px 8px; border-radius:12px; font-size:11px; font-weight:700; color:#38bdf8;">
                        ${c.totalRides || 0}
                    </span>
                </td>
                <td style="padding:14px 16px; font-size:11px; color:#94a3b8;">
                    ${lastRideStr}
                </td>
                <td style="padding:14px 16px; font-size:13px; font-weight:800; color:#10b981;">
                    ${totalSpentStr}
                </td>
                <td style="padding:14px 16px;">
                    ${statusBadge}
                </td>
                <td style="padding:14px 16px; text-align:right;">
                    <div style="display:flex; gap:6px; justify-content:flex-end;">
                        <button type="button" onclick="window.dispatchRideForClient('${c.id}')" style="background:#0f172a; color:#38bdf8; border:1px solid #38bdf8; padding:5px 10px; border-radius:6px; font-size:11px; font-weight:bold; cursor:pointer;">
                            + Viaje
                        </button>
                        <button type="button" onclick="window.openClientDetailModal('${c.id}')" style="background:#2563eb; color:#fff; border:none; padding:5px 10px; border-radius:6px; font-size:11px; font-weight:bold; cursor:pointer;">
                            Ficha
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

// Iniciar despacho directo para un cliente
window.dispatchRideForClient = function(clientId) {
    const client = adminClientsData.find(c => c.id === clientId);
    if (!client) return;

    window.switchView('dispatch');

    const customerName = document.getElementById('customerName');
    const customerPhone = document.getElementById('customerPhone');
    const pickupAddress = document.getElementById('pickupAddress');

    if (customerName) customerName.value = client.name || '';
    if (customerPhone) customerPhone.value = client.phone || '';
    if (pickupAddress && (client.defaultAddress || client.address)) {
        pickupAddress.value = client.defaultAddress || client.address;
    }

    pickupAddress?.focus();
    showToast('Cliente Cargado', `Datos de ${client.name} autocompletados en el formulario de despacho.`);
};

// Modal de Detalle de Cliente (Fases 6 y 7)
window.openClientDetailModal = function(clientId) {
    const modal = document.getElementById('clientDetailModal');
    if (!modal) return;

    const client = adminClientsData.find(c => c.id === clientId);
    if (!client) return;

    currentInspectedClient = client;

    const cdAvatar = document.getElementById('cdAvatar');
    const cdName = document.getElementById('cdName');
    const cdPhone = document.getElementById('cdPhone');
    const cdEmail = document.getElementById('cdEmail');
    const cdAddress = document.getElementById('cdAddress');
    const cdCityStateZip = document.getElementById('cdCityStateZip');
    const cdCreatedAt = document.getElementById('cdCreatedAt');
    const cdLastRideDate = document.getElementById('cdLastRideDate');
    const cdLastDriver = document.getElementById('cdLastDriver');
    const cdTotalRides = document.getElementById('cdTotalRides');
    const cdTotalSpent = document.getElementById('cdTotalSpent');
    const cdStatusBadge = document.getElementById('cdStatusBadge');
    const cdNotesText = document.getElementById('cdNotesText');
    const cdRidesTableBody = document.getElementById('cdRidesTableBody');

    if (cdAvatar) cdAvatar.textContent = getInitials(client.name);
    if (cdName) cdName.textContent = client.name || 'Cliente';
    if (cdPhone) cdPhone.textContent = `📞 ${client.phone || 'Sin teléfono'}`;
    if (cdEmail) cdEmail.textContent = client.email || 'No registrado';
    if (cdAddress) cdAddress.textContent = client.address || client.defaultAddress || 'No registrada';
    if (cdCityStateZip) cdCityStateZip.textContent = `${client.city || ''} ${client.state || ''} ${client.zip || ''}`.trim() || '-';
    if (cdCreatedAt) cdCreatedAt.textContent = client.createdAt ? new Date(client.createdAt).toLocaleDateString() : '-';
    if (cdTotalRides) cdTotalRides.textContent = client.totalRides || 0;
    if (cdTotalSpent) cdTotalSpent.textContent = `$${(client.totalSpent || 0).toFixed(2)}`;

    const isVip = client.status === 'vip';
    if (cdStatusBadge) {
        cdStatusBadge.innerHTML = isVip
            ? `<span style="color:#f59e0b; font-weight:bold;">⭐ VIP</span>`
            : `<span style="color:#10b981; font-weight:bold;">Activo</span>`;
    }

    if (cdNotesText) {
        cdNotesText.value = client.notes || '';
    }

    // Consultar historial de carreras del backend (Fase 6)
    if (cdRidesTableBody) {
        cdRidesTableBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:18px; color:#64748b;">Cargando historial de carreras...</td></tr>`;
        authFetch(`/api/admin/clients/${clientId}/rides`)
            .then(res => res.json())
            .then(data => {
                const stats = data.stats || {};
                if (cdTotalRides && stats.totalRides !== undefined) cdTotalRides.textContent = stats.totalRides;
                if (cdTotalSpent && stats.totalSpent !== undefined) cdTotalSpent.textContent = `$${stats.totalSpent.toFixed(2)}`;
                if (cdLastRideDate) cdLastRideDate.textContent = stats.lastRide ? new Date(stats.lastRide).toLocaleString() : 'Sin viajes';
                if (cdLastDriver) cdLastDriver.textContent = stats.lastDriver || 'Ninguno';

                const rides = data.rides || [];
                if (rides.length === 0) {
                    cdRidesTableBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:18px; color:#64748b;">No hay carreras registradas para este cliente.</td></tr>`;
                } else {
                    cdRidesTableBody.innerHTML = rides.map(r => `
                        <tr style="border-bottom:1px solid #1e293b;">
                            <td style="padding:10px 12px; color:#cbd5e1;">${escapeHtml(r.date)} <span style="font-size:10px; color:#64748b;">${escapeHtml(r.time)}</span></td>
                            <td style="padding:10px 12px; color:#f8fafc; font-weight:600;">${escapeHtml(r.origin)}</td>
                            <td style="padding:10px 12px; color:#f8fafc; font-weight:600;">${escapeHtml(r.destination)}</td>
                            <td style="padding:10px 12px; color:#38bdf8;">${escapeHtml(r.driver)} <span style="font-size:10px; color:#94a3b8;">(${escapeHtml(r.vehicle)})</span></td>
                            <td style="padding:10px 12px; text-align:right; font-weight:700; color:#10b981;">$${parseFloat(r.fare || 0).toFixed(2)}</td>
                            <td style="padding:10px 12px; text-align:center;"><span style="background:#1e293b; padding:2px 6px; border-radius:4px; font-size:10px; text-transform:uppercase;">${escapeHtml(r.status)}</span></td>
                        </tr>
                    `).join('');
                }
            })
            .catch(err => {
                console.warn('Error fetching client rides:', err);
                cdRidesTableBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:18px; color:#ef4444;">Error al cargar historial.</td></tr>`;
            });
    }

    modal.classList.remove('hidden');
    modal.style.display = 'flex';
};

// Botón + VIAJE desde la ficha del cliente (Fase 7)
document.getElementById('btnCdCreateRide')?.addEventListener('click', () => {
    if (!currentInspectedClient) return;
    const clientId = currentInspectedClient.id;
    const modal = document.getElementById('clientDetailModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
    window.dispatchRideForClient(clientId);
});

// Cerrar Modal Detalle Cliente y Guardar Notas
document.getElementById('btnCloseClientDetail')?.addEventListener('click', () => {
    const modal = document.getElementById('clientDetailModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
        currentInspectedClient = null;
    }
});

document.getElementById('btnSaveClientNotes')?.addEventListener('click', async () => {
    if (!currentInspectedClient) return;
    const notes = document.getElementById('cdNotesText')?.value || '';

    try {
        const res = await authFetch(`/api/admin/clients/${currentInspectedClient.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notes })
        });

        if (!res.ok) throw new Error('Error al guardar notas');
        currentInspectedClient.notes = notes;
        showToast('Notas Guardadas', 'Las observaciones del cliente han sido actualizadas.');
    } catch (err) {
        console.error('Error guardando notas de cliente:', err);
        alert('No se pudo guardar la nota: ' + err.message);
    }
});

// Modal Registrar Nuevo Cliente
export function setupNewClientModal() {
    const modal = document.getElementById('newClientModal');
    if (!modal) return;

    const openBtn = document.getElementById('btnOpenNewClientModal');
    const closeBtns = modal.querySelectorAll('.close-new-client-modal');
    const submitBtn = document.getElementById('btnSaveNewClient');

    const closeModal = () => {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    };

    openBtn?.addEventListener('click', () => {
        modal.classList.remove('hidden');
        modal.style.display = 'flex';
        document.getElementById('newClientName')?.focus();
    });

    closeBtns.forEach(b => b.addEventListener('click', closeModal));
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    submitBtn?.addEventListener('click', async () => {
        const name = document.getElementById('newClientName')?.value?.trim();
        const phone = document.getElementById('newClientPhone')?.value?.trim();
        const address = document.getElementById('newClientAddress')?.value?.trim();
        const notes = document.getElementById('newClientNotes')?.value?.trim();
        const status = document.getElementById('newClientStatus')?.value || 'active';

        if (!name || !phone) {
            alert('Por favor ingresa nombre y teléfono del cliente.');
            return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Guardando...';

        try {
            const res = await authFetch('/api/admin/clients', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, phone, address, notes, status })
            });

            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.error || 'Error al registrar cliente');
            }

            showToast('Cliente Registrado', `¡${name} fue agregado exitosamente a la cartera!`);
            closeModal();

            // Limpiar inputs
            document.getElementById('newClientName').value = '';
            document.getElementById('newClientPhone').value = '';
            document.getElementById('newClientAddress').value = '';
            document.getElementById('newClientNotes').value = '';

            // Refrescar lista
            fetchAndRenderAdminClients();
        } catch (err) {
            console.error('Error registrando cliente:', err);
            alert('No se pudo registrar el cliente: ' + err.message);
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Guardar Cliente';
        }
    });
}

// ============================================
// CONFIGURACIÓN ADMINISTRATIVA Y PEAJES (FASE 4)
// ============================================

let currentSystemConfig = null;
let currentTollsData = [];
let pendingConfigAction = null;

export async function fetchAndRenderAdminConfig() {
    try {
        const res = await authFetch('/api/admin/config');
        if (!res.ok) throw new Error('Error al consultar configuración');
        const data = await res.json();
        currentSystemConfig = data.config;

        renderConfigValues(currentSystemConfig);
        applyConfigRbacPermissions();
    } catch (err) {
        console.error('Error fetching admin config:', err);
        showToast('Error', 'No se pudo cargar la configuración administrativa.');
    }
}

export function renderConfigValues(cfg) {
    if (!cfg) return;
    currentSystemConfig = cfg;

    // 1. Tarifas
    if (cfg.fare) {
        const base = document.getElementById('cfgBaseFare');
        const km = document.getElementById('cfgPricePerKm');
        const min = document.getElementById('cfgPricePerMinute');
        const minimum = document.getElementById('cfgMinimumFare');
        if (base) base.value = Number(cfg.fare.baseFare).toFixed(2);
        if (km) km.value = Number(cfg.fare.pricePerKm).toFixed(2);
        if (min) min.value = Number(cfg.fare.pricePerMinute).toFixed(2);
        if (minimum) minimum.value = Number(cfg.fare.minimumFare).toFixed(2);
    }

    // 2. Espera
    if (cfg.waiting) {
        const freeW = document.getElementById('cfgFreeWaitingMinutes');
        const priceW = document.getElementById('cfgWaitingPricePerMinute');
        if (freeW) freeW.value = cfg.waiting.freeWaitingMinutes;
        if (priceW) priceW.value = Number(cfg.waiting.waitingPricePerMinute).toFixed(2);
    }

    // 3. Comisión
    if (cfg.commission) {
        const rate = document.getElementById('cfgCommissionRate');
        if (rate) rate.value = Number(cfg.commission.commissionRate).toFixed(2);
    }

    // 4. Peajes
    if (Array.isArray(cfg.tolls)) {
        currentTollsData = cfg.tolls;
        renderTollsTable(currentTollsData);
    }

    // 5. Operación
    if (cfg.operation) {
        const timeout = document.getElementById('cfgOfferTimeoutSeconds');
        const lead = document.getElementById('cfgDefaultLeadTimeMinutes');
        if (timeout) timeout.value = cfg.operation.offerTimeoutSeconds;
        if (lead) lead.value = cfg.operation.defaultLeadTimeMinutes;
    }
}

export function applyConfigRbacPermissions() {
    const isAdmin = (currentUserRole === 'admin');
    const rbacBadge = document.getElementById('configRbacBadge');
    const roleText = document.getElementById('configRbacRoleText');
    const resetBtn = document.getElementById('btnResetConfigDefaults');
    const addTollBtn = document.getElementById('btnOpenAddTollModal');

    if (roleText) {
        roleText.textContent = isAdmin ? 'ROL: ADMIN' : `ROL: ${currentUserRole.toUpperCase()} (SOLO LECTURA)`;
    }
    if (rbacBadge) {
        const dot = rbacBadge.querySelector('span:first-child');
        if (dot) dot.style.background = isAdmin ? '#10b981' : '#f59e0b';
    }

    // Deshabilitar o habilitar inputs y botones de guardado
    const inputs = document.querySelectorAll('#viewConfig input, #viewConfig select');
    inputs.forEach(input => {
        input.disabled = !isAdmin;
        input.style.opacity = isAdmin ? '1' : '0.75';
    });

    const saveBtns = document.querySelectorAll('#viewConfig .btn-save-config');
    saveBtns.forEach(btn => {
        btn.disabled = !isAdmin;
        btn.style.opacity = isAdmin ? '1' : '0.4';
        btn.style.cursor = isAdmin ? 'pointer' : 'not-allowed';
        if (!isAdmin) {
            btn.title = 'Requiere permisos de Administrador para modificar';
        } else {
            btn.removeAttribute('title');
        }
    });

    if (resetBtn) {
        resetBtn.disabled = !isAdmin;
        resetBtn.style.opacity = isAdmin ? '1' : '0.4';
        resetBtn.style.cursor = isAdmin ? 'pointer' : 'not-allowed';
    }
    if (addTollBtn) {
        addTollBtn.style.display = isAdmin ? 'flex' : 'none';
    }
}

export async function fetchAndRenderAdminTolls() {
    try {
        const res = await authFetch('/api/admin/tolls');
        if (!res.ok) throw new Error('Error al consultar peajes');
        const data = await res.json();
        currentTollsData = Array.isArray(data) ? data : (data.tolls || []);
        renderTollsTable(currentTollsData);
    } catch (err) {
        console.error('Error fetching tolls:', err);
    }
}

export function renderTollsTable(tolls) {
    const tbody = document.getElementById('configTollsTableBody');
    if (!tbody) return;

    if (!Array.isArray(tolls) || tolls.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="4" style="text-align:center; padding:32px; color:#64748b;">
                    No hay peajes predefinidos registrados en el sistema.
                </td>
            </tr>
        `;
        return;
    }

    const isAdmin = (currentUserRole === 'admin');

    tbody.innerHTML = tolls.map(toll => {
        const statusBadge = toll.active
            ? `<span style="background:rgba(16,185,129,0.15); color:#10b981; border:1px solid #10b981; padding:2px 8px; border-radius:6px; font-size:11px; font-weight:700;">ACTIVO</span>`
            : `<span style="background:rgba(239,68,68,0.15); color:#ef4444; border:1px solid #ef4444; padding:2px 8px; border-radius:6px; font-size:11px; font-weight:700;">INACTIVO</span>`;

        const actionButtons = isAdmin ? `
            <div style="display:flex; justify-content:flex-end; gap:6px;">
                <button type="button" class="btn-toggle-toll" data-id="${escapeHtml(toll.id)}" data-active="${toll.active ? 'false' : 'true'}" style="background:#0f172a; border:1px solid #334155; color:#94a3b8; padding:5px 9px; border-radius:6px; font-size:11px; cursor:pointer;" title="${toll.active ? 'Desactivar' : 'Activar'}">
                    ${toll.active ? 'Desactivar' : 'Activar'}
                </button>
                <button type="button" class="btn-edit-toll" data-id="${escapeHtml(toll.id)}" data-name="${escapeHtml(toll.name)}" data-amount="${toll.amount}" data-active="${toll.active}" style="background:#2563eb; color:#fff; border:none; padding:5px 9px; border-radius:6px; font-size:11px; font-weight:600; cursor:pointer;">
                    Editar
                </button>
                <button type="button" class="btn-delete-toll" data-id="${escapeHtml(toll.id)}" data-name="${escapeHtml(toll.name)}" style="background:#dc2626; color:#fff; border:none; padding:5px 9px; border-radius:6px; font-size:11px; font-weight:600; cursor:pointer;">
                    Eliminar
                </button>
            </div>
        ` : `<span style="color:#64748b; font-size:11px;">Solo lectura</span>`;

        return `
            <tr style="border-bottom:1px solid #1e293b; transition:background 0.15s;" onmouseover="this.style.background='rgba(30, 41, 59, 0.4)'" onmouseout="this.style.background='transparent'">
                <td style="padding:14px 16px; font-weight:600; color:#f8fafc;">
                    ${escapeHtml(toll.name)}
                </td>
                <td style="padding:14px 16px; font-weight:700; color:#38bdf8; font-size:14px;">
                    $${Number(toll.amount).toFixed(2)}
                </td>
                <td style="padding:14px 16px;">
                    ${statusBadge}
                </td>
                <td style="padding:14px 16px; text-align:right;">
                    ${actionButtons}
                </td>
            </tr>
        `;
    }).join('');

    if (isAdmin) {
        tbody.querySelectorAll('.btn-toggle-toll').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.getAttribute('data-id');
                const active = btn.getAttribute('data-active') === 'true';
                try {
                    const res = await authFetch(`/api/admin/tolls/${id}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ active })
                    });
                    if (!res.ok) throw new Error('Error al cambiar estado del peaje');
                    fetchAndRenderAdminTolls();
                    showToast('Peaje Actualizado', `Estado cambiado a ${active ? 'Activo' : 'Inactivo'}`);
                } catch (err) {
                    alert('Error: ' + err.message);
                }
            });
        });

        tbody.querySelectorAll('.btn-edit-toll').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const name = btn.getAttribute('data-name');
                const amount = btn.getAttribute('data-amount');
                const active = btn.getAttribute('data-active') === 'true';
                openTollModal({ id, name, amount, active });
            });
        });

        tbody.querySelectorAll('.btn-delete-toll').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.getAttribute('data-id');
                const name = btn.getAttribute('data-name');
                if (!confirm(`¿Eliminar definitivamente el peaje "${name}" del catálogo?`)) return;
                try {
                    const res = await authFetch(`/api/admin/tolls/${id}`, {
                        method: 'DELETE'
                    });
                    if (!res.ok) throw new Error('Error al eliminar peaje');
                    fetchAndRenderAdminTolls();
                    showToast('Peaje Eliminado', `El peaje "${name}" fue retirado del catálogo.`);
                } catch (err) {
                    alert('Error: ' + err.message);
                }
            });
        });
    }
}

function openTollModal(toll = null) {
    const modal = document.getElementById('tollModal');
    const title = document.getElementById('tollModalTitle');
    const formId = document.getElementById('tollFormId');
    const formName = document.getElementById('tollFormName');
    const formAmount = document.getElementById('tollFormAmount');
    const formActive = document.getElementById('tollFormActive');

    if (!modal) return;

    if (toll) {
        if (title) title.innerHTML = `<i data-lucide="milestone"></i> Editar Peaje Predefinido`;
        if (formId) formId.value = toll.id;
        if (formName) formName.value = toll.name;
        if (formAmount) formAmount.value = toll.amount;
        if (formActive) formActive.value = String(toll.active);
    } else {
        if (title) title.innerHTML = `<i data-lucide="milestone"></i> Agregar Peaje Predefinido`;
        if (formId) formId.value = '';
        if (formName) formName.value = '';
        if (formAmount) formAmount.value = '';
        if (formActive) formActive.value = 'true';
    }

    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    formName?.focus();
    if (window.lucide) window.lucide.createIcons();
}

function closeTollModal() {
    const modal = document.getElementById('tollModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
}

export async function fetchAndRenderConfigAuditLogs() {
    const tbody = document.getElementById('configAuditTableBody');
    if (!tbody) return;

    try {
        tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:24px; color:#64748b;">Cargando registros...</td></tr>`;
        const res = await authFetch('/api/admin/audit-logs?targetType=config&limit=50');
        if (!res.ok) throw new Error('Error al consultar historial de auditoría');
        const logs = await res.json();

        if (!Array.isArray(logs) || logs.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:24px; color:#64748b;">No hay registros de auditoría de configuración registrados.</td></tr>`;
            return;
        }

        tbody.innerHTML = logs.map(entry => {
            const dateStr = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '-';
            const actorName = entry.actor?.name || entry.actor?.email || 'admin';
            const actorRole = (entry.actor?.role || 'admin').toUpperCase();

            let actionBadge = `<span style="background:#1e293b; color:#94a3b8; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:700;">${escapeHtml(entry.action)}</span>`;
            if (entry.action === 'CONFIG_UPDATED') {
                actionBadge = `<span style="background:rgba(56,189,248,0.15); color:#38bdf8; border:1px solid #38bdf8; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:700;">CONFIG ACTUALIZADA</span>`;
            } else if (entry.action === 'CONFIG_RESET_DEFAULTS') {
                actionBadge = `<span style="background:rgba(239,68,68,0.15); color:#ef4444; border:1px solid #ef4444; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:700;">VALORES POR DEFECTO</span>`;
            } else if (entry.action && entry.action.startsWith('TOLL_')) {
                actionBadge = `<span style="background:rgba(16,185,129,0.15); color:#10b981; border:1px solid #10b981; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:700;">${escapeHtml(entry.action)}</span>`;
            }

            return `
                <tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:12px 16px; font-size:12px; color:#94a3b8; white-space:nowrap;">${dateStr}</td>
                    <td style="padding:12px 16px; font-size:12px;">
                        <span style="font-weight:600; color:#f8fafc;">${escapeHtml(actorName)}</span>
                        <span style="font-size:10px; color:#64748b; margin-left:4px;">(${actorRole})</span>
                    </td>
                    <td style="padding:12px 16px;">${actionBadge}</td>
                    <td style="padding:12px 16px; font-size:12px; color:#cbd5e1;">${escapeHtml(entry.observations || JSON.stringify(entry.details || {}))}</td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:24px; color:#ef4444;">Error cargando auditoría: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function openConfigConfirmModal(message, onConfirmCallback) {
    const modal = document.getElementById('configConfirmModal');
    const msgEl = document.getElementById('configConfirmMessage');
    if (!modal) return;

    if (msgEl) msgEl.textContent = message;
    pendingConfigAction = onConfirmCallback;

    modal.classList.remove('hidden');
    modal.style.display = 'flex';
}

function closeConfigConfirmModal() {
    const modal = document.getElementById('configConfirmModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
    pendingConfigAction = null;
}

export function setupAdminConfigModule() {
    // 1. Pestañas de configuración
    const tabBtns = document.querySelectorAll('.config-tab-btn');
    const tabContents = {
        fares: document.getElementById('configTabFares'),
        waiting: document.getElementById('configTabWaiting'),
        commission: document.getElementById('configTabCommission'),
        tolls: document.getElementById('configTabTolls'),
        operation: document.getElementById('configTabOperation'),
        audit: document.getElementById('configTabAudit')
    };

    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetTab = btn.getAttribute('data-tab');

            tabBtns.forEach(b => {
                b.classList.remove('active');
                b.style.background = '#1e293b';
                b.style.color = '#94a3b8';
            });
            btn.classList.add('active');
            btn.style.background = '#2563eb';
            btn.style.color = '#fff';

            Object.entries(tabContents).forEach(([tabKey, el]) => {
                if (el) el.style.display = (tabKey === targetTab) ? 'block' : 'none';
            });

            if (targetTab === 'tolls') {
                fetchAndRenderAdminTolls();
            } else if (targetTab === 'audit') {
                fetchAndRenderConfigAuditLogs();
            }
        });
    });

    // 2. Modal confirmación listeners
    document.getElementById('btnCancelConfigConfirm')?.addEventListener('click', closeConfigConfirmModal);
    document.getElementById('btnAcceptConfigConfirm')?.addEventListener('click', async () => {
        if (typeof pendingConfigAction === 'function') {
            const action = pendingConfigAction;
            closeConfigConfirmModal();
            await action();
        }
    });

    // 3. Formulario Tarifas
    document.getElementById('formConfigFares')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const baseFare = parseFloat(document.getElementById('cfgBaseFare')?.value);
        const pricePerKm = parseFloat(document.getElementById('cfgPricePerKm')?.value);
        const pricePerMinute = parseFloat(document.getElementById('cfgPricePerMinute')?.value);
        const minimumFare = parseFloat(document.getElementById('cfgMinimumFare')?.value);

        if (isNaN(baseFare) || isNaN(pricePerKm) || isNaN(pricePerMinute) || isNaN(minimumFare)) {
            alert('Por favor completa todos los campos de tarifas con valores numéricos válidos.');
            return;
        }

        openConfigConfirmModal(
            `¿Confirmas actualizar las tarifas oficiales a: Base $${baseFare.toFixed(2)}, $${pricePerKm.toFixed(2)}/km, $${pricePerMinute.toFixed(2)}/min, Mínima $${minimumFare.toFixed(2)}?`,
            async () => {
                try {
                    const res = await authFetch('/api/admin/config', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            fare: { baseFare, pricePerKm, pricePerMinute, minimumFare },
                            reason: `Tarifas actualizadas por administración: Base=$${baseFare}, KM=$${pricePerKm}, Min=$${pricePerMinute}, Minima=$${minimumFare}`
                        })
                    });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Error al guardar tarifas');
                    }
                    showToast('Tarifas Actualizadas', 'Los nuevos parámetros de tarifas ya están vigentes para nuevas carreras.');
                    fetchAndRenderAdminConfig();
                } catch (err) {
                    alert('Error guardando tarifas: ' + err.message);
                }
            }
        );
    });

    // 4. Formulario Tiempo de Espera
    document.getElementById('formConfigWaiting')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const freeWaitingMinutes = parseInt(document.getElementById('cfgFreeWaitingMinutes')?.value, 10);
        const waitingPricePerMinute = parseFloat(document.getElementById('cfgWaitingPricePerMinute')?.value);

        if (isNaN(freeWaitingMinutes) || isNaN(waitingPricePerMinute)) {
            alert('Por favor completa los campos de tiempo de espera con valores numéricos válidos.');
            return;
        }

        openConfigConfirmModal(
            `¿Confirmas actualizar las reglas de espera a: ${freeWaitingMinutes} min gratis de cortesía y $${waitingPricePerMinute.toFixed(2)} por minuto cobrable?`,
            async () => {
                try {
                    const res = await authFetch('/api/admin/config', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            waiting: { freeWaitingMinutes, waitingPricePerMinute },
                            reason: `Reglas de espera actualizadas: ${freeWaitingMinutes} min cortesía, $${waitingPricePerMinute}/min posterior`
                        })
                    });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Error al guardar reglas de espera');
                    }
                    showToast('Espera Actualizada', 'Las nuevas reglas de tiempo de espera han sido guardadas.');
                    fetchAndRenderAdminConfig();
                } catch (err) {
                    alert('Error guardando tiempo de espera: ' + err.message);
                }
            }
        );
    });

    // 5. Formulario Comisión
    document.getElementById('formConfigCommission')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const commissionRate = parseFloat(document.getElementById('cfgCommissionRate')?.value);

        if (isNaN(commissionRate) || commissionRate < 0 || commissionRate > 100) {
            alert('El porcentaje de comisión debe ser un número válido entre 0.00% y 100.00%.');
            return;
        }

        openConfigConfirmModal(
            `¿Confirmas actualizar la comisión oficial de TaxiPro a ${commissionRate.toFixed(2)}%? Se aplicará a todos los nuevos viajes completados.`,
            async () => {
                try {
                    const res = await authFetch('/api/admin/config', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            commission: { commissionRate },
                            reason: `Comisión oficial de plataforma actualizada a ${commissionRate.toFixed(2)}%`
                        })
                    });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Error al guardar comisión');
                    }
                    showToast('Comisión Actualizada', `La comisión oficial ahora es ${commissionRate.toFixed(2)}%.`);
                    fetchAndRenderAdminConfig();
                } catch (err) {
                    alert('Error guardando comisión: ' + err.message);
                }
            }
        );
    });

    // 6. Formulario Operación
    document.getElementById('formConfigOperation')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const offerTimeoutSeconds = parseInt(document.getElementById('cfgOfferTimeoutSeconds')?.value, 10);
        const defaultLeadTimeMinutes = parseInt(document.getElementById('cfgDefaultLeadTimeMinutes')?.value, 10);

        if (isNaN(offerTimeoutSeconds) || isNaN(defaultLeadTimeMinutes)) {
            alert('Por favor completa los parámetros operativos con valores válidos.');
            return;
        }

        openConfigConfirmModal(
            `¿Confirmas actualizar los parámetros operativos: Timeout de oferta ${offerTimeoutSeconds}s, Lead time reservas ${defaultLeadTimeMinutes} min?`,
            async () => {
                try {
                    const res = await authFetch('/api/admin/config', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            operation: { offerTimeoutSeconds, defaultLeadTimeMinutes },
                            reason: `Parámetros operativos actualizados: timeout=${offerTimeoutSeconds}s, leadTime=${defaultLeadTimeMinutes}m`
                        })
                    });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Error al guardar operación');
                    }
                    showToast('Operación Actualizada', 'Los parámetros operativos han sido actualizados.');
                    fetchAndRenderAdminConfig();
                } catch (err) {
                    alert('Error guardando operación: ' + err.message);
                }
            }
        );
    });

    // 7. Botón Restaurar Valores Predeterminados
    document.getElementById('btnResetConfigDefaults')?.addEventListener('click', () => {
        openConfigConfirmModal(
            '⚠️ ¿RESTAURAR TODOS LOS PARÁMETROS DEL SISTEMA A SUS VALORES PREDETERMINADOS OFICIALES? Tarifas ($3.00 base, $1.40/km, $0.30/min, $8.00 min), Espera (5 min gratis, $0.30/min), Comisión (35%). Esta acción no altera carreras previas ni snapshots.',
            async () => {
                try {
                    const res = await authFetch('/api/admin/config/reset', { method: 'POST' });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        throw new Error(err.error || 'Error al restaurar valores por defecto');
                    }
                    showToast('Valores Restaurados', 'Se han restablecido los valores predeterminados oficiales.');
                    fetchAndRenderAdminConfig();
                } catch (err) {
                    alert('Error restaurando valores: ' + err.message);
                }
            }
        );
    });

    // 8. Tolls modal & form
    document.getElementById('btnOpenAddTollModal')?.addEventListener('click', () => openTollModal(null));
    document.querySelectorAll('.close-toll-modal').forEach(btn => btn.addEventListener('click', closeTollModal));

    document.getElementById('tollForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('tollFormId')?.value;
        const name = document.getElementById('tollFormName')?.value?.trim();
        const amount = parseFloat(document.getElementById('tollFormAmount')?.value);
        const active = document.getElementById('tollFormActive')?.value === 'true';

        if (!name || isNaN(amount) || amount < 0) {
            alert('Por favor ingresa un nombre y un monto válido mayor o igual a 0.');
            return;
        }

        try {
            const url = id ? `/api/admin/tolls/${id}` : '/api/admin/tolls';
            const method = id ? 'PUT' : 'POST';
            const res = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, amount, active })
            });

            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || 'Error al guardar peaje');
            }

            closeTollModal();
            fetchAndRenderAdminTolls();
            showToast('Peaje Guardado', `El peaje "${name}" fue guardado exitosamente.`);
        } catch (err) {
            alert('Error guardando peaje: ' + err.message);
        }
    });

    // 9. Auditoría botón refrescar
    document.getElementById('btnRefreshConfigAudit')?.addEventListener('click', fetchAndRenderConfigAuditLogs);
}

// ============================================
// MÓDULO DE REPORTES Y ESTADÍSTICAS (FASE 5)
// ============================================

export const reportsState = {
    preset: 'today',
    startDate: null,
    endDate: null,
    status: 'all',
    driverId: 'all',
    paymentMethod: 'all',
    search: '',
    ridesPage: 1,
    ridesLimit: 15,
    currentTab: 'dashboard',
    driversLoaded: false
};

function getReportsQueryParams(extra = {}) {
    const params = new URLSearchParams();
    if (reportsState.preset) params.set('preset', reportsState.preset);
    if (reportsState.preset === 'custom') {
        if (reportsState.startDate) params.set('startDate', reportsState.startDate);
        if (reportsState.endDate) params.set('endDate', reportsState.endDate);
    }
    if (reportsState.status && reportsState.status !== 'all') params.set('status', reportsState.status);
    if (reportsState.driverId && reportsState.driverId !== 'all') params.set('driverId', reportsState.driverId);
    if (reportsState.paymentMethod && reportsState.paymentMethod !== 'all') params.set('paymentMethod', reportsState.paymentMethod);
    if (reportsState.search) params.set('search', reportsState.search);

    for (const [k, v] of Object.entries(extra)) {
        if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    return params;
}

async function downloadReportFile(endpoint, defaultFilename) {
    try {
        showToast('Generando Exportación', 'Preparando archivo descargable...');
        const params = getReportsQueryParams();
        const url = `${endpoint}?${params.toString()}`;
        const res = await authFetch(url);

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Error al exportar reporte');
        }

        const blob = await res.blob();
        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;

        // Extraer nombre de archivo del header Content-Disposition si existe
        let filename = defaultFilename;
        const disposition = res.headers.get('Content-Disposition');
        if (disposition && disposition.indexOf('filename=') !== -1) {
            const matches = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/.exec(disposition);
            if (matches != null && matches[1]) {
                filename = matches[1].replace(/['"]/g, '');
            }
        }

        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(downloadUrl);

        showToast('Descarga Completa', `Archivo ${filename} descargado exitosamente.`);
    } catch (err) {
        console.error('Error en descarga de reporte:', err);
        alert('Error al descargar archivo: ' + err.message);
    }
}

export async function fetchAndRenderReportsData() {
    try {
        const params = getReportsQueryParams();
        const res = await authFetch(`/api/reports/summary?${params.toString()}`);
        if (!res.ok) throw new Error('Error al cargar resumen de reportes');
        const data = await res.json();

        // 1. Actualizar rango en UI
        const rangeTextEl = document.getElementById('repCurrentRangeText');
        if (rangeTextEl && data.range) {
            rangeTextEl.textContent = data.range.label || reportsState.preset;
        }

        // 2. Tarjetas KPI Principales
        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        const totalRides = data.totalRides || 0;
        const completedRides = data.completedRides || 0;
        const cancelledRides = data.cancelledRides || 0;
        const grossRevenue = data.grossRevenue || 0.00;
        const platformFee = data.platformFee || 0.00;
        const driverEarnings = data.driverEarnings || 0.00;
        const averageTicket = data.averageTicket || 0.00;
        const tollsRevenue = data.tollsRevenue || 0.00;
        const waitingTimeRevenue = data.waitingTimeRevenue || 0.00;
        const totalWaitingMinutes = data.totalWaitingMinutes || 0;
        const platformMargin = data.platformMargin || 0.0;

        setText('kpiTotalRides', totalRides.toLocaleString());
        setText('kpiCompletedRides', `${completedRides.toLocaleString()} completados`);
        setText('kpiCancelledRides', `${cancelledRides.toLocaleString()} cancelados`);
        setText('kpiGrossRevenue', `$${grossRevenue.toFixed(2)}`);
        setText('kpiPlatformFee', `$${platformFee.toFixed(2)}`);
        setText('kpiPlatformMargin', `${platformMargin.toFixed(1)}% margen`);
        setText('kpiDriverEarnings', `$${driverEarnings.toFixed(2)}`);
        setText('kpiAverageTicket', `$${averageTicket.toFixed(2)}`);
        setText('kpiTollsTotal', `Peajes: $${tollsRevenue.toFixed(2)}`);
        setText('kpiWaitingTotal', `Espera: $${waitingTimeRevenue.toFixed(2)}`);
        setText('kpiWaitingMinutes', `${totalWaitingMinutes} min facturados`);

        // Badges de pestañas
        setText('repTabRidesBadge', totalRides.toLocaleString());

        // 3. Renderizar Dashboard General (Eficiencia y composición)
        const completionRate = totalRides > 0 ? ((completedRides / totalRides) * 100) : 0;
        const rateEl = document.getElementById('repCompletionRate');
        if (rateEl) rateEl.textContent = `${completionRate.toFixed(1)}%`;
        const barEl = document.getElementById('repCompletionBar');
        if (barEl) barEl.style.width = `${Math.min(100, Math.max(0, completionRate))}%`;

        setText('dashCountCompleted', completedRides.toLocaleString());
        setText('dashCountCancelled', cancelledRides.toLocaleString());
        setText('dashCountOther', (totalRides - completedRides - cancelledRides).toLocaleString());

        // Desglose de componentes económicos en Dashboard
        const fareComponents = data.fareComponents || {};
        setText('dashCompBaseFare', `$${(fareComponents.baseFare || 0).toFixed(2)}`);
        setText('dashCompDistanceTime', `$${(fareComponents.distanceTimeFare || 0).toFixed(2)}`);
        setText('dashCompWaitFare', `$${waitingTimeRevenue.toFixed(2)}`);
        setText('dashCompTolls', `$${tollsRevenue.toFixed(2)}`);
        setText('dashCompGrossTotal', `$${grossRevenue.toFixed(2)}`);

        // Poblar Top Conductores en Dashboard
        renderDashboardTopDrivers(data.topDrivers || []);

        // Poblar Top Clientes en Dashboard
        renderDashboardTopClients(data.topClients || []);

        // Poblar selector de conductores si aún no tiene opciones
        populateDriversSelectFilter();

        // 4. Renderizar contenido específico de la pestaña activa
        if (reportsState.currentTab === 'rides') {
            fetchAndRenderReportsRides();
        } else if (reportsState.currentTab === 'financial') {
            fetchAndRenderReportsFinancial();
        } else if (reportsState.currentTab === 'drivers') {
            fetchAndRenderReportsDrivers();
        } else if (reportsState.currentTab === 'clients') {
            fetchAndRenderReportsClients();
        } else if (reportsState.currentTab === 'payments') {
            fetchAndRenderReportsPayments();
        }
    } catch (err) {
        console.error('Error fetching reports data:', err);
        showToast('Error', 'No se pudieron consultar las estadísticas.');
    }
}

function renderDashboardTopDrivers(topDrivers) {
    const listEl = document.getElementById('dashTopDriversList');
    if (!listEl) return;

    if (!Array.isArray(topDrivers) || topDrivers.length === 0) {
        listEl.innerHTML = `<div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">Sin viajes en el período seleccionado.</div>`;
        return;
    }

    listEl.innerHTML = topDrivers.slice(0, 5).map((d, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; background:#0f172a; padding:8px 12px; border-radius:8px; border:1px solid #1e293b;">
            <div style="display:flex; align-items:center; gap:8px;">
                <span style="background:#1e293b; color:#f59e0b; font-weight:800; font-size:10px; width:20px; height:20px; border-radius:50%; display:flex; align-items:center; justify-content:center;">${idx + 1}</span>
                <div>
                    <div style="font-weight:700; color:#f8fafc; font-size:12px;">${escapeHtml(d.driverName || 'Conductor')}</div>
                    <div style="font-size:10px; color:#94a3b8;">${d.completedRides || 0} viajes completados</div>
                </div>
            </div>
            <div style="text-align:right;">
                <div style="font-weight:700; color:#10b981; font-size:12px;">$${(d.grossRevenue || 0).toFixed(2)}</div>
                <div style="font-size:10px; color:#a855f7;">$${(d.driverEarnings || 0).toFixed(2)} neto</div>
            </div>
        </div>
    `).join('');
}

function renderDashboardTopClients(topClients) {
    const listEl = document.getElementById('dashTopClientsList');
    if (!listEl) return;

    if (!Array.isArray(topClients) || topClients.length === 0) {
        listEl.innerHTML = `<div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">Sin clientes registrados en el período.</div>`;
        return;
    }

    listEl.innerHTML = topClients.slice(0, 5).map((c, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; background:#0f172a; padding:8px 12px; border-radius:8px; border:1px solid #1e293b;">
            <div style="display:flex; align-items:center; gap:8px;">
                <span style="background:#1e293b; color:#a855f7; font-weight:800; font-size:10px; width:20px; height:20px; border-radius:50%; display:flex; align-items:center; justify-content:center;">${idx + 1}</span>
                <div>
                    <div style="font-weight:700; color:#f8fafc; font-size:12px;">${escapeHtml(c.clientName || 'Cliente')}</div>
                    <div style="font-size:10px; color:#94a3b8;">${c.totalRides || 0} viajes solicitados</div>
                </div>
            </div>
            <div style="text-align:right;">
                <div style="font-weight:700; color:#f8fafc; font-size:12px;">$${(c.totalSpent || 0).toFixed(2)}</div>
                <div style="font-size:10px; color:#94a3b8;">${escapeHtml(c.phone || '')}</div>
            </div>
        </div>
    `).join('');
}

async function populateDriversSelectFilter() {
    if (reportsState.driversLoaded) return;
    const select = document.getElementById('repFilterDriver');
    if (!select) return;

    try {
        const res = await authFetch('/api/admin/drivers');
        if (res.ok) {
            const data = await res.json();
            const list = Array.isArray(data) ? data : (data.drivers || []);
            list.forEach(d => {
                const opt = document.createElement('option');
                opt.value = d.id;
                opt.textContent = `${d.name || 'Conductor'} (${d.phone || d.id.slice(0,6)})`;
                select.appendChild(opt);
            });
            reportsState.driversLoaded = true;
        }
    } catch (e) {
        console.warn("No se pudo cargar la lista de conductores para el filtro:", e);
    }
}

export async function fetchAndRenderReportsRides() {
    const tbody = document.getElementById('repRidesTableBody');
    if (!tbody) return;

    try {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:32px; color:#64748b;">Consultando viajes...</td></tr>`;
        const params = getReportsQueryParams({
            page: reportsState.ridesPage,
            limit: reportsState.ridesLimit,
            search: reportsState.search
        });

        const res = await authFetch(`/api/reports/rides?${params.toString()}`);
        if (!res.ok) throw new Error('Error al obtener lista de viajes');
        const data = await res.json();

        const rides = data.rides || [];
        const total = data.total || 0;
        const page = data.page || 1;
        const totalPages = data.totalPages || 1;

        // Actualizar badges e info de paginación
        const badgeEl = document.getElementById('repTabRidesBadge');
        if (badgeEl) badgeEl.textContent = total.toLocaleString();

        const infoEl = document.getElementById('repRidesPaginationInfo');
        if (infoEl) {
            const startIdx = total === 0 ? 0 : ((page - 1) * reportsState.ridesLimit) + 1;
            const endIdx = Math.min(page * reportsState.ridesLimit, total);
            infoEl.textContent = `Mostrando ${startIdx} - ${endIdx} de ${total} viajes`;
        }

        const pageNumEl = document.getElementById('repRidesPageNum');
        if (pageNumEl) pageNumEl.textContent = `Pág. ${page} de ${totalPages || 1}`;

        const prevBtn = document.getElementById('btnRepRidesPrev');
        const nextBtn = document.getElementById('btnRepRidesNext');
        if (prevBtn) prevBtn.disabled = page <= 1;
        if (nextBtn) nextBtn.disabled = page >= totalPages;

        if (rides.length === 0) {
            tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:32px; color:#64748b;">No se encontraron viajes con los filtros seleccionados.</td></tr>`;
            return;
        }

        tbody.innerHTML = rides.map(r => {
            const dateStr = (r.completedAt || r.createdAt) ? new Date(r.completedAt || r.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '-';
            const pickupAddr = (typeof r.pickup === 'string' ? r.pickup : r.pickup?.address) || 'N/A';
            const destAddr = (typeof r.destination === 'string' ? r.destination : r.destination?.address) || 'N/A';

            let fareVal = (typeof r.fare === 'number') ? r.fare : parseFloat(String(r.fare || '').replace(/[^0-9.-]/g, ''));
            if (isNaN(fareVal)) fareVal = 0.00;

            const feeVal = (typeof r.platformFee === 'number') ? r.platformFee : (parseFloat(r.platformFee) || 0.00);
            const earnVal = (typeof r.driverEarnings === 'number') ? r.driverEarnings : (parseFloat(r.driverEarnings) || 0.00);

            // Badges de estado
            let statusBadge = `<span style="background:#1e293b; color:#94a3b8; padding:3px 8px; border-radius:6px; font-weight:700; font-size:10px;">${escapeHtml(r.status || 'N/A')}</span>`;
            if (r.status === 'completed') {
                statusBadge = `<span style="background:rgba(16,185,129,0.15); color:#10b981; border:1px solid #10b981; padding:3px 8px; border-radius:6px; font-weight:700; font-size:10px;">COMPLETADO</span>`;
            } else if (r.status === 'cancelled') {
                statusBadge = `<span style="background:rgba(239,68,68,0.15); color:#ef4444; border:1px solid #ef4444; padding:3px 8px; border-radius:6px; font-weight:700; font-size:10px;">CANCELADO</span>`;
            } else if (r.status === 'in_progress') {
                statusBadge = `<span style="background:rgba(56,189,248,0.15); color:#38bdf8; border:1px solid #38bdf8; padding:3px 8px; border-radius:6px; font-weight:700; font-size:10px;">EN CURSO</span>`;
            }

            const driverName = r.driverSnapshot?.name || r.driverName || (r.assignedDriverId ? `ID: ${r.assignedDriverId.slice(0,6)}` : 'Sin Conductor');
            const clientName = r.customerName || r.customer?.name || 'Cliente';

            return `
                <tr style="border-bottom:1px solid #1e293b; hover:background:#0f172a;">
                    <td style="padding:10px 14px; font-family:monospace; font-size:11px; color:#38bdf8;">${escapeHtml(String(r.id || '').slice(0, 10))}</td>
                    <td style="padding:10px 14px; white-space:nowrap; color:#94a3b8; font-size:11px;">${dateStr}</td>
                    <td style="padding:10px 14px; font-weight:600; color:#f8fafc;">${escapeHtml(clientName)}</td>
                    <td style="padding:10px 14px; color:#cbd5e1;">${escapeHtml(driverName)}</td>
                    <td style="padding:10px 14px; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#94a3b8;" title="${escapeHtml(pickupAddr)} &rarr; ${escapeHtml(destAddr)}">
                        <span>${escapeHtml(pickupAddr.slice(0, 20))}... &rarr; ${escapeHtml(destAddr.slice(0, 20))}...</span>
                    </td>
                    <td style="padding:10px 14px; text-align:right; font-weight:700; color:#10b981;">$${fareVal.toFixed(2)}</td>
                    <td style="padding:10px 14px; text-align:right; font-weight:600; color:#38bdf8;">$${feeVal.toFixed(2)}</td>
                    <td style="padding:10px 14px; text-align:right; font-weight:600; color:#a855f7;">$${earnVal.toFixed(2)}</td>
                    <td style="padding:10px 14px; text-align:center; font-size:11px; color:#94a3b8;">${escapeHtml(r.paymentMethod || 'cash')}</td>
                    <td style="padding:10px 14px; text-align:center;">${statusBadge}</td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:24px; color:#ef4444;">Error cargando viajes: ${escapeHtml(err.message)}</td></tr>`;
    }
}

export async function fetchAndRenderReportsFinancial() {
    try {
        const params = getReportsQueryParams();
        const res = await authFetch(`/api/reports/financial?${params.toString()}`);
        if (!res.ok) throw new Error('Error al cargar reporte financiero');
        const data = await res.json();

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        setText('finGrossRevenue', `$${(data.grossRevenue || 0).toFixed(2)}`);
        setText('finDriverEarnings', `$${(data.driverEarnings || 0).toFixed(2)}`);
        setText('finPlatformFee', `$${(data.platformFee || 0).toFixed(2)}`);
        setText('finWaitingTimeRevenue', `$${(data.waitingTimeRevenue || 0).toFixed(2)}`);
        setText('finTollsRevenue', `$${(data.tollsRevenue || 0).toFixed(2)}`);
        setText('finEffectiveRate', `${(data.effectiveCommissionRate || 0).toFixed(2)}%`);

        // Desglose cronológico
        const tbody = document.getElementById('finTimelineTableBody');
        if (tbody) {
            const timeline = data.timeline || [];
            if (timeline.length === 0) {
                tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:20px; color:#64748b;">No hay movimientos en el período seleccionado.</td></tr>`;
            } else {
                tbody.innerHTML = timeline.map(t => `
                    <tr style="border-bottom:1px solid #1e293b;">
                        <td style="padding:8px 10px; font-weight:600; color:#f8fafc;">${escapeHtml(t.date || '-')}</td>
                        <td style="padding:8px 10px; text-align:center; color:#94a3b8;">${t.ridesCount || 0}</td>
                        <td style="padding:8px 10px; text-align:right; font-weight:700; color:#10b981;">$${(t.grossRevenue || 0).toFixed(2)}</td>
                        <td style="padding:8px 10px; text-align:right; font-weight:600; color:#38bdf8;">$${(t.platformFee || 0).toFixed(2)}</td>
                        <td style="padding:8px 10px; text-align:right; font-weight:600; color:#a855f7;">$${(t.driverEarnings || 0).toFixed(2)}</td>
                    </tr>
                `).join('');
            }
        }
    } catch (err) {
        console.error('Error fetching financial report:', err);
    }
}

export async function fetchAndRenderReportsDrivers() {
    const tbody = document.getElementById('repDriversTableBody');
    if (!tbody) return;

    try {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:32px; color:#64748b;">Cargando conductores...</td></tr>`;
        const params = getReportsQueryParams({ search: document.getElementById('repDriverSearchInput')?.value?.trim() });
        const res = await authFetch(`/api/reports/drivers?${params.toString()}`);
        if (!res.ok) throw new Error('Error al consultar conductores');
        const data = await res.json();
        const drivers = data.drivers || [];

        const countEl = document.getElementById('repDriversCountLabel');
        if (countEl) countEl.textContent = `${drivers.length} conductores con actividad`;
        const badgeEl = document.getElementById('repTabDriversBadge');
        if (badgeEl) badgeEl.textContent = drivers.length.toLocaleString();

        if (drivers.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:32px; color:#64748b;">No hay datos de conductores en este período.</td></tr>`;
            return;
        }

        tbody.innerHTML = drivers.map(d => `
            <tr style="border-bottom:1px solid #1e293b;">
                <td style="padding:12px 14px;">
                    <div style="font-weight:700; color:#f8fafc;">${escapeHtml(d.driverName || 'Conductor')}</div>
                    <div style="font-size:10px; color:#64748b;">ID: ${escapeHtml(String(d.driverId || '').slice(0, 10))} ${d.phone ? `| 📞 ${escapeHtml(d.phone)}` : ''}</div>
                </td>
                <td style="padding:12px 14px; text-align:center; font-weight:700; color:#f8fafc;">${d.totalRides || 0}</td>
                <td style="padding:12px 14px; text-align:center; color:#10b981; font-weight:600;">${d.completedRides || 0}</td>
                <td style="padding:12px 14px; text-align:center; color:#ef4444; font-weight:600;">${d.cancelledRides || 0}</td>
                <td style="padding:12px 14px; text-align:right; font-weight:700; color:#10b981;">$${(d.grossRevenue || 0).toFixed(2)}</td>
                <td style="padding:12px 14px; text-align:right; font-weight:600; color:#38bdf8;">$${(d.platformFee || 0).toFixed(2)}</td>
                <td style="padding:12px 14px; text-align:right; font-weight:700; color:#a855f7;">$${(d.driverEarnings || 0).toFixed(2)}</td>
                <td style="padding:12px 14px; text-align:right; color:#06b6d4;">$${(d.tollsRevenue || 0).toFixed(2)}</td>
                <td style="padding:12px 14px; text-align:right; color:#38bdf8;">$${(d.waitingRevenue || 0).toFixed(2)}</td>
            </tr>
        `).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:24px; color:#ef4444;">Error: ${escapeHtml(err.message)}</td></tr>`;
    }
}

export async function fetchAndRenderReportsClients() {
    const tbody = document.getElementById('repClientsTableBody');
    if (!tbody) return;

    try {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:#64748b;">Cargando clientes...</td></tr>`;
        const params = getReportsQueryParams({ search: document.getElementById('repClientSearchInput')?.value?.trim() });
        const res = await authFetch(`/api/reports/clients?${params.toString()}`);
        if (!res.ok) throw new Error('Error al consultar clientes');
        const data = await res.json();
        const clients = data.clients || [];

        const countEl = document.getElementById('repClientsCountLabel');
        if (countEl) countEl.textContent = `${clients.length} clientes en el período`;
        const badgeEl = document.getElementById('repTabClientsBadge');
        if (badgeEl) badgeEl.textContent = clients.length.toLocaleString();

        if (clients.length === 0) {
            tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:#64748b;">No hay actividad de clientes en este período.</td></tr>`;
            return;
        }

        tbody.innerHTML = clients.map(c => {
            const lastDate = c.lastRideDate ? new Date(c.lastRideDate).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '-';
            return `
                <tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:12px 14px; font-weight:700; color:#f8fafc;">${escapeHtml(c.clientName || 'Cliente')}</td>
                    <td style="padding:12px 14px; color:#94a3b8; font-size:11px;">${escapeHtml(c.phone || '-')}</td>
                    <td style="padding:12px 14px; text-align:center; font-weight:700; color:#f8fafc;">${c.totalRides || 0}</td>
                    <td style="padding:12px 14px; text-align:center; color:#10b981; font-weight:600;">${c.completedRides || 0}</td>
                    <td style="padding:12px 14px; text-align:center; color:#ef4444; font-weight:600;">${c.cancelledRides || 0}</td>
                    <td style="padding:12px 14px; text-align:right; font-weight:700; color:#10b981;">$${(c.totalSpent || 0).toFixed(2)}</td>
                    <td style="padding:12px 14px; text-align:right; color:#f59e0b; font-weight:600;">$${(c.averageTicket || 0).toFixed(2)}</td>
                    <td style="padding:12px 14px; text-align:center; font-size:11px; color:#94a3b8;">${lastDate}</td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px; color:#ef4444;">Error: ${escapeHtml(err.message)}</td></tr>`;
    }
}

export async function fetchAndRenderReportsPayments() {
    const container = document.getElementById('repPaymentCardsContainer');
    const tbody = document.getElementById('repPaymentsTableBody');
    if (!tbody) return;

    try {
        const params = getReportsQueryParams();
        const res = await authFetch(`/api/reports/payments?${params.toString()}`);
        if (!res.ok) throw new Error('Error al consultar métricas de pagos');
        const data = await res.json();
        const byMethod = data.byMethod || {};
        const methods = Object.keys(byMethod);

        const methodLabels = {
            cash: 'Efectivo',
            card: 'Tarjeta',
            transfer: 'Transferencia Bancaria',
            wallet: 'Billetera Digital / Wallet',
            unknown: 'Sin Especificar'
        };

        const methodIcons = {
            cash: 'banknote',
            card: 'credit-card',
            transfer: 'arrow-left-right',
            wallet: 'wallet',
            unknown: 'help-circle'
        };

        if (container) {
            container.innerHTML = methods.map(m => {
                const item = byMethod[m];
                const label = methodLabels[m] || m;
                const icon = methodIcons[m] || 'credit-card';

                return `
                    <div style="background:#131d31; border:1px solid #1e293b; border-radius:12px; padding:18px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                            <span style="font-size:12px; font-weight:700; color:#94a3b8; text-transform:uppercase;">${escapeHtml(label)}</span>
                            <i data-lucide="${icon}" style="width:18px; height:18px; color:#38bdf8;"></i>
                        </div>
                        <div style="font-size:24px; font-weight:800; color:#10b981; margin-bottom:6px;">$${(item.totalFare || 0).toFixed(2)}</div>
                        <div style="display:flex; justify-content:space-between; font-size:11px; color:#94a3b8;">
                            <span>${item.count || 0} viajes (${(item.percentOfTotal || 0).toFixed(1)}%)</span>
                            <span style="color:#38bdf8;">Comisión: $${(item.platformFee || 0).toFixed(2)}</span>
                        </div>
                    </div>
                `;
            }).join('');
            if (typeof lucide !== 'undefined') lucide.createIcons();
        }

        if (methods.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:32px; color:#64748b;">No hay pagos registrados en este período.</td></tr>`;
            return;
        }

        tbody.innerHTML = methods.map(m => {
            const item = byMethod[m];
            const label = methodLabels[m] || m;
            return `
                <tr style="border-bottom:1px solid #1e293b;">
                    <td style="padding:12px 14px; font-weight:700; color:#f8fafc;">${escapeHtml(label)}</td>
                    <td style="padding:12px 14px; text-align:center; font-weight:600; color:#f8fafc;">${item.count || 0}</td>
                    <td style="padding:12px 14px; text-align:center; color:#38bdf8; font-weight:600;">${(item.percentOfTotal || 0).toFixed(1)}%</td>
                    <td style="padding:12px 14px; text-align:right; font-weight:700; color:#10b981;">$${(item.totalFare || 0).toFixed(2)}</td>
                    <td style="padding:12px 14px; text-align:right; font-weight:600; color:#38bdf8;">$${(item.platformFee || 0).toFixed(2)}</td>
                    <td style="padding:12px 14px; text-align:right; font-weight:600; color:#a855f7;">$${(item.driverEarnings || 0).toFixed(2)}</td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:#ef4444;">Error: ${escapeHtml(err.message)}</td></tr>`;
    }
}

export function setupReportsModule() {
    // 1. Selector de Presets de Fecha
    const presetSelect = document.getElementById('repFilterPreset');
    const customDatesContainer = document.getElementById('repCustomDatesContainer');
    const startDateInput = document.getElementById('repStartDate');
    const endDateInput = document.getElementById('repEndDate');

    presetSelect?.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === 'custom') {
            if (customDatesContainer) customDatesContainer.style.display = 'flex';
            if (startDateInput && !startDateInput.value) {
                const now = new Date();
                startDateInput.value = now.toISOString().slice(0, 10);
            }
            if (endDateInput && !endDateInput.value) {
                const now = new Date();
                endDateInput.value = now.toISOString().slice(0, 10);
            }
        } else {
            if (customDatesContainer) customDatesContainer.style.display = 'none';
        }
    });

    // 2. Botón Aplicar Filtros
    document.getElementById('btnApplyReportsFilter')?.addEventListener('click', () => {
        reportsState.preset = presetSelect?.value || 'today';
        if (reportsState.preset === 'custom') {
            reportsState.startDate = startDateInput?.value || null;
            reportsState.endDate = endDateInput?.value || null;
            if (!reportsState.startDate || !reportsState.endDate) {
                alert('Por favor selecciona las fechas inicial y final para el rango personalizado.');
                return;
            }
            if (new Date(reportsState.startDate) > new Date(reportsState.endDate)) {
                alert('La fecha de inicio no puede ser posterior a la fecha de fin.');
                return;
            }
        } else {
            reportsState.startDate = null;
            reportsState.endDate = null;
        }

        reportsState.status = document.getElementById('repFilterStatus')?.value || 'all';
        reportsState.driverId = document.getElementById('repFilterDriver')?.value || 'all';
        reportsState.paymentMethod = document.getElementById('repFilterPaymentMethod')?.value || 'all';
        reportsState.ridesPage = 1;

        fetchAndRenderReportsData();
    });

    // 3. Botón Actualizar
    document.getElementById('btnRefreshReports')?.addEventListener('click', () => {
        fetchAndRenderReportsData();
    });

    // 4. Menú Dropdown de Exportaciones
    const exportDropdown = document.getElementById('reportsExportDropdown');
    const btnToggleExport = document.getElementById('btnToggleExportMenu');

    btnToggleExport?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (exportDropdown) {
            const isShown = exportDropdown.style.display === 'block';
            exportDropdown.style.display = isShown ? 'none' : 'block';
        }
    });

    document.addEventListener('click', (e) => {
        if (exportDropdown && !exportDropdown.contains(e.target) && e.target !== btnToggleExport) {
            exportDropdown.style.display = 'none';
        }
    });

    // Botones individuales de exportación
    document.getElementById('btnExportCsv')?.addEventListener('click', () => {
        if (exportDropdown) exportDropdown.style.display = 'none';
        downloadReportFile('/api/reports/export/csv', 'taxipro_viajes.csv');
    });

    document.getElementById('btnExportExcel')?.addEventListener('click', () => {
        if (exportDropdown) exportDropdown.style.display = 'none';
        downloadReportFile('/api/reports/export/excel', 'taxipro_reporte_integral.xlsx');
    });

    document.getElementById('btnExportPdf')?.addEventListener('click', () => {
        if (exportDropdown) exportDropdown.style.display = 'none';
        downloadReportFile('/api/reports/export/pdf', 'taxipro_informe_ejecutivo.pdf');
    });

    // 5. Pestañas de Sub-Reportes
    document.querySelectorAll('.rep-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tabKey = btn.dataset.reptab;
            reportsState.currentTab = tabKey;

            document.querySelectorAll('.rep-tab-btn').forEach(b => {
                b.classList.remove('active');
                b.style.background = '#1e293b';
                b.style.color = '#94a3b8';
            });
            btn.classList.add('active');
            btn.style.background = '#2563eb';
            btn.style.color = '#ffffff';

            document.querySelectorAll('.rep-pane').forEach(p => p.style.display = 'none');
            const targetPane = document.getElementById(`repPane${tabKey.charAt(0).toUpperCase() + tabKey.slice(1)}`);
            if (targetPane) targetPane.style.display = 'block';

            if (tabKey === 'rides') fetchAndRenderReportsRides();
            else if (tabKey === 'financial') fetchAndRenderReportsFinancial();
            else if (tabKey === 'drivers') fetchAndRenderReportsDrivers();
            else if (tabKey === 'clients') fetchAndRenderReportsClients();
            else if (tabKey === 'payments') fetchAndRenderReportsPayments();
        });
    });

    // 6. Paginación y Búsqueda en Viajes
    let rideSearchDebounce = null;
    document.getElementById('repRidesSearchInput')?.addEventListener('input', (e) => {
        clearTimeout(rideSearchDebounce);
        rideSearchDebounce = setTimeout(() => {
            reportsState.search = e.target.value.trim();
            reportsState.ridesPage = 1;
            fetchAndRenderReportsRides();
        }, 300);
    });

    document.getElementById('repRidesLimitSelect')?.addEventListener('change', (e) => {
        reportsState.ridesLimit = parseInt(e.target.value, 10) || 15;
        reportsState.ridesPage = 1;
        fetchAndRenderReportsRides();
    });

    document.getElementById('btnRepRidesPrev')?.addEventListener('click', () => {
        if (reportsState.ridesPage > 1) {
            reportsState.ridesPage--;
            fetchAndRenderReportsRides();
        }
    });

    document.getElementById('btnRepRidesNext')?.addEventListener('click', () => {
        reportsState.ridesPage++;
        fetchAndRenderReportsRides();
    });

    // 7. Búsqueda en Conductores
    let driverSearchDebounce = null;
    document.getElementById('repDriverSearchInput')?.addEventListener('input', () => {
        clearTimeout(driverSearchDebounce);
        driverSearchDebounce = setTimeout(fetchAndRenderReportsDrivers, 300);
    });

    // 8. Búsqueda en Clientes
    let clientSearchDebounce = null;
    document.getElementById('repClientSearchInput')?.addEventListener('input', () => {
        clearTimeout(clientSearchDebounce);
        clientSearchDebounce = setTimeout(fetchAndRenderReportsClients, 300);
    });

    // 9. Actualización en tiempo real por Socket
    if (socket) {
        const onRideEvent = () => {
            const viewReports = document.getElementById('viewReports');
            if (viewReports && viewReports.style.display === 'block') {
                fetchAndRenderReportsData();
            }
        };
        socket.on('ride:created', onRideEvent);
        socket.on('ride:status_changed', onRideEvent);
        socket.on('ride:completed', onRideEvent);
        socket.on('ride:cancelled', onRideEvent);
    }
}

// ============================================
// MÓDULO DE GESTIÓN DE USUARIOS Y OPERADORES (FASE 6)
// ============================================
let adminUsersList = [];
let selectedUserForRole = null;
let selectedUserForStatus = null;
let targetStatusToSet = 'inactive';

export function applyUserManagementRbacPermissions() {
    const isAdmin = (currentUserRole === 'admin');
    const badge = document.getElementById('userManagementRbacBadge');
    if (badge) {
        if (isAdmin) {
            badge.textContent = 'ROL: ADMIN (CONTROL TOTAL)';
            badge.style.color = '#ef4444';
            badge.style.borderColor = '#ef4444';
            badge.style.background = 'rgba(239, 68, 68, 0.15)';
        } else {
            badge.textContent = `ROL: ${currentUserRole.toUpperCase()} (ACCESO RESTRINGIDO)`;
            badge.style.color = '#94a3b8';
            badge.style.borderColor = '#334155';
            badge.style.background = 'rgba(148, 163, 184, 0.1)';
        }
    }
    const btnCreate = document.getElementById('btnOpenCreateUserModal');
    if (btnCreate) {
        btnCreate.style.display = isAdmin ? 'flex' : 'none';
    }
}

export async function fetchAndRenderAdminUsers() {
    applyUserManagementRbacPermissions();
    const tableBody = document.getElementById('usersTableBody');
    const countInfo = document.getElementById('usersCountInfo');
    if (tableBody) {
        tableBody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:#64748b;">Cargando lista de operadores...</td></tr>`;
    }

    try {
        const response = await authFetch('/api/admin/users');
        if (response.status === 403) {
            if (tableBody) {
                tableBody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:36px; color:#ef4444;">
                    <i data-lucide="shield-alert" style="width:24px; height:24px; vertical-align:middle; margin-bottom:8px;"></i><br>
                    <strong>Acceso Restringido:</strong> Solo los administradores tienen autorización para consultar y gestionar operadores.
                </td></tr>`;
                if (typeof lucide !== 'undefined') lucide.createIcons();
            }
            if (countInfo) countInfo.textContent = '0 operadores disponibles (restringido)';
            return;
        }

        if (!response.ok) {
            throw new Error(`Error HTTP ${response.status}`);
        }

        const data = await response.json();
        adminUsersList = data.users || [];
        renderAdminUsersTable();
    } catch (err) {
        console.error("Error cargando usuarios:", err);
        if (tableBody) {
            tableBody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:#ef4444;">Error al cargar la lista de operadores: ${err.message}</td></tr>`;
        }
    }
}

function renderAdminUsersTable() {
    const tableBody = document.getElementById('usersTableBody');
    const countInfo = document.getElementById('usersCountInfo');
    if (!tableBody) return;

    const query = (document.getElementById('userSearchInput')?.value || '').toLowerCase().trim();
    const roleFilter = document.getElementById('userFilterRole')?.value || 'all';
    const statusFilter = document.getElementById('userFilterStatus')?.value || 'all';

    let filtered = adminUsersList.filter(u => {
        if (roleFilter !== 'all' && (u.role || '').toLowerCase() !== roleFilter.toLowerCase()) return false;
        if (statusFilter !== 'all' && (u.status || 'active').toLowerCase() !== statusFilter.toLowerCase()) return false;
        if (query) {
            const nameMatch = (u.name || '').toLowerCase().includes(query);
            const emailMatch = (u.email || '').toLowerCase().includes(query);
            const phoneMatch = (u.phone || '').toLowerCase().includes(query);
            if (!nameMatch && !emailMatch && !phoneMatch) return false;
        }
        return true;
    });

    if (countInfo) {
        countInfo.textContent = `Mostrando ${filtered.length} de ${adminUsersList.length} operadores registrados`;
    }

    if (filtered.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:32px; color:#64748b;">No se encontraron operadores con los filtros seleccionados.</td></tr>`;
        return;
    }

    const isAdmin = (currentUserRole === 'admin');

    tableBody.innerHTML = filtered.map(u => {
        const uRole = (u.role || 'dispatcher').toLowerCase();
        let roleBadge = '';
        if (uRole === 'admin') {
            roleBadge = `<span style="background:rgba(239, 68, 68, 0.15); color:#ef4444; border:1px solid #ef4444; padding:3px 8px; border-radius:6px; font-weight:700; font-size:11px;">ADMIN</span>`;
        } else if (uRole === 'supervisor') {
            roleBadge = `<span style="background:rgba(245, 158, 11, 0.15); color:#f59e0b; border:1px solid #f59e0b; padding:3px 8px; border-radius:6px; font-weight:700; font-size:11px;">SUPERVISOR</span>`;
        } else {
            roleBadge = `<span style="background:rgba(37, 99, 235, 0.15); color:#38bdf8; border:1px solid #38bdf8; padding:3px 8px; border-radius:6px; font-weight:700; font-size:11px;">DISPATCHER</span>`;
        }

        const isActive = (u.status !== 'inactive' && !u.disabled);
        const statusBadge = isActive
            ? `<span style="background:rgba(16, 185, 129, 0.15); color:#10b981; border:1px solid #10b981; padding:3px 8px; border-radius:6px; font-weight:700; font-size:11px;">ACTIVO</span>`
            : `<span style="background:rgba(148, 163, 184, 0.15); color:#94a3b8; border:1px solid #64748b; padding:3px 8px; border-radius:6px; font-weight:700; font-size:11px;">INACTIVO</span>`;

        const createdDate = u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '--';
        const lastAccess = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Nunca';

        const actionButtons = isAdmin ? `
            <div style="display:flex; justify-content:center; gap:6px;">
                <button type="button" class="btn-user-action" data-action="edit" data-uid="${u.uid}" title="Editar Operador" style="background:#1e293b; border:1px solid #334155; color:#f8fafc; padding:4px 8px; border-radius:6px; font-size:11px; cursor:pointer;">
                    <i data-lucide="edit-2" style="width:13px; height:13px; vertical-align:middle;"></i>
                </button>
                <button type="button" class="btn-user-action" data-action="role" data-uid="${u.uid}" title="Cambiar Rol" style="background:#1e293b; border:1px solid #334155; color:#38bdf8; padding:4px 8px; border-radius:6px; font-size:11px; cursor:pointer;">
                    <i data-lucide="shield" style="width:13px; height:13px; vertical-align:middle;"></i>
                </button>
                <button type="button" class="btn-user-action" data-action="status" data-uid="${u.uid}" data-current="${isActive ? 'active' : 'inactive'}" title="${isActive ? 'Desactivar' : 'Activar'}" style="background:#1e293b; border:1px solid #334155; color:${isActive ? '#ef4444' : '#10b981'}; padding:4px 8px; border-radius:6px; font-size:11px; cursor:pointer;">
                    <i data-lucide="${isActive ? 'user-x' : 'user-check'}" style="width:13px; height:13px; vertical-align:middle;"></i>
                </button>
            </div>
        ` : `<span style="color:#64748b; font-size:11px;">Solo lectura</span>`;

        return `
            <tr style="border-bottom:1px solid #1e293b;">
                <td style="padding:12px 16px; font-weight:600; color:#f8fafc;">${u.name || 'Sin nombre'}</td>
                <td style="padding:12px 16px; color:#cbd5e1;">${u.email || '--'}</td>
                <td style="padding:12px 16px; color:#94a3b8;">${u.phone || '<span style="color:#64748b;">--</span>'}</td>
                <td style="padding:12px 16px; text-align:center;">${roleBadge}</td>
                <td style="padding:12px 16px; text-align:center;">${statusBadge}</td>
                <td style="padding:12px 16px; color:#94a3b8; font-size:12px;">${createdDate}</td>
                <td style="padding:12px 16px; color:#94a3b8; font-size:12px;">${lastAccess}</td>
                <td style="padding:12px 16px; text-align:center;">${actionButtons}</td>
            </tr>
        `;
    }).join('');

    if (typeof lucide !== 'undefined') lucide.createIcons();

    // Enlazar botones de acción
    tableBody.querySelectorAll('.btn-user-action').forEach(btn => {
        btn.addEventListener('click', () => {
            const action = btn.dataset.action;
            const uid = btn.dataset.uid;
            const targetUser = adminUsersList.find(u => u.uid === uid);
            if (!targetUser) return;

            if (action === 'edit') {
                openEditUserModal(targetUser);
            } else if (action === 'role') {
                openChangeRoleModal(targetUser);
            } else if (action === 'status') {
                const currentStatus = btn.dataset.current;
                openConfirmStatusModal(targetUser, currentStatus === 'active' ? 'inactive' : 'active');
            }
        });
    });
}

function openEditUserModal(user) {
    const modal = document.getElementById('modalUserForm');
    const title = document.getElementById('modalUserFormTitle');
    const uidInput = document.getElementById('userFormUid');
    const nameInput = document.getElementById('userFormName');
    const emailInput = document.getElementById('userFormEmail');
    const phoneInput = document.getElementById('userFormPhone');
    const roleInput = document.getElementById('userFormRole');
    const statusInput = document.getElementById('userFormStatus');
    const pwdContainer = document.getElementById('userFormPasswordContainer');

    if (!modal) return;
    title.innerHTML = `<i data-lucide="edit-2" style="color:#38bdf8; width:18px; height:18px;"></i> <span>Editar Operador</span>`;
    uidInput.value = user.uid;
    nameInput.value = user.name || '';
    emailInput.value = user.email || '';
    emailInput.disabled = true;
    phoneInput.value = user.phone || '';
    roleInput.value = (user.role || 'dispatcher').toLowerCase();
    statusInput.value = (user.status || 'active').toLowerCase();
    if (pwdContainer) pwdContainer.style.display = 'none';

    modal.style.display = 'flex';
    modal.classList.remove('hidden');
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function openChangeRoleModal(user) {
    selectedUserForRole = user;
    const modal = document.getElementById('modalChangeRole');
    const label = document.getElementById('changeRoleUserLabel');
    const select = document.getElementById('selectNewRole');
    if (!modal) return;

    if (label) label.textContent = `${user.name} (${user.email}) - Rol Actual: ${(user.role || 'dispatcher').toUpperCase()}`;
    if (select) select.value = (user.role || 'dispatcher').toLowerCase();

    modal.style.display = 'flex';
    modal.classList.remove('hidden');
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function openConfirmStatusModal(user, targetStatus) {
    selectedUserForStatus = user;
    targetStatusToSet = targetStatus;
    const modal = document.getElementById('modalConfirmUserStatus');
    const title = document.getElementById('confirmStatusTitle');
    const label = document.getElementById('confirmStatusUserLabel');
    const msg = document.getElementById('confirmStatusMessage');
    const iconBox = document.getElementById('confirmStatusIconBox');
    const acceptBtn = document.getElementById('btnAcceptUserStatus');

    if (!modal) return;
    const isDeactivating = (targetStatus === 'inactive');

    if (title) title.textContent = isDeactivating ? 'Confirmar Desactivación' : 'Confirmar Activación';
    if (label) label.textContent = `${user.name} (${user.email})`;
    if (msg) {
        msg.innerHTML = isDeactivating
            ? `¿Estás seguro de <strong>desactivar</strong> a este operador?<br><br>Consecuencia: Su sesión quedará bloqueada en el backend y no podrá acceder a ninguna función del sistema hasta ser reactivado.`
            : `¿Confirmas <strong>reactivar</strong> la cuenta de este operador?<br><br>Consecuencia: Podrá volver a autenticarse y utilizar las funciones según su rol asignado.`;
    }
    if (iconBox) {
        iconBox.style.color = isDeactivating ? '#ef4444' : '#10b981';
        iconBox.style.background = isDeactivating ? 'rgba(239, 68, 68, 0.15)' : 'rgba(16, 185, 129, 0.15)';
    }
    if (acceptBtn) {
        acceptBtn.textContent = isDeactivating ? 'Desactivar Operador' : 'Activar Operador';
        acceptBtn.style.background = isDeactivating ? '#ef4444' : '#10b981';
    }

    modal.style.display = 'flex';
    modal.classList.remove('hidden');
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

export function setupUsersModule() {
    // 1. Búsqueda y Filtros
    let userSearchDebounce = null;
    document.getElementById('userSearchInput')?.addEventListener('input', () => {
        clearTimeout(userSearchDebounce);
        userSearchDebounce = setTimeout(renderAdminUsersTable, 250);
    });
    document.getElementById('userFilterRole')?.addEventListener('change', renderAdminUsersTable);
    document.getElementById('userFilterStatus')?.addEventListener('change', renderAdminUsersTable);
    document.getElementById('btnRefreshUsers')?.addEventListener('click', fetchAndRenderAdminUsers);

    // 2. Botón Crear Operador
    document.getElementById('btnOpenCreateUserModal')?.addEventListener('click', () => {
        const modal = document.getElementById('modalUserForm');
        const title = document.getElementById('modalUserFormTitle');
        const uidInput = document.getElementById('userFormUid');
        const nameInput = document.getElementById('userFormName');
        const emailInput = document.getElementById('userFormEmail');
        const phoneInput = document.getElementById('userFormPhone');
        const roleInput = document.getElementById('userFormRole');
        const statusInput = document.getElementById('userFormStatus');
        const pwdInput = document.getElementById('userFormPassword');
        const pwdContainer = document.getElementById('userFormPasswordContainer');

        if (!modal) return;
        title.innerHTML = `<i data-lucide="user-plus" style="color:#38bdf8; width:18px; height:18px;"></i> <span>Nuevo Operador</span>`;
        uidInput.value = '';
        nameInput.value = '';
        emailInput.value = '';
        emailInput.disabled = false;
        phoneInput.value = '';
        roleInput.value = 'dispatcher';
        statusInput.value = 'active';
        if (pwdInput) pwdInput.value = '';
        if (pwdContainer) pwdContainer.style.display = 'block';

        modal.style.display = 'flex';
        modal.classList.remove('hidden');
        if (typeof lucide !== 'undefined') lucide.createIcons();
    });

    // 3. Cerrar Modal Formulario
    const closeUserModal = () => {
        const modal = document.getElementById('modalUserForm');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.add('hidden');
        }
    };
    document.getElementById('btnCloseUserFormModal')?.addEventListener('click', closeUserModal);
    document.getElementById('btnCancelUserForm')?.addEventListener('click', closeUserModal);

    // 4. Guardar Formulario (Crear / Editar)
    document.getElementById('userForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const uid = document.getElementById('userFormUid')?.value;
        const name = document.getElementById('userFormName')?.value.trim();
        const email = document.getElementById('userFormEmail')?.value.trim();
        const phone = document.getElementById('userFormPhone')?.value.trim();
        const role = document.getElementById('userFormRole')?.value;
        const status = document.getElementById('userFormStatus')?.value;
        const password = document.getElementById('userFormPassword')?.value;

        try {
            if (!uid) {
                // Crear
                const res = await authFetch('/api/admin/users', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name, email, phone, role, status, password })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Error al crear operador');
                showToast('Operador Creado', `Se ha registrado a ${name} con rol ${role.toUpperCase()}`);
            } else {
                // Editar
                const res = await authFetch(`/api/admin/users/${uid}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name, phone, role })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Error al actualizar operador');
                showToast('Operador Actualizado', `Datos de ${name} actualizados exitosamente.`);
            }
            closeUserModal();
            fetchAndRenderAdminUsers();
        } catch (err) {
            alert(err.message || 'Error en la operación');
        }
    });

    // 5. Cerrar Modal Cambio de Rol
    const closeChangeRoleModal = () => {
        const modal = document.getElementById('modalChangeRole');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.add('hidden');
        }
        selectedUserForRole = null;
    };
    document.getElementById('btnCancelChangeRole')?.addEventListener('click', closeChangeRoleModal);

    // 6. Confirmar Cambio de Rol
    document.getElementById('btnConfirmChangeRole')?.addEventListener('click', async () => {
        if (!selectedUserForRole) return;
        const newRole = document.getElementById('selectNewRole')?.value;
        try {
            const res = await authFetch('/api/admin/set-role', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: selectedUserForRole.uid, role: newRole })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error al cambiar rol');
            showToast('Rol Asignado', `El rol de ${selectedUserForRole.name} ahora es ${newRole.toUpperCase()}`);
            closeChangeRoleModal();
            fetchAndRenderAdminUsers();
        } catch (err) {
            alert(err.message || 'Error al cambiar rol');
        }
    });

    // 7. Cerrar Modal Confirmación Estado
    const closeStatusModal = () => {
        const modal = document.getElementById('modalConfirmUserStatus');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.add('hidden');
        }
        selectedUserForStatus = null;
    };
    document.getElementById('btnCancelUserStatus')?.addEventListener('click', closeStatusModal);

    // 8. Confirmar Cambio de Estado (Activar / Desactivar)
    document.getElementById('btnAcceptUserStatus')?.addEventListener('click', async () => {
        if (!selectedUserForStatus) return;
        try {
            const res = await authFetch(`/api/admin/users/${selectedUserForStatus.uid}/status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: targetStatusToSet })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error al cambiar estado');
            showToast('Estado Actualizado', `Operador ${selectedUserForStatus.name} ahora está ${targetStatusToSet.toUpperCase()}`);
            closeStatusModal();
            fetchAndRenderAdminUsers();
        } catch (err) {
            alert(err.message || 'Error al actualizar estado');
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
