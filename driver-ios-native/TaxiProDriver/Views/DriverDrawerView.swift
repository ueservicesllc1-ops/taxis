import SwiftUI

struct DriverDrawerView: View {
    @EnvironmentObject var vm: DriverAppViewModel
    @Binding var isPresented: Bool
    @State private var selectedTab = 0

    var body: some View {
        ZStack(alignment: .leading) {
            Color.black.opacity(0.5)
                .ignoresSafeArea()
                .onTapGesture {
                    withAnimation { isPresented = false }
                }

            VStack(spacing: 0) {
                // Header oscuro del conductor
                HStack(spacing: 12) {
                    Text(vm.driverProfile?.initials ?? "TX")
                        .font(.title3.weight(.black))
                        .foregroundColor(.black)
                        .frame(width: 52, height: 52)
                        .background(Color(hex: "FFD700"))
                        .clipShape(Circle())

                    VStack(alignment: .leading, spacing: 3) {
                        Text(vm.driverProfile?.name ?? "Socio Conductor")
                            .font(.headline.weight(.bold))
                            .foregroundColor(.white)
                        Text("\(vm.driverProfile?.vehicle.displayTitle ?? "Vehículo") • \(vm.driverProfile?.vehicle.plate ?? "")")
                            .font(.caption)
                            .foregroundColor(Color(hex: "9CA3AF"))
                        Label(String(format: "%.1f", vm.driverProfile?.rating ?? 5.0), systemImage: "star.fill")
                            .font(.caption2.weight(.bold))
                            .foregroundColor(Color(hex: "FFD700"))
                    }
                    Spacer()
                }
                .padding(.top, 56)
                .padding(.horizontal, 16)
                .padding(.bottom, 18)
                .background(Color(hex: "0B0D12"))

                // Tabs: Ganancias / Viajes / Cuenta
                Picker("", selection: $selectedTab) {
                    Text("Ganancias").tag(0)
                    Text("Viajes").tag(1)
                    Text("Cuenta").tag(2)
                }
                .pickerStyle(.segmented)
                .padding(12)

                ScrollView {
                    if selectedTab == 0 {
                        VStack(spacing: 12) {
                            VStack(spacing: 4) {
                                Text("Ganancias de Hoy")
                                    .font(.caption)
                                    .foregroundColor(Color(hex: "9CA3AF"))
                                Text(String(format: "$%.2f", vm.earnings.todayEarnings))
                                    .font(.system(size: 34, weight: .black))
                                    .foregroundColor(Color(hex: "22C55E"))
                                Text("\(vm.earnings.todayTrips) viajes completados hoy")
                                    .font(.caption)
                                    .foregroundColor(Color(hex: "D1D5DB"))
                            }
                            .frame(maxWidth: .infinity)
                            .padding(18)
                            .background(Color(hex: "0B0D12"))
                            .clipShape(RoundedRectangle(cornerRadius: 16))

                            HStack(spacing: 10) {
                                miniStat(String(format: "$%.2f", vm.earnings.totalEarnings), "Total acumulado")
                                miniStat("\(vm.earnings.totalTrips)", "Viajes totales")
                            }
                        }
                        .padding(.horizontal, 16)
                    } else if selectedTab == 1 {
                        if vm.tripHistory.isEmpty {
                            Text("Aún no tienes viajes registrados.")
                                .font(.subheadline)
                                .foregroundColor(.secondary)
                                .padding(.top, 32)
                        } else {
                            VStack(spacing: 10) {
                                ForEach(vm.tripHistory) { item in
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack {
                                            Text(item.customerName).font(.subheadline.weight(.bold))
                                            Spacer()
                                            Text(String(format: "$%.2f", item.fare))
                                                .font(.subheadline.weight(.black))
                                                .foregroundColor(Color(hex: "16A34A"))
                                        }
                                        Text("📍 \(item.pickupAddress)").font(.caption).foregroundColor(.secondary).lineLimit(1)
                                        Text("🏁 \(item.destinationAddress)").font(.caption).foregroundColor(.secondary).lineLimit(1)
                                    }
                                    .padding(12)
                                    .background(Color(hex: "F9FAFB"))
                                    .clipShape(RoundedRectangle(cornerRadius: 12))
                                }
                            }
                            .padding(.horizontal, 16)
                        }
                    } else {
                        VStack(spacing: 0) {
                            infoRow("Email", vm.driverProfile?.email ?? "-")
                            Divider()
                            infoRow("Teléfono", vm.driverProfile?.phone ?? "-")
                            Divider()
                            infoRow("Placa", vm.driverProfile?.vehicle.plate ?? "-")
                            Divider()
                            infoRow("Estado", "Aprobado", valueColor: Color(hex: "10B981"))
                        }
                        .padding(.horizontal, 14)
                        .background(Color(hex: "F9FAFB"))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                        .padding(.horizontal, 16)
                    }
                }

                Spacer()

                Button {
                    isPresented = false
                    vm.signOut()
                } label: {
                    Label("Cerrar Sesión", systemImage: "rectangle.portrait.and.arrow.right")
                        .font(.headline.weight(.bold))
                        .foregroundColor(Color(hex: "DC2626"))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background(Color(hex: "FEF2F2"))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .padding(16)
            }
            .frame(width: min(320, UIScreen.main.bounds.width * 0.85))
            .background(Color.white)
            .ignoresSafeArea()
        }
    }

