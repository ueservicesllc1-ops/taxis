import Foundation
import CoreLocation

enum DriverApprovalStatus: String, Codable {
    case pending
    case underReview = "under_review"
    case missingDocs = "missing_docs"
    case approved
    case rejected
    case suspended
    case blocked

    init(raw: String?) {
        switch (raw ?? "pending").lowercased() {
        case "approved": self = .approved
        case "under_review": self = .underReview
        case "missing_docs": self = .missingDocs
        case "rejected": self = .rejected
        case "suspended": self = .suspended
        case "blocked": self = .blocked
        default: self = .pending
        }
    }
}

struct VehiclePhotos: Codable {
    var front: String = ""
    var back: String = ""
    var side: String = ""
    var interior: String = ""
}

struct VehicleInfo: Codable {
    var brand: String = ""
    var model: String = ""
    var year: String = ""
    var color: String = ""
    var plate: String = ""
    var plateState: String = "NJ"
    var vin: String = ""
    var vehicleType: String = "Sedan"
    var capacity: Int = 4
    var doors: Int = 4
    var fuelType: String = "Gasolina"
    var photos: VehiclePhotos = VehiclePhotos()

    var displayTitle: String {
        let desc = "\(brand) \(model)".trimmingCharacters(in: .whitespaces)
        return desc.isEmpty ? "Vehículo Taxi" : desc
    }
}

struct DocumentItem: Codable {
    var type: String
    var url: String
    var secureUrl: String
    var expiryDate: String?
    var uploadedAt: String?
    var status: String?
}

struct DriverProfile: Codable, Identifiable {
    var id: String
    var driverId: String
    var name: String
    var email: String
    var phone: String
    var dob: String
    var address: String
    var city: String
    var state: String
    var zip: String
    var ssnItinMasked: String
    var vehicle: VehicleInfo
    var approvalStatus: String
    var status: String
    var verificationNotes: String?
    var rating: Double
    var ridesCompleted: Int
    var available: Bool
    var isOnline: Bool
    var docsUploadedCount: Int
    var docsApprovedCount: Int
    var docsPendingCount: Int
    var docsMissingCount: Int
    var docsExpiringCount: Int
    var missingDocLabels: [String]

    var resolvedApprovalStatus: DriverApprovalStatus {
        DriverApprovalStatus(raw: approvalStatus.isEmpty ? status : approvalStatus)
    }

    var initials: String {
        let parts = name.split(separator: " ")
        let chars = parts.prefix(2).compactMap { $0.first }
        return chars.isEmpty ? "TX" : String(chars).uppercased()
    }
}

struct RideLocation: Codable {
    var address: String
    var lat: Double?
    var lng: Double?

    var coordinate: CLLocationCoordinate2D? {
        guard let lat = lat, let lng = lng, lat != 0 || lng != 0 else { return nil }
        return CLLocationCoordinate2D(latitude: lat, longitude: lng)
    }
}

struct Ride: Codable, Identifiable {
    var id: String
    var status: String
    var customerName: String
    var customerPhone: String
    var customerRating: Double
    var pickup: RideLocation
    var destination: RideLocation
    var estimatedFare: Double
    var fare: Double
    var distanceKm: Double
    var durationMin: Int

    var displayFare: Double {
        fare > 0 ? fare : (estimatedFare > 0 ? estimatedFare : 12.0)
    }

    var isArrivedAtPickup: Bool {
        let s = status.lowercased()
        return s == "arrived_at_pickup" || s == "waiting_for_passenger"
    }

    var isInProgress: Bool {
        let s = status.lowercased()
        return s == "in_progress" || s == "picked_up"
    }
}

struct EarningsSummary: Codable {
    var todayEarnings: Double = 0
    var todayTrips: Int = 0
    var totalEarnings: Double = 0
    var totalTrips: Int = 0
}

struct DriverTripHistoryItem: Identifiable {
    var id: String
    var customerName: String
    var pickupAddress: String
    var destinationAddress: String
    var fare: Double
    var createdAt: String
}
