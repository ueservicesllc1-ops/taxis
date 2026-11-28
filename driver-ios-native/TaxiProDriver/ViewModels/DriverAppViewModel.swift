import Foundation
import SwiftUI
import Combine
import CoreLocation
import AudioToolbox
import AVFoundation
import FirebaseCore
import FirebaseAuth

enum AppRoute {
    case loading
    case login
    case registration
    case pendingVerification
    case mainMap
}

@MainActor
final class DriverAppViewModel: ObservableObject {
    // MARK: - Navigation & Auth
    @Published var route: AppRoute = .loading
    @Published var firebaseUser: User?
    @Published var driverProfile: DriverProfile?
    @Published var isBusy: Bool = false
    @Published var toastMessage: String?

    // MARK: - Online / Offline & Socket
    @Published var isOnline: Bool = false
    @Published var isSocketConnected: Bool = false
    @Published var soundEnabled: Bool = true

    // MARK: - Offers & Active Ride
    @Published var activeOffer: Ride?
    @Published var queuedOffers: [Ride] = []
    @Published var offerSecondsRemaining: Int = AppConfig.offerTimeoutSeconds
    @Published var offerProgress: Double = 1.0

    @Published var currentRide: Ride?
    @Published var waitingSeconds: Int = 0

    // MARK: - In-App Turn-by-Turn Navigation & Geofence
    @Published var isNavigatingInApp: Bool = false
    @Published var navNextInstruction: String = ""
    @Published var navStepDistanceText: String = ""
    @Published var navEtaText: String = ""
    @Published var resolvedPickupCoord: CLLocationCoordinate2D?
    @Published var resolvedDropoffCoord: CLLocationCoordinate2D?

    private let speechSynthesizer = AVSpeechSynthesizer()
    private var lastSpokenInstruction: String = ""

    // MARK: - Earnings & History
    @Published var earnings: EarningsSummary = EarningsSummary()
    @Published var tripHistory: [DriverTripHistoryItem] = []

    // MARK: - Services
    let locationManager = LocationManager()
    let socketService = SocketService()

    private var authStateHandle: AuthStateDidChangeListenerHandle?
    private var offerTimer: Timer?
    private var waitingTimer: Timer?
    private var locationPingTimer: Timer?

    init() {
        if FirebaseApp.app() == nil {
            FirebaseApp.configure()
        }
        setupSocketCallbacks()
        setupLocationCallbacks()
        observeFirebaseAuth()
    }

    deinit {
        if let handle = authStateHandle {
            Auth.auth().removeStateDidChangeListener(handle)
        }
        offerTimer?.invalidate()
        waitingTimer?.invalidate()
        locationPingTimer?.invalidate()
    }

    // MARK: - Auth Lifecycle
    private func observeFirebaseAuth() {
        authStateHandle = Auth.auth().addStateDidChangeListener { [weak self] _, user in
            Task { @MainActor in
                guard let self else { return }
                self.firebaseUser = user
                if let user {
                    await self.loadDriverProfile(uid: user.uid)
                } else {
                    self.driverProfile = nil
                    self.isOnline = false
                    self.currentRide = nil
                    self.activeOffer = nil
                    self.socketService.disconnect()
                    self.route = .login
                }
            }
        }
    }

    func signInWithGoogle() async {
        isBusy = true
        defer { isBusy = false }
        do {
            let user = try await AuthService.shared.signInWithGoogle()
            firebaseUser = user
            await loadDriverProfile(uid: user.uid)
        } catch {
            showToast("Error al iniciar sesión: \(error.localizedDescription)")
        }
    }

    func signOut() {
        Task {
            if isOnline {
                await toggleOnlineStatus()
            }
            do {
                try AuthService.shared.signOut()
                socketService.disconnect()
                route = .login
            } catch {
                showToast("No se pudo cerrar sesión")
            }
        }
    }

    func loadDriverProfile(uid: String) async {
        do {
            let profile = try await AuthService.shared.fetchDriverProfile(uid: uid)
            applyDriverProfile(profile)

            // Escuchar cambios en tiempo real desde Firestore (ej. cuando la central aprueba)
            AuthService.shared.listenDriverProfile(uid: uid) { [weak self] updated in
                Task { @MainActor in
                    self?.applyDriverProfile(updated)
                }
            }
        } catch {
            showToast("Error verificando cuenta: \(error.localizedDescription)")
            route = .login
        }
    }