    private func miniStat(_ val: String, _ label: String) -> some View {
        VStack(spacing: 4) {
            Text(val).font(.headline.weight(.heavy)).foregroundColor(Color(hex: "111827"))
            Text(label).font(.caption2).foregroundColor(Color(hex: "6B7280"))
        }
        .frame(maxWidth: .infinity)
        .padding(12)
        .background(Color(hex: "F3F4F6"))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func infoRow(_ title: String, _ value: String, valueColor: Color = Color(hex: "111827")) -> some View {
        HStack {
            Text(title).font(.caption).foregroundColor(Color(hex: "6B7280"))
            Spacer()
            Text(value).font(.caption.weight(.bold)).foregroundColor(valueColor)
        }
        .padding(.vertical, 12)
    }
}

struct SafetyToolkitSheet: View {
    @EnvironmentObject var vm: DriverAppViewModel
    @Environment(\.dismiss) var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 14) {
                if let url911 = URL(string: "tel://911") {
                    Link(destination: url911) {
                        HStack(spacing: 12) {
                            Image(systemName: "phone.fill")
                                .font(.title3)
                                .foregroundColor(Color(hex: "DC2626"))
                            VStack(alignment: .leading) {
                                Text("Llamar al 911").font(.headline).foregroundColor(Color(hex: "DC2626"))
                                Text("Asistencia de emergencia inmediata").font(.caption).foregroundColor(.secondary)
                            }
                            Spacer()
                        }
                        .padding(16)
                        .background(Color(hex: "FEF2F2"))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                }

                Button {
                    if let coord = vm.locationManager.currentCoordinate {
                        UIPasteboard.general.string = "https://maps.google.com/?q=\(coord.latitude),\(coord.longitude)"
                        vm.showToast("Ubicación GPS copiada al portapapeles")
                    } else {
                        vm.showToast("Esperando señal GPS real")
                    }
                    dismiss()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "location.viewfinder")
                            .font(.title3)
                            .foregroundColor(Color(hex: "276EF1"))
                        VStack(alignment: .leading) {
                            Text("Compartir mi ubicación").font(.headline).foregroundColor(Color(hex: "111827"))
                            Text("Copiar coordenadas GPS actuales").font(.caption).foregroundColor(.secondary)
                        }
                        Spacer()
                    }
                    .padding(16)
                    .background(Color(hex: "F3F4F6"))
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                }

                Spacer()
            }
            .padding(20)
            .navigationTitle("Centro de Seguridad")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
    }
}
