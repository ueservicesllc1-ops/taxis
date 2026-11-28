import Foundation
import UIKit

final class APIService {
    static let shared = APIService()
    private init() {}

    func uploadFile(data: Data, filename: String, mimeType: String, category: String, token: String) async throws -> String {
        guard let url = URL(string: "\(AppConfig.serverBaseURL)/api/storage/upload") else {
            throw URLError(.badURL)
        }

        let boundary = "Boundary-\(UUID().uuidString)"
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")

        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"category\"\r\n\r\n".data(using: .utf8)!)
        body.append("\(category)\r\n".data(using: .utf8)!)

        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"file\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(mimeType)\r\n\r\n".data(using: .utf8)!)
        body.append(data)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        let (responseData, response) = try await URLSession.shared.upload(for: request, from: body)
        guard let httpRes = response as? HTTPURLResponse, (200...299).contains(httpRes.statusCode) else {
            throw NSError(domain: "APIService", code: 1, userInfo: [NSLocalizedDescriptionKey: "Error subiendo archivo a Backblaze B2"])
        }

        if let json = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
           let uploadedUrl = json["url"] as? String {
            return uploadedUrl
        }
        return ""
    }

    func registerDriverOnBackend(payload: [String: Any], token: String) async {
        guard let url = URL(string: "\(AppConfig.serverBaseURL)/api/driver/register"),
              let body = try? JSONSerialization.data(withJSONObject: payload) else { return }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = body

        _ = try? await URLSession.shared.data(for: request)
    }

    func updateSelectiveDocument(docType: String, urlString: String, expiryDate: String?, notes: String, token: String) async throws {
        guard let url = URL(string: "\(AppConfig.serverBaseURL)/api/driver/documents") else {
            throw URLError(.badURL)
        }

        var docEntry: [String: Any] = [:]
        docEntry["type"] = docType
        docEntry["url"] = urlString
        docEntry["secureUrl"] = urlString
        docEntry["uploadedAt"] = ISO8601DateFormatter().string(from: Date())
        if let expiryDate = expiryDate, !expiryDate.isEmpty {
            docEntry["expiryDate"] = expiryDate
        } else {
            docEntry["expiryDate"] = NSNull()
        }

        var documents: [String: Any] = [:]
        documents[docType] = docEntry

        var payload: [String: Any] = [:]
        payload["documents"] = documents
        payload["notes"] = notes.isEmpty ? "Documento \(docType) actualizado por el conductor." : notes

        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)

        let (_, response) = try await URLSession.shared.data(for: request)
        guard let httpRes = response as? HTTPURLResponse, (200...299).contains(httpRes.statusCode) else {
            throw NSError(domain: "APIService", code: 2, userInfo: [NSLocalizedDescriptionKey: "Error actualizando documento en el servidor"])
        }
    }

    func fetchEarnings(driverId: String, token: String) async -> EarningsSummary {
        guard let url = URL(string: "\(AppConfig.serverBaseURL)/api/drivers/\(driverId)/earnings") else {
            return EarningsSummary()
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let httpRes = response as? HTTPURLResponse, (200...299).contains(httpRes.statusCode),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return EarningsSummary()
        }

        let summary = (json["summary"] as? [String: Any]) ?? json
        return EarningsSummary(
            todayEarnings: (summary["todayEarnings"] as? Double) ?? (summary["todayNet"] as? Double) ?? 0,
            todayTrips: (summary["todayTrips"] as? Int) ?? (summary["todayRides"] as? Int) ?? 0,
            totalEarnings: (summary["totalEarnings"] as? Double) ?? (summary["totalNet"] as? Double) ?? 0,
            totalTrips: (summary["totalTrips"] as? Int) ?? (summary["totalRides"] as? Int) ?? 0
        )
    }

    func fetchTrips(driverId: String, token: String) async -> [DriverTripHistoryItem] {
        guard let url = URL(string: "\(AppConfig.serverBaseURL)/api/drivers/\(driverId)/trips") else {
            return []
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let httpRes = response as? HTTPURLResponse, (200...299).contains(httpRes.statusCode),
              let rawObj = try? JSONSerialization.jsonObject(with: data) else {
            return []
        }

        let list: [[String: Any]]
        if let arr = rawObj as? [[String: Any]] {
            list = arr
        } else if let dict = rawObj as? [String: Any], let trips = dict["trips"] as? [[String: Any]] {
            list = trips
        } else {
            return []
        }

        return list.compactMap { item in
            guard let id = item["id"] as? String else { return nil }
            let pickupDict = item["pickup"] as? [String: Any]
            let destDict = item["destination"] as? [String: Any]
            return DriverTripHistoryItem(
                id: id,
                customerName: (item["customerName"] as? String) ?? "Pasajero",
                pickupAddress: (pickupDict?["address"] as? String) ?? (item["pickup"] as? String) ?? "Origen",
                destinationAddress: (destDict?["address"] as? String) ?? (item["destination"] as? String) ?? "Destino",
                fare: (item["fare"] as? Double) ?? (item["estimatedFare"] as? Double) ?? 0,
                createdAt: (item["createdAt"] as? String) ?? ""
            )
        }
    }
}
