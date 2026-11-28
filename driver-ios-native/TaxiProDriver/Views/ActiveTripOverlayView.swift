import SwiftUI
import MapKit

struct ActiveTripOverlayView: View {
    @EnvironmentObject var vm: DriverAppViewModel
    let ride: Ride

    @State private var showCompleteSheet = false
    @State private var fareText = ""
    @State private var showCancelAlert = false
    @State private var cancelReason = "Pasajero no se presentó"

    @State private var showGeofencePickupAlert = false
    @State private var geofencePickupDistanceText = ""
    @State private var showEarlyCompleteConfirm = false
    @State private var geofenceDropoffDistanceText = ""

    private let pickupGeofenceMeters: Double = 200
    private let dropoffGeofenceMeters: Double = 250

    var body: some View {
        let targetAddr = ride.isInProgress ? ride.destination.address : ride.pickup.address
        let stepLabel = ride.isInProgress ? "EN VIAJE HACIA DESTINO" : (ride.isArrivedAtPickup ? "ESPERANDO AL PASAJERO" : "DIRÍGETE A RECOGER")
        let pickupDist = vm.distanceToPickupMeters()
        let dropoffDist = vm.distanceToDropoffMeters()

        VStack {
            // Top Uber-Style In-App Turn-by-Turn Navigation Banner
            VStack(spacing: 8) {
                HStack(spacing: 12) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 12)
                            .fill(vm.isNavigatingInApp ? Color(hex: "16A34A") : Color(hex: "276EF1"))
                            .frame(width: 44, height: 44)
                        Image(systemName: vm.isNavigatingInApp ? "arrow.turn.up.right" : "location.north.fill")
                            .font(.title3.weight(.bold))
                            .foregroundColor(.white)
                    }

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(stepLabel)
                                .font(.system(size: 10, weight: .black))
                                .foregroundColor(vm.isNavigatingInApp ? Color(hex: "4ADE80") : Color(hex: "60A5FA"))
                            if !vm.navEtaText.isEmpty {
                                Text("• \(vm.navEtaText)")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundColor(.white.opacity(0.85))
                            }
                        }

