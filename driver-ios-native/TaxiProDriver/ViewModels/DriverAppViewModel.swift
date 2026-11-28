import Foundation
import SwiftUI
import Combine
import CoreLocation
import AudioToolbox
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
            let driverData: [String: Any] = [
                "id": user.uid,
                "driverId": user.uid,
                "name": form.name,
                "email": form.email,
                "phone": form.phone,
                "dob": form.dob,
                "address": form.address,
                "city": form.city,
                "state": form.state.uppercased(),
                "zip": form.zip,
                "ssnItinMasked": form.ssn,
                "vehicle": [
                    "brand": form.brand,
                    "model": form.model,
                    "year": form.year,
                    "color": form.color,
                    "plate": form.plate.uppercased(),
                    "plateState": form.plateState.uppercased(),
                    "vin": form.vin.uppercased(),
                    "vehicleType": form.vehicleType,
                    "capacity": form.capacity,
                    "doors": form.doors,
                    "fuelType": form.fuelType,
                    "photos": [
                        "front": frontUrl,
                        "back": backUrl,
                        "side": sideUrl,
                        "interior": interiorUrl
                    ]
                ],
                "documents": [
                    "license": [
                        "type": "license",
                        "url": licenseUrl,
                        "secureUrl": licenseUrl,
                        "expiryDate": form.licenseExpiry.isEmpty ? NSNull() : form.licenseExpiry,
                        "uploadedAt": nowIso,
                        "status": "pending"
                    ],
                    "licenseUrl": licenseUrl,
                    "registration": [
                        "type": "registration",
                        "url": regUrl,
                        "secureUrl": regUrl,
                        "expiryDate": form.registrationExpiry.isEmpty ? NSNull() : form.registrationExpiry,
                        "uploadedAt": nowIso,
                        "status": "pending"
                    ],
                    "registrationUrl": regUrl,
                    "insurance": [
                        "type": "insurance",
                        "url": insUrl,
                        "secureUrl": insUrl,
                        "expiryDate": form.insuranceExpiry.isEmpty ? NSNull() : form.insuranceExpiry,
                        "uploadedAt": nowIso,
                        "status": "pending"
                    ],
                    "insuranceUrl": insUrl,
                    "address_proof": [
                        "type": "address_proof",
                        "url": addrUrl,
                        "secureUrl": addrUrl,
                        "uploadedAt": nowIso,
                        "status": "pending"
                    ],
                    "addressProofUrl": addrUrl
                ],
                "approvalStatus": "pending",
                "status": "pending",
                "available": false,
                "isOnline": false,
                "rating": 5.0,
                "ridesCompleted": 0,
                "createdAt": nowIso,
                "updatedAt": nowIso
            ]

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

    private func setupSocketCallbacks() {
        socketService.onConnect = { [weak self] in
            guard let self else { return }
            self.isSocketConnected = true
            self.isOnline = false
            if let profile = self.driverProfile {
                self.socketService.registerDriver(profile: profile, location: self.locationManager.currentCoordinate)
                self.socketService.emitAvailability(driverId: profile.id, available: false, location: self.locationManager.currentCoordinate)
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
            self.playSuccessFeedback()
            self.showToast("Viaje confirmado. Dirígete al punto de recogida.")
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
            if self.currentRide?.id == rideId {
                self.stopWaitingTimer()
                self.currentRide = nil
                self.showToast("El viaje fue cancelado.")
            }
            if self.activeOffer?.id == rideId {
                self.dismissOffer()
            }
            self.queuedOffers.removeAll { $0.id == rideId }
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

        let coord = locationManager.currentCoordinate
        do {
            try await AuthService.shared.updateAvailability(
                uid: profile.id,
                available: target,
                lat: coord?.latitude ?? 0,
                lng: coord?.longitude ?? 0
            )
            socketService.emitAvailability(driverId: profile.id, available: target, location: coord)

            if target {
                UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                showToast("Tienes conexión • Buscando viajes cercanos...")
            } else {
                dismissOffer()
                queuedOffers.removeAll()
                showToast("Estás desconectado")
            }
        } catch {
            isOnline = !target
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
        playSuccessFeedback()
        showToast(String(format: "¡Viaje completado! +$%.2f", finalFare))
        Task { await loadEarningsAndTrips() }
    }

    func cancelActiveTrip(reason: String) {
        guard let ride = currentRide else { return }
        socketService.emitCancelRide(rideId: ride.id, reason: reason)
        stopWaitingTimer()
        currentRide = nil
        showToast("Viaje cancelado")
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
