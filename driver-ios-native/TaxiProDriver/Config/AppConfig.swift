import Foundation

enum AppConfig {
    #if targetEnvironment(simulator)
    static let serverBaseURL = "http://localhost:3000"
    #else
    static let serverBaseURL = "https://taxis-production-17b1.up.railway.app"
    #endif

    static let offerTimeoutSeconds: Int = 15

    static let vehicleCatalog: [String: [String]] = [
        "Toyota": ["Camry", "Corolla", "Prius", "RAV4", "Highlander", "Sienna", "Tacoma"],
        "Honda": ["Civic", "Accord", "CR-V", "Pilot", "Odyssey", "HR-V"],
        "Ford": ["F-150", "Escape", "Explorer", "Fusion", "Mustang", "Edge"],
        "Chevrolet": ["Malibu", "Impala", "Equinox", "Traverse", "Tahoe", "Suburban"],
        "Nissan": ["Altima", "Sentra", "Rogue", "Versa", "Pathfinder"],
        "Hyundai": ["Elantra", "Sonata", "Tucson", "Santa Fe"],
        "Kia": ["Optima", "Sorento", "Soul", "Sportage", "Forte"],
        "Tesla": ["Model 3", "Model Y", "Model S", "Model X"],
        "Jeep": ["Grand Cherokee", "Wrangler", "Cherokee", "Compass"],
        "Subaru": ["Outback", "Forester", "Crosstrek", "Impreza"],
        "Volkswagen": ["Jetta", "Passat", "Tiguan", "Atlas"],
        "BMW": ["3 Series", "5 Series", "X3", "X5"],
        "Mercedes-Benz": ["C-Class", "E-Class", "GLC", "GLE"],
        "Ram": ["1500", "2500"],
        "GMC": ["Sierra", "Terrain", "Acadia", "Yukon"]
    ]

    static let vehicleColors = [
        "Blanco", "Negro", "Rojo", "Azul", "Verde", "Café",
        "Amarillo", "Celeste", "Gris", "Plata", "Rosa", "Dorado"
    ]

    static let vehicleYears: [String] = (2015...2026).reversed().map { String($0) }
    static let vehicleTypes = ["Sedan", "SUV", "Van", "Camioneta", "Hatchback"]
    static let vehicleFuelTypes = ["Gasolina", "Híbrido", "Eléctrico", "Diésel"]
}
