import Foundation
import SocketIO
import CoreLocation

final class SocketService: ObservableObject {
    private var manager: SocketManager?
    private var socket: SocketIOClient?

    @Published var isConnected: Bool = false

    var onConnect: (() -> Void)?
    var onDisconnect: (() -> Void)?
    var onNewRide: ((Ride) -> Void)?
    var onRideAssigned: ((Ride) -> Void)?
    var onRideExpired: ((String) -> Void)?
    var onRideCancelled: ((String) -> Void)?
    var onRideUpdate: ((String, String) -> Void)?
    var onRideError: ((String) -> Void)?
    var onVerificationRestricted: ((String) -> Void)?
    var onDriverStatusUpdated: ((String) -> Void)?

    private var latestToken: String?

    func connect(authToken: String? = nil) {
        guard let url = URL(string: AppConfig.serverBaseURL) else { return }
        latestToken = authToken

        var config: SocketIOClientConfiguration = [
            .log(false),
            .compress,
            .version(.three),
            .reconnects(true),
            .reconnectAttempts(-1),
            .reconnectWait(2),
            .reconnectWaitMax(10)
        ]

        if let token = authToken {
            config.insert(.extraHeaders(["Authorization": "Bearer \(token)"]))
        }

        manager = SocketManager(socketURL: url, config: config)
        socket = manager?.defaultSocket

        registerHandlers()
        if let token = authToken {
            socket?.connect(withPayload: ["token": token])
        } else {
            socket?.connect()
        }
    }

    func disconnect() {
        socket?.disconnect()
        socket = nil
        manager = nil
        DispatchQueue.main.async {
            self.isConnected = false
        }
    }

