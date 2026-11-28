import Foundation
import UIKit
import FirebaseCore
import FirebaseAuth
import FirebaseFirestore
import GoogleSignIn

final class AuthService {
    static let shared = AuthService()
    private var db: Firestore { Firestore.firestore() }
    private var driverListener: ListenerRegistration?

    private init() {}

    var currentUser: User? {
        Auth.auth().currentUser
    }

    func getIDToken() async throws -> String {
        guard let user = Auth.auth().currentUser else {
            throw NSError(domain: "AuthService", code: 401, userInfo: [NSLocalizedDescriptionKey: "Usuario no autenticado"])
        }
        return try await user.getIDToken()
    }

    @MainActor
    func signInWithGoogle() async throws -> User {
        guard let clientID = FirebaseApp.app()?.options.clientID else {
            throw NSError(domain: "AuthService", code: 500, userInfo: [NSLocalizedDescriptionKey: "Falta configurar GoogleService-Info.plist"])
        }

        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID)

        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let rootVC = windowScene.windows.first(where: { $0.isKeyWindow })?.rootViewController else {
            throw NSError(domain: "AuthService", code: 500, userInfo: [NSLocalizedDescriptionKey: "No se encontró RootViewController"])
        }

        let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: rootVC)
        guard let idToken = result.user.idToken?.tokenString else {
            throw NSError(domain: "AuthService", code: 401, userInfo: [NSLocalizedDescriptionKey: "No se obtuvo ID Token de Google"])
        }

        let credential = GoogleAuthProvider.credential(
            withIDToken: idToken,
            accessToken: result.user.accessToken.tokenString
        )

        let authResult = try await Auth.auth().signIn(with: credential)
        return authResult.user
    }

    func signOut() throws {
        stopListeningDriverProfile()
        GIDSignIn.sharedInstance.signOut()
        try Auth.auth().signOut()
    }

    func fetchDriverProfile(uid: String) async throws -> DriverProfile? {
        let snap = try await db.collection("drivers").document(uid).getDocument()
        guard snap.exists, let data = snap.data() else { return nil }
        return Self.parseDriverProfile(uid: uid, data: data)
    }

    func listenDriverProfile(uid: String, onChange: @escaping (DriverProfile?) -> Void) {
        stopListeningDriverProfile()
        driverListener = db.collection("drivers").document(uid).addSnapshotListener { snap, _ in
            guard let snap = snap, snap.exists, let data = snap.data() else {
                onChange(nil)
                return
            }
            onChange(Self.parseDriverProfile(uid: uid, data: data))
        }
    }

    func stopListeningDriverProfile() {
        driverListener?.remove()
        driverListener = nil
    }

    func saveDriverProfile(uid: String, data: [String: Any]) async throws {
        try await db.collection("drivers").document(uid).setData(data, merge: true)
    }

    func updateAvailability(uid: String, available: Bool, lat: Double, lng: Double) async throws {
        try await db.collection("drivers").document(uid).updateData([
            "available": available,
            "isOnline": available,
            "location": ["lat": lat, "lng": lng],
            "lastSeen": ISO8601DateFormatter().string(from: Date())
        ])
    }

    private static func parseDriverProfile(uid: String, data: [String: Any]) -> DriverProfile {
        let v = data["vehicle"] as? [String: Any] ?? [:]
        let vPhotos = v["photos"] as? [String: Any] ?? [:]

        let vehicle = VehicleInfo(
            brand: (v["brand"] as? String) ?? (v["make"] as? String) ?? "",
            model: (v["model"] as? String) ?? "",
            year: "\(v["year"] ?? "")",
            color: (v["color"] as? String) ?? "",
            plate: (v["plate"] as? String) ?? (data["plate"] as? String) ?? "",
            plateState: (v["plateState"] as? String) ?? "NJ",
            vin: (v["vin"] as? String) ?? "",
            vehicleType: (v["vehicleType"] as? String) ?? (v["type"] as? String) ?? "Sedan",
            capacity: (v["capacity"] as? Int) ?? 4,
            doors: (v["doors"] as? Int) ?? 4,
            fuelType: (v["fuelType"] as? String) ?? "Gasolina",
            photos: VehiclePhotos(
                front: (vPhotos["front"] as? String) ?? "",
                back: (vPhotos["back"] as? String) ?? "",
                side: (vPhotos["side"] as? String) ?? "",
                interior: (vPhotos["interior"] as? String) ?? ""
            )
        )

        let docs = data["documents"] as? [String: Any] ?? [:]
        let docChecks: [(String, String)] = [
            ("license", "Licencia de Conducir"),
            ("registration", "Registración del Vehículo"),
            ("insurance", "Póliza de Seguro"),
            ("address_proof", "Comprobante de Domicilio")
        ]

        var uploaded = 0, approved = 0, pending = 0, missing = 0, expiring = 0
        var missingLabels: [String] = []
        let now = Date()
        let isoFormatter = ISO8601DateFormatter()

        for (key, label) in docChecks {
            let item = docs[key]
            var hasUrl = false
            var itemStatus = "pending"
            var expiryStr: String?

            if let str = item as? String, !str.isEmpty {
                hasUrl = true
            } else if let dict = item as? [String: Any] {
                let u = (dict["secureUrl"] as? String) ?? (dict["url"] as? String) ?? ""
                hasUrl = !u.isEmpty
                itemStatus = ((dict["status"] as? String) ?? "pending").lowercased()
                expiryStr = dict["expiryDate"] as? String
            }

            if !hasUrl {
                missing += 1
                missingLabels.append(label)
            } else {
                uploaded += 1
                if itemStatus == "approved" {
                    approved += 1
                } else if itemStatus == "rejected" {
                    missing += 1
                    missingLabels.append("\(label) (Rechazado)")
                } else {
                    pending += 1
                }
                if let exp = expiryStr, let expDate = isoFormatter.date(from: exp),
                   expDate.timeIntervalSince(now) < 30 * 24 * 3600 {
                    expiring += 1
                }
            }
        }

        let approvalStatus = (data["approvalStatus"] as? String) ?? (data["status"] as? String) ?? "pending"
        let notes = (data["verificationNotes"] as? String)
            ?? (data["observations"] as? String)
            ?? (data["statusObservations"] as? String)

        return DriverProfile(
            id: uid,
            driverId: uid,
            name: (data["name"] as? String) ?? "Socio Conductor",
            email: (data["email"] as? String) ?? "",
            phone: (data["phone"] as? String) ?? "",
            dob: (data["dob"] as? String) ?? "",
            address: (data["address"] as? String) ?? "",
            city: (data["city"] as? String) ?? "",
            state: (data["state"] as? String) ?? "NJ",
            zip: (data["zip"] as? String) ?? "",
            ssnItinMasked: (data["ssnItinMasked"] as? String) ?? "***-**-****",
            vehicle: vehicle,
            approvalStatus: approvalStatus,
            status: (data["status"] as? String) ?? approvalStatus,
            verificationNotes: notes,
            rating: (data["rating"] as? Double) ?? 5.0,
            ridesCompleted: (data["ridesCompleted"] as? Int) ?? 0,
            available: (data["available"] as? Bool) ?? false,
            isOnline: (data["isOnline"] as? Bool) ?? false,
            docsUploadedCount: uploaded,
            docsApprovedCount: approved,
            docsPendingCount: pending,
            docsMissingCount: missing,
            docsExpiringCount: expiring,
            missingDocLabels: missingLabels
        )
    }
}