                        if vm.isNavigatingInApp && !vm.navNextInstruction.isEmpty {
                            Text(vm.navNextInstruction)
                                .font(.subheadline.weight(.heavy))
                                .foregroundColor(.white)
                                .lineLimit(2)
                        } else {
                            Text(targetAddr)
                                .font(.subheadline.weight(.bold))
                                .foregroundColor(.white)
                                .lineLimit(1)
                        }
                    }

                    Spacer()

                    // Botón de Navegación Integrada (3D dentro de la app)
                    Button {
                        withAnimation(.easeInOut(duration: 0.25)) {
                            vm.isNavigatingInApp.toggle()
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: vm.isNavigatingInApp ? "map" : "location.north.line.fill")
                            Text(vm.isNavigatingInApp ? "Vista" : "Navegar")
                        }
                        .font(.caption.weight(.bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(vm.isNavigatingInApp ? Color.white.opacity(0.18) : Color(hex: "276EF1"))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                }

                // Barra inferior del banner con dirección y botón discreto de mapa externo opcional
                HStack {
                    Text(vm.isNavigatingInApp && !vm.navStepDistanceText.isEmpty ? "En \(vm.navStepDistanceText) • \(targetAddr)" : targetAddr)
                        .font(.caption2)
                        .foregroundColor(.white.opacity(0.75))
                        .lineLimit(1)
                    Spacer()
                    Button {
                        openExternalNavigation(address: targetAddr)
                    } label: {
                        Label("Mapa externo", systemImage: "arrow.up.right.square")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(Color(hex: "93C5FD"))
                    }
                }
            }
            .padding(12)
            .background(Color(hex: "0B1220"))
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .shadow(color: .black.opacity(0.38), radius: 14, y: 6)
            .padding(.horizontal, 12)
            .padding(.top, 8)

            Spacer()

            // Bottom Active Trip Sheet
            VStack(spacing: 12) {
                Capsule()
                    .fill(Color(hex: "D1D5DB"))
                    .frame(width: 42, height: 4)
                    .padding(.top, 10)

                HStack {
                    HStack(spacing: 10) {
                        Text(String(ride.customerName.prefix(2)).uppercased())
                            .font(.subheadline.weight(.black))
                            .foregroundColor(.white)
                            .frame(width: 42, height: 42)
                            .background(Color(hex: "276EF1"))
                            .clipShape(Circle())

                        VStack(alignment: .leading, spacing: 2) {
                            Text(ride.customerName)
                                .font(.headline.weight(.bold))
                                .foregroundColor(Color(hex: "111827"))
                            Text(String(format: "Tarifa est. $%.2f • %@", ride.displayFare, ride.customerPhone.isEmpty ? "Pasajero" : ride.customerPhone))
                                .font(.caption)
                                .foregroundColor(Color(hex: "6B7280"))
                        }
                    }

                    Spacer()

                    HStack(spacing: 8) {
                        if !ride.customerPhone.isEmpty,
                           let telUrl = URL(string: "tel://\(ride.customerPhone.filter { $0.isNumber || $0 == "+" })") {
                            Link(destination: telUrl) {
                                Image(systemName: "phone.fill")
                                    .foregroundColor(Color(hex: "15803D"))
                                    .frame(width: 40, height: 40)
                                    .background(Color(hex: "DCFCE7"))
                                    .clipShape(Circle())
                            }
                        }

                        Button {
                            showCancelAlert = true
                        } label: {
                            Image(systemName: "xmark")
                                .font(.headline)
                                .foregroundColor(Color(hex: "DC2626"))
                                .frame(width: 40, height: 40)
                                .background(Color(hex: "FEE2E2"))
                                .clipShape(Circle())
                        }
                    }
                }

                // 3-Stage Pills
                HStack(spacing: 6) {
                    stagePill("1. En camino", state: (!ride.isArrivedAtPickup && !ride.isInProgress) ? .active : .done)
                    stagePill("2. En recogida", state: ride.isArrivedAtPickup ? .active : (ride.isInProgress ? .done : .idle))
                    stagePill("3. En viaje", state: ride.isInProgress ? .active : .idle)
                }

                // Live Waiting Timer
                if ride.isArrivedAtPickup && !ride.isInProgress {
                    HStack {
                        Text("⏱️ Tiempo de espera en recogida")
                            .font(.caption.weight(.bold))
                        Spacer()
                        Text(formatTimer(vm.waitingSeconds))
                            .font(.subheadline.weight(.black))
                    }
                    .foregroundColor(Color(hex: "92400E"))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color(hex: "FEF3C7"))
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }

                // Primary Stage CTA with GPS Geofence Check
                if !ride.isArrivedAtPickup && !ride.isInProgress {
                    let tooFar = (pickupDist ?? 0) > pickupGeofenceMeters
                    Button {
                        if let d = pickupDist, d > pickupGeofenceMeters {
                            geofencePickupDistanceText = vm.formatDistance(d)
                            showGeofencePickupAlert = true
                        } else {
                            vm.markArrivedAtPickup()
                        }
                    } label: {
                        HStack {
                            Image(systemName: tooFar ? "location.slash.fill" : "mappin.and.ellipse")
                            Text(tooFar && pickupDist != nil
                                 ? "A \(vm.formatDistance(pickupDist!)) del punto de recogida"
                                 : "Llegué al punto de recogida")
                        }
                        .font(.headline.weight(.heavy))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(tooFar ? Color(hex: "64748B") : Color(hex: "276EF1"))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                } else if ride.isArrivedAtPickup && !ride.isInProgress {
                    Button {
                        vm.startActiveTrip()
                    } label: {
                        Label("Iniciar Viaje", systemImage: "play.fill")
                            .font(.headline.weight(.heavy))
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 15)
                            .background(Color(hex: "16A34A"))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                } else {
                    Button {
                        fareText = String(format: "%.2f", ride.displayFare)
                        if let d = dropoffDist, d > dropoffGeofenceMeters {
                            geofenceDropoffDistanceText = vm.formatDistance(d)
                            showEarlyCompleteConfirm = true
                        } else {
                            showCompleteSheet = true
                        }
                    } label: {
                        HStack {
                            Image(systemName: "flag.checkered")
                            Text(dropoffDist != nil && dropoffDist! > dropoffGeofenceMeters
                                 ? "Finalizar Viaje (a \(vm.formatDistance(dropoffDist!)) del destino)"
                                 : "Finalizar Viaje")
                        }
                        .font(.headline.weight(.heavy))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(Color(hex: "DC2626"))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 26)
            .background(Color.white)
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .shadow(color: .black.opacity(0.22), radius: 20, y: -6)
        }
        .ignoresSafeArea(edges: .bottom)
        .alert("Aún estás lejos de la recogida", isPresented: $showGeofencePickupAlert) {
            Button("Entendido", role: .cancel) {}
        } message: {
            Text("Tu GPS indica que estás a \(geofencePickupDistanceText) del punto de recogida. Debes acercarte a menos de 200 m para marcar llegada.")
        }
        .alert("¿Finalizar viaje antes del destino?", isPresented: $showEarlyCompleteConfirm) {
            Button("Sí, finalizar aquí", role: .destructive) {
                showCompleteSheet = true
            }
            Button("Seguir en viaje", role: .cancel) {}
        } message: {
            Text("Tu GPS indica que aún estás a \(geofenceDropoffDistanceText) del destino registrado. Confirma solo si el pasajero solicitó bajarse antes.")
        }
        .sheet(isPresented: $showCompleteSheet) {
            NavigationStack {
                VStack(spacing: 20) {
                    Text("Confirma el monto final cobrado por este viaje:")
                        .font(.subheadline)
                        .foregroundColor(.secondary)

                    HStack {
                        Text("$")
                            .font(.system(size: 32, weight: .black))
                            .foregroundColor(Color(hex: "16A34A"))
                        TextField("0.00", text: $fareText)
                            .keyboardType(.decimalPad)
                            .font(.system(size: 32, weight: .black))
                    }
                    .padding(16)
                    .background(Color(hex: "F3F4F6"))
                    .clipShape(RoundedRectangle(cornerRadius: 14))

                    Button {
                        let amount = Double(fareText.replacingOccurrences(of: ",", with: ".")) ?? ride.displayFare
                        vm.completeActiveTrip(finalFare: amount)
                        showCompleteSheet = false
                    } label: {
                        Text("Confirmar Cobro")
                            .font(.headline.weight(.heavy))
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 15)
                            .background(Color(hex: "16A34A"))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    Spacer()
                }
                .padding(20)
                .navigationTitle("Finalizar Viaje")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { showCompleteSheet = false }
                    }
                }
            }
            .presentationDetents([.medium])
        }
        .alert("Cancelar Viaje", isPresented: $showCancelAlert) {
            TextField("Motivo", text: $cancelReason)
            Button("Confirmar Cancelación", role: .destructive) {
                vm.cancelActiveTrip(reason: cancelReason)
            }
            Button("Volver", role: .cancel) {}
        } message: {
            Text("Indica el motivo por el cual cancelas este viaje.")
        }
    }

    private enum StageState { case idle, active, done }

    private func stagePill(_ text: String, state: StageState) -> some View {
        let bg: Color = state == .active ? Color(hex: "DBEAFE") : (state == .done ? Color(hex: "DCFCE7") : Color(hex: "F3F4F6"))
        let fg: Color = state == .active ? Color(hex: "1D4ED8") : (state == .done ? Color(hex: "15803D") : Color(hex: "9CA3AF"))
        return Text(text)
            .font(.system(size: 11, weight: .bold))
            .foregroundColor(fg)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(bg)
            .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private func formatTimer(_ sec: Int) -> String {
        String(format: "%02d:%02d", sec / 60, sec % 60)
    }

    private func openExternalNavigation(address: String) {
        let encoded = address.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        if let gmaps = URL(string: "comgooglemaps://?daddr=\(encoded)&directionsmode=driving"),
           UIApplication.shared.canOpenURL(gmaps) {
            UIApplication.shared.open(gmaps)
        } else if let appleMaps = URL(string: "http://maps.apple.com/?daddr=\(encoded)&dirflg=d") {
            UIApplication.shared.open(appleMaps)
        }
    }
}
