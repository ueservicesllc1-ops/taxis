import SwiftUI

struct RideOfferCardView: View {
    @EnvironmentObject var vm: DriverAppViewModel
    let ride: Ride

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Barra de cuenta regresiva (15s)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(Color(hex: "E5E7EB"))
                    Rectangle()
                        .fill(Color(hex: "276EF1"))
                        .frame(width: geo.size.width * max(0, min(1, vm.offerProgress)))
                        .animation(.linear(duration: 0.12), value: vm.offerProgress)
                }
            }
            .frame(height: 4)
            .padding(.horizontal, -16)
            .padding(.top, -16)

            // Badges + Botón Rechazar
            HStack {
                HStack(spacing: 6) {
                    Label("TaxiPro", systemImage: "person.fill")
                        .font(.caption.weight(.bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color(hex: "111827"))
                        .clipShape(RoundedRectangle(cornerRadius: 6))

                    Text("Exclusivo")
                        .font(.caption.weight(.bold))
                        .foregroundColor(Color(hex: "1D4ED8"))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color(hex: "EFF6FF"))
                        .clipShape(RoundedRectangle(cornerRadius: 6))

                    Text("\(vm.offerSecondsRemaining)s")
                        .font(.caption.weight(.black))
                        .foregroundColor(Color(hex: "276EF1"))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color(hex: "E0E7FF"))
                        .clipShape(Capsule())
                }

                Spacer()

                Button {
                    vm.rejectActiveOffer()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(Color(hex: "111827"))
                        .frame(width: 38, height: 38)
                        .background(Color(hex: "F3F4F6"))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }
            }

            // Tarifa gigante estilo Uber
            HStack(spacing: 8) {
                Text(String(format: "$%.2f", ride.displayFare))
                    .font(.system(size: 36, weight: .black))
                    .foregroundColor(Color(hex: "0B0D12"))

                Image(systemName: "bolt.circle.fill")
                    .font(.title2)
                    .foregroundColor(Color(hex: "111827"))
            }

            // Pills de pasajero
            HStack(spacing: 6) {
                Label(String(format: "%.2f", ride.customerRating), systemImage: "star.fill")
                    .font(.caption.weight(.bold))
                    .foregroundColor(Color(hex: "1F2937"))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color(hex: "F3F4F6"))
                    .clipShape(Capsule())

                Label("Verificado", systemImage: "checkmark.seal.fill")
                    .font(.caption.weight(.bold))
                    .foregroundColor(Color(hex: "2563EB"))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color(hex: "EFF6FF"))
                    .clipShape(Capsule())

                Text(ride.customerName)
                    .font(.caption.weight(.bold))
                    .foregroundColor(Color(hex: "1F2937"))
                    .lineLimit(1)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color(hex: "F3F4F6"))
                    .clipShape(Capsule())
            }

            Divider()

            // Línea de tiempo Recogida -> Destino
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    Circle()
                        .fill(Color(hex: "111827"))
                        .frame(width: 10, height: 10)
                        .padding(.top, 5)

                    VStack(alignment: .leading, spacing: 2) {
                        Text("Recogida cercana")
                            .font(.subheadline.weight(.heavy))
                            .foregroundColor(Color(hex: "111827"))
                        Text(ride.pickup.address)
                            .font(.caption)
                            .foregroundColor(Color(hex: "4B5563"))
                            .lineLimit(2)
                    }
                }

                Rectangle()
                    .fill(Color(hex: "111827"))
                    .frame(width: 2, height: 18)
                    .padding(.leading, 4)

                HStack(alignment: .top, spacing: 12) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(Color(hex: "111827"))
                        .frame(width: 10, height: 10)
                        .padding(.top, 5)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(ride.distanceKm > 0 ? String(format: "Viaje de %d min (%.1f km)", max(5, ride.durationMin), ride.distanceKm) : "Destino del viaje")
                            .font(.subheadline.weight(.heavy))
                            .foregroundColor(Color(hex: "111827"))
                        Text(ride.destination.address)
                            .font(.caption)
                            .foregroundColor(Color(hex: "4B5563"))
                            .lineLimit(2)
                    }
                }
            }

            // Botones Rechazar y Aceptar (claros y accesibles)
            HStack(spacing: 10) {
                Button {
                    vm.rejectActiveOffer()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "xmark.circle.fill")
                        Text("Rechazar")
                    }
                    .font(.headline.weight(.bold))
                    .foregroundColor(Color(hex: "DC2626"))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(Color(hex: "FEE2E2"))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }

                Button {
                    vm.acceptActiveOffer()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                        Text("Aceptar")
                    }
                    .font(.headline.weight(.heavy))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(Color(hex: "276EF1"))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .shadow(color: Color(hex: "276EF1").opacity(0.35), radius: 10, y: 4)
                }
            }
        }
        .padding(16)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.34), radius: 22, y: 8)
    }
}
