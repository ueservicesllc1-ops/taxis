/**
 * TaxiPro — Módulo Completo del Pasajero
 * Client-side Controller & Real-Time Engine
 */

(function () {
  'use strict';

  // --- State ---
  let currentUser = null;
  let authToken = null;
  let socket = null;
  let map = null;
  let activeRideMap = null;
  let pickupMarker = null;
  let dropoffMarker = null;
  let driverMarker = null;
  let directionsService = null;
  let directionsRenderer = null;
  let activeDirectionsRenderer = null;

  let pickupCoords = null;
  let dropoffCoords = null;
  let currentEstimate = null;
  let activeRide = null;

  // Defaults: Puerto Rico / Metro
  const DEFAULT_LAT = 18.3894;
  const DEFAULT_LNG = -66.1305;

  // --- DOM Elements ---
  const screens = {
    auth: document.getElementById('screenAuth'),
    request: document.getElementById('screenRequest'),
    activeRide: document.getElementById('screenActiveRide'),
    history: document.getElementById('screenHistory'),
    reservations: document.getElementById('screenReservations'),
    profile: document.getElementById('screenProfile'),
  };

  const navBar = document.getElementById('bottomNavBar');
  const navButtons = document.querySelectorAll('.nav-item');
  const toastContainer = document.getElementById('toastContainer');

  // Input & Booking Elements
  const inputPickup = document.getElementById('inputPickup');
  const inputDropoff = document.getElementById('inputDropoff');
  const btnCurrentLocation = document.getElementById('btnCurrentLocation');
  const tabImmediate = document.getElementById('tabImmediate');
  const tabScheduled = document.getElementById('tabScheduled');
  const scheduledPickerBox = document.getElementById('scheduledPickerBox');
  const inputScheduledTime = document.getElementById('inputScheduledTime');
  const fareQuoteCard = document.getElementById('fareQuoteCard');
  const quotePrice = document.getElementById('quotePrice');
  const quoteDistance = document.getElementById('quoteDistance');
  const quoteDuration = document.getElementById('quoteDuration');
  const inputTripNotes = document.getElementById('inputTripNotes');
  const btnConfirmTrip = document.getElementById('btnConfirmTrip');
  const btnConfirmText = document.getElementById('btnConfirmText');

  // Active Ride Elements
  const activeRideStatusTitle = document.getElementById('activeRideStatusTitle');
  const activeRideStatusSubtitle = document.getElementById('activeRideStatusSubtitle');
  const driverInfoPanel = document.getElementById('driverInfoPanel');
  const activeDriverName = document.getElementById('activeDriverName');
  const activeDriverPlate = document.getElementById('activeDriverPlate');
  const activeDriverModel = document.getElementById('activeDriverModel');
  const btnCallDriver = document.getElementById('btnCallDriver');
  const activePickupText = document.getElementById('activePickupText');
  const activeDropoffText = document.getElementById('activeDropoffText');
  const activeFareText = document.getElementById('activeFareText');
  const btnCancelActiveRide = document.getElementById('btnCancelActiveRide');
  const navActiveRide = document.getElementById('navActiveRide');

  // Profile & History Elements
  const headerUserName = document.getElementById('headerUserName');
  const btnLogout = document.getElementById('btnLogout');
  const historyListContainer = document.getElementById('historyListContainer');
  const historyCountBadge = document.getElementById('historyCountBadge');
  const reservationsListContainer = document.getElementById('reservationsListContainer');
  const reservationsCountBadge = document.getElementById('reservationsCountBadge');
  const profileNameDisplay = document.getElementById('profileNameDisplay');
  const profileCompletedTrips = document.getElementById('profileCompletedTrips');
  const profileActiveReservations = document.getElementById('profileActiveReservations');
  const inputProfileName = document.getElementById('inputProfileName');
  const inputProfilePhone = document.getElementById('inputProfilePhone');
  const inputProfileEmail = document.getElementById('inputProfileEmail');
  const btnSaveProfile = document.getElementById('btnSaveProfile');
  const btnProfileLogout = document.getElementById('btnProfileLogout');

  // --- Notifications Helper ---
  function showToast(message, type = 'info', duration = 3500) {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    let icon = 'fa-circle-info';
    if (type === 'success') icon = 'fa-circle-check';
    if (type === 'error') icon = 'fa-triangle-exclamation';

    toast.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${message}</span>`;
    toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }

  // --- API Client ---
  async function apiRequest(endpoint, options = {}) {
    const headers = options.headers || {};
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    headers['Content-Type'] = 'application/json';

    try {
      const res = await fetch(endpoint, { ...options, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Error HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      console.error(`API Error on ${endpoint}:`, err);
      throw err;
    }
  }

  // --- View Switcher ---
  function switchView(viewName) {
    Object.keys(screens).forEach((name) => {
      if (screens[name]) {
        screens[name].classList.toggle('active', name === viewName);
      }
    });

    navButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.target === `screen${capitalize(viewName)}`);
    });

    if (viewName === 'request') {
      setTimeout(() => {
        if (map) google.maps.event.trigger(map, 'resize');
      }, 200);
    } else if (viewName === 'activeRide') {
      setTimeout(() => {
        if (activeRideMap) google.maps.event.trigger(activeRideMap, 'resize');
      }, 200);
    } else if (viewName === 'history') {
      loadHistory();
    } else if (viewName === 'reservations') {
      loadReservations();
    } else if (viewName === 'profile') {
      loadProfile();
    }
  }

  function capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  // --- Setup Socket.IO ---
  function initSocket() {
    if (socket) return;
    socket = io({
      auth: { token: authToken },
      transports: ['websocket', 'polling'],
      forceNew: true
    });

    socket.on('connect', () => {
      console.log('[Passenger] Socket connected:', socket.id);
      if (currentUser) {
        socket.emit('register:passenger', {
          passengerId: currentUser.uid,
          phone: currentUser.phone,
        });
      }
    });

    socket.on('ride:update', (updatedRide) => {
      console.log('[Passenger] ride:update event:', updatedRide);
      handleRideUpdate(updatedRide);
    });

    socket.on('driver:location_update', (data) => {
      if (activeRide && activeRide.driverId === data.driverId) {
        updateDriverMarkerPosition(data.location, data.heading);
      }
    });

    socket.on('ride:completed', (ride) => {
      if (activeRide && activeRide.id === ride.id) {
        showToast('¡Tu viaje ha finalizado con éxito! Gracias por viajar con TaxiPro.', 'success', 5000);
        handleRideCompleted(ride);
      }
    });

    socket.on('ride:cancelled', (ride) => {
      if (activeRide && activeRide.id === ride.id) {
        showToast(`El viaje ha sido cancelado: ${ride.cancellationReason || 'Cancelado'}`, 'error', 5000);
        resetActiveRideState();
        switchView('request');
      }
    });
  }

  // --- Auth Flow ---
  async function loginAsDemo() {
    try {
      showToast('Autenticando como Pasajero...', 'info', 1500);
      const res = await fetch('/api/auth/demo-token?role=passenger');
      const data = await res.json();
      if (!data.token) throw new Error('No se pudo generar el token de pasajero');

      authToken = data.token;
      localStorage.setItem('taxipro_passenger_token', authToken);
      await afterLogin();
    } catch (err) {
      showToast('Error al iniciar sesión: ' + err.message, 'error');
    }
  }

  async function afterLogin() {
    try {
      const profile = await apiRequest('/api/passenger/profile');
      currentUser = profile;
      headerUserName.textContent = profile.name || 'Pasajero';
      btnLogout.style.display = 'block';
      navBar.style.display = 'flex';

      initSocket();
      if (socket && socket.connected) {
        socket.emit('register:passenger', {
          passengerId: currentUser.uid,
          phone: currentUser.phone,
        });
      }

      // Check if there is an active ride in progress
      await checkActiveRides();

      if (!activeRide) {
        switchView('request');
      }
    } catch (err) {
      console.error('Failed to load profile:', err);
      showToast('Error cargando perfil del pasajero', 'error');
    }
  }

  function logout() {
    authToken = null;
    currentUser = null;
    localStorage.removeItem('taxipro_passenger_token');
    headerUserName.textContent = 'Invitado';
    btnLogout.style.display = 'none';
    navBar.style.display = 'none';
    switchView('auth');
    showToast('Sesión cerrada correctamente', 'info');
  }

  // --- Google Maps & Autocomplete ---
  function initMaps() {
    if (!window.google || !google.maps) {
      console.warn('Google Maps SDK not loaded yet.');
      return;
    }

    const defaultPos = { lat: DEFAULT_LAT, lng: DEFAULT_LNG };

    // Request Screen Map
    const mapElement = document.getElementById('passengerMap');
    if (mapElement) {
      map = new google.maps.Map(mapElement, {
        center: defaultPos,
        zoom: 14,
        disableDefaultUI: true,
        zoomControl: true,
        styles: getDarkMapStyle(),
      });

      directionsService = new google.maps.DirectionsService();
      directionsRenderer = new google.maps.DirectionsRenderer({
        map: map,
        suppressMarkers: true,
        polylineOptions: {
          strokeColor: '#f1c40f',
          strokeWeight: 5,
        },
      });

      // Try geolocating
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const userLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            map.setCenter(userLoc);
            pickupCoords = userLoc;
            reverseGeocode(userLoc, (addr) => {
              inputPickup.value = addr || 'Mi ubicación actual';
            });
          },
          () => console.log('Geolocation permission denied or unavailable.')
        );
      }
    }

    // Active Ride Map
    const activeMapElem = document.getElementById('activeRideMap');
    if (activeMapElem) {
      activeRideMap = new google.maps.Map(activeMapElem, {
        center: defaultPos,
        zoom: 15,
        disableDefaultUI: true,
        zoomControl: true,
        styles: getDarkMapStyle(),
      });

      activeDirectionsRenderer = new google.maps.DirectionsRenderer({
        map: activeRideMap,
        suppressMarkers: true,
        polylineOptions: {
          strokeColor: '#3498db',
          strokeWeight: 5,
        },
      });
    }

    setupAutocomplete();
  }

  function setupAutocomplete() {
    if (!window.google || !google.maps.places) return;

    const options = {
      fields: ['formatted_address', 'geometry', 'name'],
    };

    const autoPickup = new google.maps.places.Autocomplete(inputPickup, options);
    autoPickup.addListener('place_changed', () => {
      const place = autoPickup.getPlace();
      if (!place.geometry || !place.geometry.location) {
        showToast('Selecciona una dirección válida de la lista', 'error');
        return;
      }
      pickupCoords = {
        lat: place.geometry.location.lat(),
        lng: place.geometry.location.lng(),
      };
      if (pickupMarker) pickupMarker.setMap(null);
      pickupMarker = new google.maps.Marker({
        position: pickupCoords,
        map: map,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#2ecc71',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });
      map.panTo(pickupCoords);
      recalculateEstimate();
    });

    const autoDropoff = new google.maps.places.Autocomplete(inputDropoff, options);
    autoDropoff.addListener('place_changed', () => {
      const place = autoDropoff.getPlace();
      if (!place.geometry || !place.geometry.location) {
        showToast('Selecciona una dirección de destino válida', 'error');
        return;
      }
      dropoffCoords = {
        lat: place.geometry.location.lat(),
        lng: place.geometry.location.lng(),
      };
      if (dropoffMarker) dropoffMarker.setMap(null);
      dropoffMarker = new google.maps.Marker({
        position: dropoffCoords,
        map: map,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#e74c3c',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });
      recalculateEstimate();
    });
  }

  function reverseGeocode(latLng, callback) {
    if (!google || !google.maps || !google.maps.Geocoder) return;
    const geocoder = new google.maps.Geocoder();
    geocoder.geocode({ location: latLng }, (results, status) => {
      if (status === 'OK' && results[0]) {
        callback(results[0].formatted_address);
      } else {
        callback(null);
      }
    });
  }

  // --- Authoritative Fare Estimate ---
  async function recalculateEstimate() {
    if (!pickupCoords || !dropoffCoords) {
      fareQuoteCard.style.display = 'none';
      btnConfirmTrip.disabled = true;
      btnConfirmText.textContent = 'Ingresa Origen y Destino';
      return;
    }

    try {
      btnConfirmText.textContent = 'Calculando tarifa...';
      const query = new URLSearchParams({
        pickupLat: pickupCoords.lat,
        pickupLng: pickupCoords.lng,
        dropoffLat: dropoffCoords.lat,
        dropoffLng: dropoffCoords.lng,
      });

      const estimate = await apiRequest(`/api/passenger/estimate?${query.toString()}`);
      currentEstimate = estimate;

      fareQuoteCard.style.display = 'block';
      quotePrice.textContent = Number(estimate.fare).toFixed(2);
      quoteDistance.innerHTML = `<i class="fa-solid fa-route"></i> ${estimate.distanceKm.toFixed(1)} km`;
      quoteDuration.innerHTML = `<i class="fa-solid fa-hourglass-half"></i> ${Math.round(estimate.durationMinutes)} min`;

      btnConfirmTrip.disabled = false;
      const isScheduled = tabScheduled.classList.contains('active');
      btnConfirmText.textContent = isScheduled ? 'Confirmar Reserva' : 'Solicitar TaxiPro';

      // Render route polyline
      if (directionsService && directionsRenderer) {
        directionsService.route(
          {
            origin: pickupCoords,
            destination: dropoffCoords,
            travelMode: google.maps.TravelMode.DRIVING,
          },
          (result, status) => {
            if (status === 'OK') {
              directionsRenderer.setDirections(result);
            }
          }
        );
      }
    } catch (err) {
      showToast('Error calculando estimado: ' + err.message, 'error');
      btnConfirmTrip.disabled = true;
      btnConfirmText.textContent = 'Error en cotización';
    }
  }

  // --- Create Ride (Immediate or Scheduled) ---
  async function confirmRideRequest() {
    if (!pickupCoords || !dropoffCoords) {
      showToast('Debes ingresar origen y destino', 'error');
      return;
    }

    const isScheduled = tabScheduled.classList.contains('active');
    const scheduledTime = isScheduled ? inputScheduledTime.value : null;

    if (isScheduled && !scheduledTime) {
      showToast('Por favor selecciona la fecha y hora de la reserva', 'error');
      return;
    }

    if (isScheduled && new Date(scheduledTime).getTime() <= Date.now() + 5 * 60 * 1000) {
      showToast('Las reservas deben programarse con al menos 10 minutos de anticipación', 'error');
      return;
    }

    try {
      btnConfirmTrip.disabled = true;
      btnConfirmText.textContent = 'Procesando...';

      const payload = {
        pickup: inputPickup.value || 'Punto de Recogida',
        dropoff: inputDropoff.value || 'Destino',
        pickupLocation: pickupCoords,
        dropoffLocation: dropoffCoords,
        passengerName: currentUser.name || 'Pasajero',
        passengerPhone: currentUser.phone || '',
        notes: inputTripNotes.value || '',
        isScheduled: isScheduled,
        scheduledTime: scheduledTime,
      };

      const result = await apiRequest('/api/passenger/rides', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (isScheduled) {
        showToast('¡Reserva programada exitosamente!', 'success', 4000);
        resetRequestForm();
        switchView('reservations');
      } else {
        showToast('¡Solicitud enviada a la flota!', 'success');
        activeRide = result.ride;
        showActiveRideView(activeRide);
        resetRequestForm();
      }
    } catch (err) {
      showToast('No se pudo crear la solicitud: ' + err.message, 'error');
    } finally {
      btnConfirmTrip.disabled = false;
      btnConfirmText.textContent = isScheduled ? 'Confirmar Reserva' : 'Solicitar TaxiPro';
    }
  }

  function resetRequestForm() {
    inputPickup.value = '';
    inputDropoff.value = '';
    inputTripNotes.value = '';
    pickupCoords = null;
    dropoffCoords = null;
    currentEstimate = null;
    fareQuoteCard.style.display = 'none';
    if (pickupMarker) pickupMarker.setMap(null);
    if (dropoffMarker) dropoffMarker.setMap(null);
    if (directionsRenderer) directionsRenderer.set('directions', null);
  }

  // --- Active Ride Flow ---
  async function checkActiveRides() {
    try {
      const rides = await apiRequest('/api/passenger/rides?status=active');
      if (rides && rides.length > 0) {
        // Most recent active ride
        activeRide = rides[0];
        showActiveRideView(activeRide);
      }
    } catch (err) {
      console.warn('Error checking active rides:', err);
    }
  }

  function showActiveRideView(ride) {
    activeRide = ride;
    navActiveRide.style.display = 'flex';
    switchView('activeRide');

    activePickupText.textContent = ride.pickup || '--';
    activeDropoffText.textContent = ride.dropoff || '--';
    activeFareText.textContent = `$${Number(ride.fare || 0).toFixed(2)}`;

    updateRideStatusDisplay(ride);
    renderActiveRideMap(ride);
  }

  function updateRideStatusDisplay(ride) {
    if (!ride) return;

    if (ride.status === 'pending') {
      activeRideStatusTitle.textContent = 'Buscando conductor...';
      activeRideStatusSubtitle.textContent = 'Notificando a unidades disponibles en tu zona.';
      driverInfoPanel.style.display = 'none';
      btnCancelActiveRide.style.display = 'block';
    } else if (ride.status === 'assigned') {
      activeRideStatusTitle.textContent = 'Conductor en camino';
      activeRideStatusSubtitle.textContent = `${ride.driverName || 'Tu conductor'} ha aceptado el viaje.`;
      displayDriverInfo(ride);
      btnCancelActiveRide.style.display = 'block';
    } else if (ride.status === 'arrived') {
      activeRideStatusTitle.textContent = '¡El taxi ha llegado!';
      activeRideStatusSubtitle.textContent = 'Tu conductor te espera en el punto de recogida.';
      displayDriverInfo(ride);
      btnCancelActiveRide.style.display = 'block';
    } else if (ride.status === 'in_progress') {
      activeRideStatusTitle.textContent = 'Viaje en curso';
      activeRideStatusSubtitle.textContent = 'En camino a tu destino con seguridad.';
      displayDriverInfo(ride);
      btnCancelActiveRide.style.display = 'none'; // Cannot cancel while in progress
    }
  }

  function displayDriverInfo(ride) {
    driverInfoPanel.style.display = 'flex';
    activeDriverName.textContent = ride.driverName || 'Conductor TaxiPro';
    activeDriverPlate.textContent = (ride.driverSnapshot && ride.driverSnapshot.plate) || ride.driverPlate || 'TAXI-PR';
    activeDriverModel.textContent = (ride.driverSnapshot && ride.driverSnapshot.vehicleModel) || ride.driverVehicle || 'Vehículo TaxiPro';
    if (ride.driverPhone) {
      btnCallDriver.href = `tel:${ride.driverPhone}`;
      btnCallDriver.style.display = 'inline-flex';
    } else {
      btnCallDriver.style.display = 'none';
    }
  }

  function renderActiveRideMap(ride) {
    if (!activeRideMap || !ride.pickupLocation) return;

    const pickupPos = {
      lat: Number(ride.pickupLocation.lat || DEFAULT_LAT),
      lng: Number(ride.pickupLocation.lng || DEFAULT_LNG),
    };

    activeRideMap.setCenter(pickupPos);

    if (activeDirectionsRenderer && ride.dropoffLocation) {
      const dropoffPos = {
        lat: Number(ride.dropoffLocation.lat),
        lng: Number(ride.dropoffLocation.lng),
      };
      if (directionsService) {
        directionsService.route(
          {
            origin: pickupPos,
            destination: dropoffPos,
            travelMode: google.maps.TravelMode.DRIVING,
          },
          (result, status) => {
            if (status === 'OK') {
              activeDirectionsRenderer.setDirections(result);
            }
          }
        );
      }
    }
  }

  function updateDriverMarkerPosition(location, heading) {
    if (!activeRideMap || !location) return;
    const pos = { lat: Number(location.lat), lng: Number(location.lng) };

    if (!driverMarker) {
      driverMarker = new google.maps.Marker({
        position: pos,
        map: activeRideMap,
        title: 'Tu Conductor',
        icon: {
          path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
          scale: 6,
          fillColor: '#f1c40f',
          fillOpacity: 1,
          strokeColor: '#000000',
          strokeWeight: 2,
          rotation: heading || 0,
        },
      });
    } else {
      driverMarker.setPosition(pos);
      if (heading !== undefined) {
        const icon = driverMarker.getIcon();
        icon.rotation = heading;
        driverMarker.setIcon(icon);
      }
    }
  }

  function handleRideUpdate(updatedRide) {
    if (!activeRide || activeRide.id !== updatedRide.id) return;
    activeRide = updatedRide;
    updateRideStatusDisplay(updatedRide);

    if (updatedRide.status === 'completed') {
      handleRideCompleted(updatedRide);
    } else if (updatedRide.status === 'cancelled') {
      showToast('El viaje fue cancelado', 'error');
      resetActiveRideState();
      switchView('request');
    }
  }

  function handleRideCompleted(ride) {
    showToast(`Viaje completado. Total: $${Number(ride.fare || 0).toFixed(2)}`, 'success', 5000);
    resetActiveRideState();
    switchView('history');
  }

  function resetActiveRideState() {
    activeRide = null;
    navActiveRide.style.display = 'none';
    if (driverMarker) {
      driverMarker.setMap(null);
      driverMarker = null;
    }
  }

  async function cancelActiveTrip() {
    if (!activeRide) return;
    const confirmCancel = confirm('¿Estás seguro de que deseas cancelar este viaje?');
    if (!confirmCancel) return;

    try {
      btnCancelActiveRide.disabled = true;
      btnCancelActiveRide.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cancelando...';

      await apiRequest(`/api/passenger/rides/${activeRide.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelado por el pasajero desde la app' }),
      });

      showToast('Viaje cancelado correctamente', 'info');
      resetActiveRideState();
      switchView('request');
    } catch (err) {
      showToast('No se pudo cancelar el viaje: ' + err.message, 'error');
    } finally {
      btnCancelActiveRide.disabled = false;
      btnCancelActiveRide.innerHTML = '<i class="fa-solid fa-ban"></i> Cancelar Viaje';
    }
  }

  // --- History & Reservations ---
  async function loadHistory() {
    try {
      historyListContainer.innerHTML = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Cargando historial...</div>';
      const rides = await apiRequest('/api/passenger/rides');
      historyCountBadge.textContent = `${rides.length} viajes`;

      if (rides.length === 0) {
        historyListContainer.innerHTML = `
          <div class="empty-state">
            <i class="fa-solid fa-route"></i>
            <p>Aún no tienes viajes registrados.</p>
          </div>
        `;
        return;
      }

      historyListContainer.innerHTML = rides
        .map((r) => {
          const dateStr = new Date(r.createdAt || Date.now()).toLocaleDateString('es-PR', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });

          const statusClass = r.status === 'completed' ? 'status-completed' : r.status === 'cancelled' ? 'status-cancelled' : 'status-in-progress';
          const statusText = r.status === 'completed' ? 'Completado' : r.status === 'cancelled' ? 'Cancelado' : r.status;

          return `
            <div class="trip-card">
              <div class="trip-card-header">
                <span class="trip-date">${dateStr}</span>
                <span class="trip-status ${statusClass}">${statusText}</span>
              </div>
              <div class="trip-card-body">
                <div class="trip-route">
                  <div class="route-item">
                    <i class="fa-solid fa-circle-dot icon-origin"></i>
                    <span>${r.pickup}</span>
                  </div>
                  <div class="route-item">
                    <i class="fa-solid fa-location-dot icon-dest"></i>
                    <span>${r.dropoff}</span>
                  </div>
                </div>
                <div class="trip-meta-row">
                  <div class="trip-driver">
                    <i class="fa-solid fa-user"></i> ${r.driverName || 'Sin conductor'}
                  </div>
                  <div class="trip-fare">
                    $${Number(r.fare || 0).toFixed(2)}
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    } catch (err) {
      historyListContainer.innerHTML = `<div class="error-box">Error al cargar historial: ${err.message}</div>`;
    }
  }

  async function loadReservations() {
    try {
      reservationsListContainer.innerHTML = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Cargando reservas...</div>';
      const reservations = await apiRequest('/api/passenger/reservations');
      reservationsCountBadge.textContent = `${reservations.length} activas`;

      if (reservations.length === 0) {
        reservationsListContainer.innerHTML = `
          <div class="empty-state">
            <i class="fa-solid fa-calendar-check"></i>
            <p>No tienes reservas programadas.</p>
          </div>
        `;
        return;
      }

      reservationsListContainer.innerHTML = reservations
        .map((res) => {
          const dateStr = new Date(res.scheduledTime || res.createdAt).toLocaleString('es-PR', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });

          return `
            <div class="reservation-card">
              <div class="reservation-header">
                <span class="reservation-time"><i class="fa-solid fa-clock"></i> ${dateStr}</span>
                <span class="reservation-badge">Programada</span>
              </div>
              <div class="reservation-body">
                <p><strong>Origen:</strong> ${res.pickup}</p>
                <p><strong>Destino:</strong> ${res.dropoff}</p>
                <p class="reservation-fare">Tarifa Estimada: <strong>$${Number(res.fare || 0).toFixed(2)}</strong></p>
              </div>
              <div class="reservation-actions">
                <button class="btn-cancel-reservation" onclick="window.cancelReservation('${res.id}')">
                  <i class="fa-solid fa-calendar-xmark"></i> Cancelar Reserva
                </button>
              </div>
            </div>
          `;
        })
        .join('');
    } catch (err) {
      reservationsListContainer.innerHTML = `<div class="error-box">Error al cargar reservas: ${err.message}</div>`;
    }
  }

  window.cancelReservation = async function (id) {
    if (!confirm('¿Deseas cancelar esta reserva?')) return;
    try {
      await apiRequest(`/api/passenger/rides/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Reserva cancelada por el pasajero' }),
      });
      showToast('Reserva cancelada exitosamente', 'info');
      loadReservations();
    } catch (err) {
      showToast('Error cancelando reserva: ' + err.message, 'error');
    }
  };

  // --- Profile Flow ---
  async function loadProfile() {
    try {
      const profile = await apiRequest('/api/passenger/profile');
      currentUser = profile;
      profileNameDisplay.textContent = profile.name || 'Pasajero';
      inputProfileName.value = profile.name || '';
      inputProfilePhone.value = profile.phone || '';
      inputProfileEmail.value = profile.email || '';
      profileCompletedTrips.textContent = profile.completedTrips || 0;
      profileActiveReservations.textContent = profile.activeReservations || 0;
    } catch (err) {
      showToast('Error cargando perfil: ' + err.message, 'error');
    }
  }

  async function saveProfile() {
    try {
      btnSaveProfile.disabled = true;
      btnSaveProfile.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';

      const updated = await apiRequest('/api/passenger/profile', {
        method: 'PUT',
        body: JSON.stringify({
          name: inputProfileName.value.trim(),
          phone: inputProfilePhone.value.trim(),
          email: inputProfileEmail.value.trim(),
        }),
      });

      currentUser = updated.passenger;
      headerUserName.textContent = currentUser.name;
      showToast('Perfil actualizado con éxito', 'success');
    } catch (err) {
      showToast('Error guardando perfil: ' + err.message, 'error');
    } finally {
      btnSaveProfile.disabled = false;
      btnSaveProfile.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Guardar Cambios';
    }
  }

  // --- Dark Map Theme ---
  function getDarkMapStyle() {
    return [
      { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
      { elementType: 'labels.text.stroke', stylers: [{ color: '#242f3e' }] },
      { elementType: 'labels.text.fill', stylers: [{ color: '#746855' }] },
      {
        featureType: 'administrative.locality',
        elementType: 'labels.text.fill',
        stylers: [{ color: '#d59563' }],
      },
      {
        featureType: 'poi',
        elementType: 'labels.text.fill',
        stylers: [{ color: '#d59563' }],
      },
      {
        featureType: 'road',
        elementType: 'geometry',
        stylers: [{ color: '#38414e' }],
      },
      {
        featureType: 'road',
        elementType: 'geometry.stroke',
        stylers: [{ color: '#212a37' }],
      },
      {
        featureType: 'road',
        elementType: 'labels.text.fill',
        stylers: [{ color: '#9ca5b3' }],
      },
      {
        featureType: 'road.highway',
        elementType: 'geometry',
        stylers: [{ color: '#746855' }],
      },
      {
        featureType: 'road.highway',
        elementType: 'geometry.stroke',
        stylers: [{ color: '#1f2835' }],
      },
      {
        featureType: 'transit',
        elementType: 'geometry',
        stylers: [{ color: '#2f3948' }],
      },
      {
        featureType: 'water',
        elementType: 'geometry',
        stylers: [{ color: '#17263c' }],
      },
    ];
  }

  // --- Event Listeners Initialization ---
  function setupEventListeners() {
    // Navigation
    navButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.target.replace('screen', '');
        switchView(target.charAt(0).toLowerCase() + target.slice(1));
      });
    });

    // Auth Buttons
    const btnDemo = document.getElementById('btnDemoPassenger');
    if (btnDemo) btnDemo.addEventListener('click', loginAsDemo);

    const btnGoogle = document.getElementById('btnGoogleSignIn');
    if (btnGoogle) {
      btnGoogle.addEventListener('click', () => {
        // Fallback / standard Google signIn demo flow
        loginAsDemo();
      });
    }

    btnLogout.addEventListener('click', logout);
    btnProfileLogout.addEventListener('click', logout);

    // Mode Toggle
    tabImmediate.addEventListener('click', () => {
      tabImmediate.classList.add('active');
      tabScheduled.classList.remove('active');
      scheduledPickerBox.style.display = 'none';
      if (currentEstimate) {
        btnConfirmText.textContent = 'Solicitar TaxiPro';
      }
    });

    tabScheduled.addEventListener('click', () => {
      tabScheduled.classList.add('active');
      tabImmediate.classList.remove('active');
      scheduledPickerBox.style.display = 'block';

      // Set default min time: now + 30 mins
      const minDate = new Date(Date.now() + 30 * 60 * 1000);
      inputScheduledTime.min = minDate.toISOString().slice(0, 16);
      if (!inputScheduledTime.value) {
        inputScheduledTime.value = minDate.toISOString().slice(0, 16);
      }

      if (currentEstimate) {
        btnConfirmText.textContent = 'Confirmar Reserva';
      }
    });

    // Geolocation quick button
    btnCurrentLocation.addEventListener('click', () => {
      if (!navigator.geolocation) {
        showToast('Geolocalización no soportada por el navegador', 'error');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          pickupCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          if (map) map.setCenter(pickupCoords);
          if (pickupMarker) pickupMarker.setMap(null);
          pickupMarker = new google.maps.Marker({
            position: pickupCoords,
            map: map,
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: '#2ecc71',
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 2,
            },
          });
          reverseGeocode(pickupCoords, (addr) => {
            inputPickup.value = addr || 'Mi ubicación actual';
            recalculateEstimate();
          });
        },
        (err) => showToast('Error al obtener ubicación: ' + err.message, 'error')
      );
    });

    // Confirm CTA
    btnConfirmTrip.addEventListener('click', confirmRideRequest);

    // Cancel Active Trip
    btnCancelActiveRide.addEventListener('click', cancelActiveTrip);

    // Profile Save
    btnSaveProfile.addEventListener('click', saveProfile);
  }

  // --- Bootstrap ---
  window.addEventListener('DOMContentLoaded', () => {
    setupEventListeners();
    initMaps();

    // Check existing session
    const savedToken = localStorage.getItem('taxipro_passenger_token');
    if (savedToken) {
      authToken = savedToken;
      afterLogin();
    } else {
      switchView('auth');
    }
  });
})();