    func refreshDriverStatus() async {
        guard let uid = firebaseUser?.uid else { return }
        isBusy = true
        defer { isBusy = false }
        await loadDriverProfile(uid: uid)
    }

    private func applyDriverProfile(_ profile: DriverProfile?) {
        self.driverProfile = profile
        guard let profile else {
            self.route = .registration
            return
        }

        if profile.resolvedApprovalStatus == .approved {
            self.route = .mainMap
            self.locationManager.requestPermissionAndStart()
            self.connectSocketIfNeeded()
            Task { await self.loadEarningsAndTrips() }
        } else {
            self.isOnline = false
            self.route = .pendingVerification
        }
    }

    // MARK: - Registration Wizard Submission
    struct RegistrationPayload {
        var name: String
        var email: String
        var phone: String
        var dob: String
        var address: String
        var city: String
        var state: String
        var zip: String
        var ssn: String
        var brand: String
        var model: String
        var year: String
        var color: String
        var plate: String
        var plateState: String
        var vin: String
        var vehicleType: String
        var capacity: Int
        var doors: Int
        var fuelType: String
        var photoFront: Data?
        var photoBack: Data?
        var photoSide: Data?
        var photoInterior: Data?
        var licenseData: Data?
        var licenseExpiry: String
        var registrationData: Data?
        var registrationExpiry: String
        var insuranceData: Data?
        var insuranceExpiry: String
        var addressProofData: Data?
    }

    func submitRegistration(_ form: RegistrationPayload) async -> Bool {
        guard let user = firebaseUser else { return false }
        isBusy = true
        defer { isBusy = false }

        do {
            let token = try await AuthService.shared.getIDToken()

            // Subir archivos a Backblaze B2 vía servidor
            let licenseUrl = try await uploadOptional(form.licenseData, name: "license.jpg", category: "license", token: token)
            let regUrl = try await uploadOptional(form.registrationData, name: "registration.jpg", category: "registration", token: token)
            let insUrl = try await uploadOptional(form.insuranceData, name: "insurance.jpg", category: "insurance", token: token)
            let addrUrl = try await uploadOptional(form.addressProofData, name: "address_proof.jpg", category: "address_proof", token: token)

            let frontUrl = try await uploadOptional(form.photoFront, name: "vehicle_front.jpg", category: "vehicle_front", token: token)
            let backUrl = try await uploadOptional(form.photoBack, name: "vehicle_back.jpg", category: "vehicle_back", token: token)
            let sideUrl = try await uploadOptional(form.photoSide, name: "vehicle_side.jpg", category: "vehicle_side", token: token)
            let interiorUrl = try await uploadOptional(form.photoInterior, name: "vehicle_interior.jpg", category: "vehicle_interior", token: token)

            let nowIso = ISO8601DateFormatter().string(from: Date())
            func docEntry(_ type: String, _ url: String, _ expiry: String?) -> [String: Any] {
                var entry: [String: Any] = [:]
                entry["type"] = type
                entry["url"] = url
                entry["secureUrl"] = url
                entry["uploadedAt"] = nowIso
                entry["status"] = "pending"
                if let expiry = expiry, !expiry.isEmpty {
                    entry["expiryDate"] = expiry
                } else {
                    entry["expiryDate"] = NSNull()
                }
                return entry
            }

            var photos: [String: Any] = [:]
            photos["front"] = frontUrl
            photos["back"] = backUrl
            photos["side"] = sideUrl
            photos["interior"] = interiorUrl

            var vehicle: [String: Any] = [:]
            vehicle["brand"] = form.brand
            vehicle["model"] = form.model
            vehicle["year"] = form.year
            vehicle["color"] = form.color
            vehicle["plate"] = form.plate.uppercased()
            vehicle["plateState"] = form.plateState.uppercased()
            vehicle["vin"] = form.vin.uppercased()
            vehicle["vehicleType"] = form.vehicleType
            vehicle["capacity"] = form.capacity
            vehicle["doors"] = form.doors
            vehicle["fuelType"] = form.fuelType
            vehicle["photos"] = photos

            var documents: [String: Any] = [:]
            documents["license"] = docEntry("license", licenseUrl, form.licenseExpiry)
            documents["licenseUrl"] = licenseUrl
            documents["registration"] = docEntry("registration", regUrl, form.registrationExpiry)
            documents["registrationUrl"] = regUrl
            documents["insurance"] = docEntry("insurance", insUrl, form.insuranceExpiry)
            documents["insuranceUrl"] = insUrl
            documents["address_proof"] = docEntry("address_proof", addrUrl, nil)
            documents["addressProofUrl"] = addrUrl

            var driverData: [String: Any] = [:]
            driverData["id"] = user.uid
            driverData["driverId"] = user.uid
            driverData["name"] = form.name
            driverData["email"] = form.email
            driverData["phone"] = form.phone
            driverData["dob"] = form.dob
            driverData["address"] = form.address
            driverData["city"] = form.city
            driverData["state"] = form.state.uppercased()
            driverData["zip"] = form.zip
            driverData["ssnItinMasked"] = form.ssn
            driverData["vehicle"] = vehicle
            driverData["documents"] = documents
            driverData["approvalStatus"] = "pending"
            driverData["status"] = "pending"
            driverData["available"] = false
            driverData["isOnline"] = false
            driverData["rating"] = 5.0
            driverData["ridesCompleted"] = 0
            driverData["createdAt"] = nowIso
            driverData["updatedAt"] = nowIso

            try await AuthService.shared.saveDriverProfile(uid: user.uid, data: driverData)
            await APIService.shared.registerDriverOnBackend(payload: driverData, token: token)
            await loadDriverProfile(uid: user.uid)
            showToast("¡Solicitud enviada! En revisión por la central.")
            return true
        } catch {
            showToast("Error enviando registro: \(error.localizedDescription)")
            return false
        }
    }

