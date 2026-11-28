package com.taxipro.driver.data.model

data class LocationData(
    val lat: Double = 0.0,
    val lng: Double = 0.0,
    val heading: Float = 0f
)

data class VehiclePhotos(
    val front: String = "",
    val back: String = "",
    val side: String = "",
    val interior: String = ""
)

data class VehicleData(
    val brand: String = "",
    val model: String = "",
    val year: String = "",
    val color: String = "Blanco",
    val plate: String = "",
    val plateState: String = "NJ",
    val vin: String = "",
    val capacity: Int = 4,
    val doors: Int = 4,
    val fuelType: String = "Gasolina",
    val vehicleType: String = "Sedan",
    val photos: VehiclePhotos = VehiclePhotos()
)

data class DriverDocuments(
    val licenseUrl: String = "",
    val registrationUrl: String = "",
    val insuranceUrl: String = "",
    val addressProofUrl: String = "",
    val identificationUrl: String = ""
)

data class Driver(
    val id: String = "",
    val name: String = "",
    val email: String = "",
    val phone: String = "",
    val dob: String = "",
    val address: String = "",
    val city: String = "",
    val state: String = "NJ",
    val zip: String = "",
    val ssnItinMasked: String = "",
    val status: String = "pending", // pending, under_review, missing_docs, approved, rejected, suspended, blocked
    val approvalStatus: String = "pending",
    val verificationNotes: String = "",
    val possibleDuplicateVehicle: Boolean = false,
    val available: Boolean = false,
    val isOnline: Boolean = false,
    val location: LocationData = LocationData(),
    val vehicle: VehicleData = VehicleData(),
    val documents: DriverDocuments = DriverDocuments()
) {
    fun isApproved(): Boolean = approvalStatus.equals("approved", ignoreCase = true) || status.equals("approved", ignoreCase = true)
    fun isSuspended(): Boolean = status.equals("suspended", ignoreCase = true) || approvalStatus.equals("suspended", ignoreCase = true)
    fun isBlocked(): Boolean = status.equals("blocked", ignoreCase = true) || approvalStatus.equals("blocked", ignoreCase = true)
    fun isPendingReview(): Boolean = status.equals("pending", ignoreCase = true) || status.equals("under_review", ignoreCase = true)
    fun isMissingDocs(): Boolean = status.equals("missing_docs", ignoreCase = true)
    fun isOperable(): Boolean = isApproved() && !isSuspended() && !isBlocked()
}