    private func registerHandlers() {
        guard let socket = socket else { return }

        socket.on(clientEvent: .connect) { [weak self] _, _ in
            DispatchQueue.main.async {
                self?.isConnected = true
                self?.onConnect?()
            }
        }

        socket.on(clientEvent: .disconnect) { [weak self] _, _ in
            DispatchQueue.main.async {
                self?.isConnected = false
                self?.onDisconnect?()
            }
        }

        socket.on("ride:new") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any],
                  let ride = Self.parseRide(from: dict) else { return }
            DispatchQueue.main.async {
                self?.onNewRide?(ride)
            }
        }

        socket.on("ride:assigned") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any],
                  let ride = Self.parseRide(from: dict) else { return }
            DispatchQueue.main.async {
                self?.onRideAssigned?(ride)
            }
        }

        socket.on("ride:expired") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any],
                  let rideId = dict["rideId"] as? String else { return }
            DispatchQueue.main.async {
                self?.onRideExpired?(rideId)
            }
        }

        socket.on("ride:cancelled") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any] else { return }
            let rideId = (dict["id"] as? String) ?? (dict["rideId"] as? String) ?? ""
            DispatchQueue.main.async {
                self?.onRideCancelled?(rideId)
            }
        }

        socket.on("ride:update") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any] else { return }
            let rideId = (dict["id"] as? String) ?? (dict["rideId"] as? String) ?? ""
            let status = ((dict["status"] as? String) ?? "").lowercased()
            guard !rideId.isEmpty, !status.isEmpty else { return }
            DispatchQueue.main.async {
                self?.onRideUpdate?(rideId, status)
            }
        }

        socket.on("ride:error") { [weak self] data, _ in
            let msg = (data.first as? [String: Any])?["message"] as? String ?? "Error en la carrera"
            DispatchQueue.main.async {
                self?.onRideError?(msg)
            }
        }

        socket.on("driver:verification_restricted") { [weak self] data, _ in
            let msg = (data.first as? [String: Any])?["message"] as? String
                ?? "Tu cuenta está en revisión y no puede recibir viajes hasta ser aprobada."
            DispatchQueue.main.async {
                self?.onVerificationRestricted?(msg)
            }
        }

        socket.on("driver:status_updated") { [weak self] data, _ in
            guard let dict = data.first as? [String: Any] else { return }
            let driverId = (dict["driverId"] as? String) ?? (dict["id"] as? String) ?? ""
            DispatchQueue.main.async {
                self?.onDriverStatusUpdated?(driverId)
            }
        }
    }

    // MARK: - Outgoing Events
    func registerDriver(profile: DriverProfile, location: CLLocationCoordinate2D?) {
        let payload: [String: Any] = [
            "id": profile.id,
            "driverId": profile.id,
            "userId": profile.id,
            "name": profile.name,
            "email": profile.email,
            "phone": profile.phone,
            "vehicle": profile.vehicle.displayTitle,
            "plate": profile.vehicle.plate,
            "approvalStatus": profile.approvalStatus,
            "status": profile.status,
            "location": [
                "lat": location?.latitude ?? 0,
                "lng": location?.longitude ?? 0
            ]
        ]
        socket?.emit("register:driver", payload)
    }

    func emitAvailability(driverId: String, available: Bool, location: CLLocationCoordinate2D?) {
        var payload: [String: Any] = [
            "driverId": driverId,
            "available": available
        ]
        if let loc = location {
            payload["location"] = ["lat": loc.latitude, "lng": loc.longitude]
        }
        socket?.emit("driver:availability", payload)
    }

    func emitLocation(_ coordinate: CLLocationCoordinate2D, heading: Double) {
        socket?.emit("driver:location", [
            "lat": coordinate.latitude,
            "lng": coordinate.longitude,
            "heading": heading
        ])
    }

    func acceptRide(rideId: String, driverId: String) {
        socket?.emit("ride:accept", ["rideId": rideId, "driverId": driverId])
    }

    func rejectRide(rideId: String, driverId: String, reason: String = "driver_declined") {
        socket?.emit("ride:rejected", ["rideId": rideId, "driverId": driverId, "reason": reason])
    }

    func emitArrivedAtPickup(rideId: String) {
        socket?.emit("ride:arrived_at_pickup", ["rideId": rideId])
    }

    func emitStartRide(rideId: String) {
        socket?.emit("ride:picked_up", ["rideId": rideId])
        socket?.emit("ride:start", rideId)
    }

    func emitCompleteRide(rideId: String, fare: Double) {
        socket?.emit("ride:complete", ["rideId": rideId, "fare": fare])
    }

    func emitCancelRide(rideId: String, reason: String) {
        socket?.emit("ride:cancel", [
            "rideId": rideId,
            "reason": reason,
            "cancelledBy": "driver"
        ])
    }

    // MARK: - Parser
    private static func parseRide(from dict: [String: Any]) -> Ride? {
        guard let id = dict["id"] as? String else { return nil }

        let pickupDict = dict["pickup"] as? [String: Any]
        let destDict = dict["destination"] as? [String: Any]

        let pickupAddr = (pickupDict?["address"] as? String)
            ?? (dict["pickup"] as? String)
            ?? "Punto de recogida"
        let destAddr = (destDict?["address"] as? String)
            ?? (dict["destination"] as? String)
            ?? "Destino"

        let pickup = RideLocation(
            address: pickupAddr,
            lat: pickupDict?["lat"] as? Double,
            lng: pickupDict?["lng"] as? Double
        )
        let destination = RideLocation(
            address: destAddr,
            lat: destDict?["lat"] as? Double,
            lng: destDict?["lng"] as? Double
        )

        return Ride(
            id: id,
            status: (dict["status"] as? String) ?? "offered",
            customerName: (dict["customerName"] as? String) ?? "Pasajero",
            customerPhone: (dict["customerPhone"] as? String) ?? "",
            customerRating: (dict["customerRating"] as? Double) ?? 4.95,
            pickup: pickup,
            destination: destination,
            estimatedFare: (dict["estimatedFare"] as? Double) ?? (dict["price"] as? Double) ?? 12.0,
            fare: (dict["fare"] as? Double) ?? 0,
            distanceKm: (dict["distanceKm"] as? Double) ?? (dict["distance"] as? Double) ?? 0,
            durationMin: (dict["durationMin"] as? Int) ?? (dict["duration"] as? Int) ?? 0
        )
    }
}