    func uploadSelectiveDocument(docType: String, fileData: Data, expiryDate: String?, notes: String) async -> Bool {
        isBusy = true
        defer { isBusy = false }
        do {
            let token = try await AuthService.shared.getIDToken()
            let uploadedUrl = try await APIService.shared.uploadFile(
                data: fileData,
                filename: "\(docType).jpg",
                mimeType: "image/jpeg",
                category: docType,
                token: token
            )
            try await APIService.shared.updateSelectiveDocument(
                docType: docType,
                urlString: uploadedUrl,
                expiryDate: expiryDate,
                notes: notes,
                token: token
            )
            await refreshDriverStatus()
            showToast("Documento enviado a revisión.")
            return true
        } catch {
            showToast("Error subiendo documento: \(error.localizedDescription)")
            return false
        }
    }

    private func uploadOptional(_ data: Data?, name: String, category: String, token: String) async throws -> String {
        guard let data else { return "" }
        return try await APIService.shared.uploadFile(
            data: data,
            filename: name,
            mimeType: "image/jpeg",
            category: category,
            token: token
        )
    }

    // MARK: - Socket & Location Setup
    private func connectSocketIfNeeded() {
        guard !socketService.isConnected else { return }
        Task {
            let token = try? await AuthService.shared.getIDToken()
            socketService.connect(authToken: token)
        }

        locationPingTimer?.invalidate()
        locationPingTimer = Timer.scheduledTimer(withTimeInterval: 6.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self,
                      self.socketService.isConnected,
                      self.locationManager.hasRealFix,
                      let coord = self.locationManager.currentCoordinate else { return }
                self.socketService.emitLocation(coord, heading: self.locationManager.heading)
            }
        }
    }

    private func setupLocationCallbacks() {
        locationManager.onLocationUpdated = { [weak self] coord, heading in
            Task { @MainActor in
                guard let self, self.socketService.isConnected else { return }
                self.socketService.emitLocation(coord, heading: heading)
            }
        }
    }

    private func updateScreenKeepAwake() {
        UIApplication.shared.isIdleTimerDisabled = (isOnline || currentRide != nil)
    }

    func handleAppBecameActive() {
        updateScreenKeepAwake()
        guard route == .mainMap, let profile = driverProfile else { return }
        if !socketService.isConnected {
            connectSocketIfNeeded()
        } else if isOnline {
            socketService.registerDriver(profile: profile, location: locationManager.currentCoordinate)
            socketService.emitAvailability(driverId: profile.id, available: true, location: locationManager.currentCoordinate)
        }
    }

    private func setupSocketCallbacks() {
        socketService.onConnect = { [weak self] in
            guard let self else { return }
            self.isSocketConnected = true
            if let profile = self.driverProfile {
                if self.isOnline || self.currentRide != nil {
                    self.socketService.registerDriver(profile: profile, location: self.locationManager.currentCoordinate)
                    self.socketService.emitAvailability(driverId: profile.id, available: self.isOnline, location: self.locationManager.currentCoordinate)
                }
            }
        }

        socketService.onDisconnect = { [weak self] in
            self?.isSocketConnected = false
        }

        socketService.onNewRide = { [weak self] ride in
            guard let self, self.isOnline, self.currentRide == nil else { return }
            if !self.queuedOffers.contains(where: { $0.id == ride.id }) {
                self.queuedOffers.insert(ride, at: 0)
            }
            self.playAlertFeedback()
            if self.activeOffer == nil {
                self.presentOffer(ride)
            }
        }

        socketService.onRideAssigned = { [weak self] ride in
            guard let self else { return }
            self.dismissOffer()
            self.queuedOffers.removeAll { $0.id == ride.id }
            self.currentRide = ride
            self.isNavigatingInApp = true
            self.lastSpokenInstruction = ""
            self.resolveRideCoordinates(for: ride)
            self.updateScreenKeepAwake()
            self.playSuccessFeedback()
            self.showToast("Viaje confirmado. Navegación iniciada hacia recogida.")
        }

        socketService.onRideExpired = { [weak self] rideId in
            guard let self else { return }
            self.queuedOffers.removeAll { $0.id == rideId }
            if self.activeOffer?.id == rideId {
                self.dismissOffer()
                self.showToast("La oferta expiró.")
                if let next = self.queuedOffers.first, self.isOnline {
                    self.presentOffer(next)
                }
            }
        }

        socketService.onRideCancelled = { [weak self] rideId in
            guard let self else { return }
            self.handleRideCleared(rideId: rideId, message: "El viaje fue cancelado por la central.")
        }

        socketService.onRideUpdate = { [weak self] rideId, status in
            guard let self else { return }
            if status == "cancelled" || status == "expired" || status == "completed" {
                let msg = status == "cancelled" ? "El viaje fue cancelado." : nil
                self.handleRideCleared(rideId: rideId, message: msg)
            }
        }

        socketService.onRideError = { [weak self] msg in
            self?.showToast(msg)
        }

        socketService.onVerificationRestricted = { [weak self] msg in
            self?.isOnline = false
            self?.showToast(msg)
        }

        socketService.onDriverStatusUpdated = { [weak self] driverId in
            guard let self, self.firebaseUser?.uid == driverId else { return }
            Task { await self.refreshDriverStatus() }
        }
    }

    // MARK: - Online / Offline Toggle ("IR" Button)
    func toggleOnlineStatus() async {
        guard let profile = driverProfile, profile.resolvedApprovalStatus == .approved else {
            showToast("Tu cuenta debe estar aprobada para conectarte.")
            return
        }

        let target = !isOnline
        isOnline = target
        updateScreenKeepAwake()

        let coord = locationManager.currentCoordinate
        do {
            try await AuthService.shared.updateAvailability(
                uid: profile.id,
                available: target,
                lat: coord?.latitude ?? 0,
                lng: coord?.longitude ?? 0
            )

            if !socketService.isConnected {
                connectSocketIfNeeded()
            }

            if target {
                // Re-registrar conductor en el servidor antes de marcar disponible (evita que falte en el Map del servidor)
                socketService.registerDriver(profile: profile, location: coord)
                socketService.emitAvailability(driverId: profile.id, available: true, location: coord)
                UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                showToast("Tienes conexión • Buscando viajes cercanos...")
            } else {
                socketService.emitAvailability(driverId: profile.id, available: false, location: coord)
                dismissOffer()
                queuedOffers.removeAll()
                showToast("Estás desconectado")
            }
        } catch {
            isOnline = !target
            updateScreenKeepAwake()
            showToast("No se pudo actualizar tu estado de conexión")
        }
    }

    // MARK: - Offer Handling (15s Countdown)
    func presentOffer(_ ride: Ride) {
        activeOffer = ride
        offerSecondsRemaining = AppConfig.offerTimeoutSeconds
        offerProgress = 1.0

        offerTimer?.invalidate()
        let startTime = Date()
        let total = Double(AppConfig.offerTimeoutSeconds)

        offerTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                let elapsed = Date().timeIntervalSince(startTime)
                let remaining = max(0, total - elapsed)
                self.offerProgress = remaining / total
                self.offerSecondsRemaining = Int(ceil(remaining))

                if remaining <= 0 {
                    let expId = self.activeOffer?.id
                    self.queuedOffers.removeAll { $0.id == expId }
                    self.dismissOffer()
                    if let next = self.queuedOffers.first, self.isOnline {
                        self.presentOffer(next)
                    }
                }
            }
        }
    }

    func dismissOffer() {
        offerTimer?.invalidate()
        offerTimer = nil
        activeOffer = nil
    }

    func acceptActiveOffer() {
        guard let offer = activeOffer, let uid = firebaseUser?.uid else { return }
        socketService.acceptRide(rideId: offer.id, driverId: uid)
        offerTimer?.invalidate()
    }

    func rejectActiveOffer() {
        guard let offer = activeOffer, let uid = firebaseUser?.uid else { return }
        socketService.rejectRide(rideId: offer.id, driverId: uid)
        queuedOffers.removeAll { $0.id == offer.id }
        dismissOffer()
        showToast("Viaje rechazado")
        if let next = queuedOffers.first, isOnline {
            presentOffer(next)
        }
    }

    // MARK: - Active Trip Stages
    func markArrivedAtPickup() {
        guard var ride = currentRide else { return }
        socketService.emitArrivedAtPickup(rideId: ride.id)
        ride.status = "arrived_at_pickup"
        currentRide = ride
        startWaitingTimer()
        showToast("Se notificó al pasajero que llegaste")
    }

    func startActiveTrip() {
        guard var ride = currentRide else { return }
        stopWaitingTimer()
        socketService.emitStartRide(rideId: ride.id)
        ride.status = "in_progress"
        currentRide = ride
        showToast("Viaje iniciado hacia el destino")
    }

    func completeActiveTrip(finalFare: Double) {
        guard let ride = currentRide else { return }
        socketService.emitCompleteRide(rideId: ride.id, fare: finalFare)
        earnings.todayTrips += 1
        earnings.todayEarnings += finalFare
        earnings.totalTrips += 1
        earnings.totalEarnings += finalFare
        stopWaitingTimer()
        currentRide = nil
        isNavigatingInApp = false
        navNextInstruction = ""
        navStepDistanceText = ""
        navEtaText = ""
        resolvedPickupCoord = nil
        resolvedDropoffCoord = nil
        updateScreenKeepAwake()
        playSuccessFeedback()
        showToast(String(format: "¡Viaje completado! +$%.2f", finalFare))
        Task { await loadEarningsAndTrips() }
    }

    func cancelActiveTrip(reason: String) {
        guard let ride = currentRide else { return }
        socketService.emitCancelRide(rideId: ride.id, reason: reason)
        stopWaitingTimer()
        currentRide = nil
        isNavigatingInApp = false
        navNextInstruction = ""
        navStepDistanceText = ""
        navEtaText = ""
        resolvedPickupCoord = nil
        resolvedDropoffCoord = nil
        updateScreenKeepAwake()
        showToast("Viaje cancelado")
    }

    private func handleRideCleared(rideId: String, message: String?) {
        var didClear = false
        if rideId.isEmpty || currentRide?.id == rideId {
            if currentRide != nil { didClear = true }
            stopWaitingTimer()
            currentRide = nil
            isNavigatingInApp = false
            navNextInstruction = ""
            navStepDistanceText = ""
            navEtaText = ""
            resolvedPickupCoord = nil
            resolvedDropoffCoord = nil
            updateScreenKeepAwake()
        }
        if rideId.isEmpty || activeOffer?.id == rideId {
            if activeOffer != nil { didClear = true }
            dismissOffer()
        }
        if rideId.isEmpty {
            queuedOffers.removeAll()
        } else {
            queuedOffers.removeAll { $0.id == rideId }
        }
        if didClear, let message {
            showToast(message)
        }
    }

    // MARK: - Geofence & In-App Turn-by-Turn Helpers
    func resolveRideCoordinates(for ride: Ride) {
        resolvedPickupCoord = ride.pickup.coordinate
        resolvedDropoffCoord = ride.destination.coordinate

        if resolvedPickupCoord == nil, !ride.pickup.address.isEmpty {
            CLGeocoder().geocodeAddressString(ride.pickup.address) { [weak self] placemarks, _ in
                if let loc = placemarks?.first?.location?.coordinate {
                    Task { @MainActor in self?.resolvedPickupCoord = loc }
                }
            }
        }
        if resolvedDropoffCoord == nil, !ride.destination.address.isEmpty {
            CLGeocoder().geocodeAddressString(ride.destination.address) { [weak self] placemarks, _ in
                if let loc = placemarks?.first?.location?.coordinate {
                    Task { @MainActor in self?.resolvedDropoffCoord = loc }
                }
            }
        }
    }

    func distanceToPickupMeters() -> Double? {
        guard let driver = locationManager.currentCoordinate,
              let target = resolvedPickupCoord ?? currentRide?.pickup.coordinate else { return nil }
        return CLLocation(latitude: driver.latitude, longitude: driver.longitude)
            .distance(from: CLLocation(latitude: target.latitude, longitude: target.longitude))
    }

    func distanceToDropoffMeters() -> Double? {
        guard let driver = locationManager.currentCoordinate,
              let target = resolvedDropoffCoord ?? currentRide?.destination.coordinate else { return nil }
        return CLLocation(latitude: driver.latitude, longitude: driver.longitude)
            .distance(from: CLLocation(latitude: target.latitude, longitude: target.longitude))
    }

    func formatDistance(_ meters: Double) -> String {
        if meters < 1000 {
            return "\(Int(meters.rounded())) m"
        }
        return String(format: "%.1f km", meters / 1000.0)
    }

    func updateInAppNavigation(instruction: String, stepDistanceMeters: Double, totalEtaSeconds: TimeInterval, totalDistanceMeters: Double) {
        let cleanInstr = instruction.isEmpty ? "Sigue la ruta marcada en el mapa" : instruction
        navNextInstruction = cleanInstr
        navStepDistanceText = formatDistance(stepDistanceMeters)
        let mins = max(1, Int((totalEtaSeconds / 60.0).rounded()))
        navEtaText = "\(mins) min • \(formatDistance(totalDistanceMeters))"

        if isNavigatingInApp && soundEnabled && cleanInstr != lastSpokenInstruction && !instruction.isEmpty {
            lastSpokenInstruction = cleanInstr
            let utterance = AVSpeechUtterance(string: cleanInstr)
            utterance.voice = AVSpeechSynthesisVoice(language: "es-MX") ?? AVSpeechSynthesisVoice(language: "es-ES")
            utterance.rate = 0.5
            speechSynthesizer.stopSpeaking(at: .immediate)
            speechSynthesizer.speak(utterance)
        }
    }

    private func startWaitingTimer() {
        stopWaitingTimer()
        waitingSeconds = 0
        waitingTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.waitingSeconds += 1
            }
        }
    }

    private func stopWaitingTimer() {
        waitingTimer?.invalidate()
        waitingTimer = nil
        waitingSeconds = 0
    }

    // MARK: - Earnings & Trips
    func loadEarningsAndTrips() async {
        guard let uid = firebaseUser?.uid else { return }
        guard let token = try? await AuthService.shared.getIDToken() else { return }

        async let fetchedEarnings = APIService.shared.fetchEarnings(driverId: uid, token: token)
        async let fetchedTrips = APIService.shared.fetchTrips(driverId: uid, token: token)

        let e = await fetchedEarnings
        let t = await fetchedTrips

        earnings.todayEarnings = max(earnings.todayEarnings, e.todayEarnings)
        earnings.todayTrips = max(earnings.todayTrips, e.todayTrips)
        earnings.totalEarnings = max(earnings.totalEarnings, e.totalEarnings)
        earnings.totalTrips = max(earnings.totalTrips, e.totalTrips)
        tripHistory = t
    }

    // MARK: - Helpers
    func showToast(_ message: String) {
        toastMessage = message
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.2) { [weak self] in
            if self?.toastMessage == message {
                self?.toastMessage = nil
            }
        }
    }

    private func playAlertFeedback() {
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        if soundEnabled {
            AudioServicesPlaySystemSound(1007)
        }
    }

    private func playSuccessFeedback() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        if soundEnabled {
            AudioServicesPlaySystemSound(1025)
        }
    }
}
