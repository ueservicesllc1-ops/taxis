import SwiftUI
import MapKit

struct UberMapMainView: View {
    @EnvironmentObject var vm: DriverAppViewModel

    @State private var showDrawer = false
    @State private var showEarningsPopover = false
    @State private var showSafetyModal = false
    @State private var isSheetExpanded = false
    @State private var recenterTrigger = UUID()

    var body: some View {
        ZStack {
            // 1. Mapa Nativo MapKit a pantalla completa con GPS real, rutas MKDirections y Navegación 3D
            NativeDriverMapView(
                driverCoordinate: vm.locationManager.currentCoordinate,
                heading: vm.locationManager.heading,
                activeOffer: vm.activeOffer,
                currentRide: vm.currentRide,
                resolvedPickup: vm.resolvedPickupCoord,
                resolvedDropoff: vm.resolvedDropoffCoord,
                isNavigatingInApp: vm.isNavigatingInApp,
                recenterTrigger: recenterTrigger,
                onNavigationUpdate: { instr, stepDist, eta, totalDist in
                    vm.updateInAppNavigation(
                        instruction: instr,
                        stepDistanceMeters: stepDist,
                        totalEtaSeconds: eta,
                        totalDistanceMeters: totalDist
                    )
                }
            )
            .ignoresSafeArea()

            // 2. Controles superiores (cuando NO hay viaje activo)
            if vm.currentRide == nil {
                VStack {
                    HStack {
                        circleButton(icon: "line.3.horizontal") {
                            withAnimation(.spring(response: 0.3)) {
                                showDrawer = true
                            }
                            Task { await vm.loadEarningsAndTrips() }
                        }

                        Spacer()

                        // Píldora negra de ganancias estilo Uber ($0.00)
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                showEarningsPopover.toggle()
                            }
                        } label: {
                            HStack(spacing: 2) {
                                Text("$")
                                    .foregroundColor(Color(hex: "22C55E"))
                                Text(String(format: "%.2f", vm.earnings.todayEarnings))
                                    .foregroundColor(.white)
                            }
                            .font(.system(size: 20, weight: .black))
                            .padding(.horizontal, 22)
                            .padding(.vertical, 10)
                            .background(Color(hex: "0B0D12"))
                            .overlay(Capsule().stroke(Color.white.opacity(0.9), lineWidth: 2))
                            .clipShape(Capsule())
                            .shadow(color: .black.opacity(0.28), radius: 10, y: 4)
                        }

                        Spacer()

                        circleButton(icon: "location.fill") {
                            vm.locationManager.requestSingleFix()
                            recenterTrigger = UUID()
                            if vm.locationManager.hasRealFix {
                                vm.showToast("GPS real (±\(vm.locationManager.accuracyMeters)m)")
                            } else {
                                vm.showToast("Buscando señal GPS real...")
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)

                    if showEarningsPopover {
                        earningsPopoverView
                            .transition(.opacity.combined(with: .move(edge: .top)))
                    }

                    Spacer()
                }
            }

            // 3. Controles flotantes + Bottom Sheet (estado libre: Desconectado / Conectado)
            if vm.currentRide == nil && vm.activeOffer == nil {
                VStack(spacing: 14) {
                    Spacer()

                    HStack(alignment: .bottom) {
                        circleButton(icon: "shield.fill", tint: Color(hex: "276EF1")) {
                            showSafetyModal = true
                        }

                        Spacer()

                        // Botón circular azul "IR" (solo visible cuando está desconectado)
                        if !vm.isOnline {
                            Button {
                                Task { await vm.toggleOnlineStatus() }
                            } label: {
                                ZStack {
                                    Circle()
                                        .fill(Color(hex: "276EF1"))
                                        .frame(width: 82, height: 82)
                                        .shadow(color: Color(hex: "276EF1").opacity(0.5), radius: 16, y: 6)
                                        .overlay(Circle().stroke(Color.white.opacity(0.9), lineWidth: 4))

                                    Circle()
                                        .stroke(Color.white.opacity(0.55), lineWidth: 2)
                                        .frame(width: 70, height: 70)

                                    Text("IR")
                                        .font(.system(size: 24, weight: .black))
                                        .foregroundColor(.white)
                                }
                            }
                        }

                        Spacer()

                        circleButton(icon: vm.soundEnabled ? "speaker.wave.2.fill" : "speaker.slash.fill") {
                            vm.soundEnabled.toggle()
                            vm.showToast(vm.soundEnabled ? "Sonido activado" : "Sonido silenciado")
                        }
                    }
                    .padding(.horizontal, 16)

                    uberIdleBottomSheet
                }
                .ignoresSafeArea(edges: .bottom)
            }

            // 4. Tarjeta de Oferta Entrante estilo Uber (15 segundos)
            if let offer = vm.activeOffer {
                VStack {
                    Spacer()
                    RideOfferCardView(ride: offer)
                        .padding(.horizontal, 12)
                        .padding(.bottom, 12)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            // 5. Viaje Activo (Banner de Navegación + Sheet de etapas)
            if let ride = vm.currentRide {
                ActiveTripOverlayView(ride: ride)
            }

            // 6. Menú lateral desplegable (Drawer)
            if showDrawer {
                DriverDrawerView(isPresented: $showDrawer)
                    .transition(.opacity)
                    .zIndex(50)
            }
        }
        .sheet(isPresented: $showSafetyModal) {
            SafetyToolkitSheet()
        }
    }

    // MARK: - Uber Bottom Sheet (Desconectado vs Tienes conexión)
    private var uberIdleBottomSheet: some View {
        VStack(spacing: 0) {
            Capsule()
                .fill(Color(hex: "D1D5DB"))
                .frame(width: 42, height: 4)
                .padding(.top, 10)
                .padding(.bottom, 8)
                .onTapGesture {
                    withAnimation(.spring(response: 0.3)) { isSheetExpanded.toggle() }
                }

            if vm.isOnline {
                ProgressView()
                    .progressViewStyle(.linear)
                    .tint(Color(hex: "276EF1"))
                    .padding(.bottom, 6)
            }

            HStack {
                Button {
                    withAnimation(.spring(response: 0.3)) { isSheetExpanded.toggle() }
                } label: {
                    Image(systemName: "slider.horizontal.3")
                        .foregroundColor(Color(hex: "111827"))
                        .frame(width: 40, height: 40)
                        .background(Color(hex: "F3F4F6"))
                        .clipShape(Circle())
                }

                Spacer()

                VStack(spacing: 2) {
                    Text(vm.isOnline ? "Tienes conexión" : "Estás desconectado")
                        .font(.headline.weight(.heavy))
                        .foregroundColor(vm.isOnline ? Color(hex: "15803D") : Color(hex: "111827"))

                    Text(vm.isOnline ? "Buscando viajes cercanos..." : "Toca IR para comenzar a recibir viajes")
                        .font(.caption)
                        .foregroundColor(Color(hex: "6B7280"))
                }

                Spacer()

                Button {
                    withAnimation(.spring(response: 0.3)) { isSheetExpanded.toggle() }
                } label: {
                    Image(systemName: isSheetExpanded ? "chevron.down" : "chevron.up")
                        .foregroundColor(Color(hex: "111827"))
                        .frame(width: 40, height: 40)
                        .background(Color(hex: "F3F4F6"))
                        .clipShape(Circle())
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 14)

            if isSheetExpanded {
                Divider()
                VStack(spacing: 12) {
                    if vm.isOnline {
                        Button {
                            Task {
                                await vm.toggleOnlineStatus()
                                isSheetExpanded = false
                            }
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "power")
                                Text("Desconectarse")
                            }
                            .font(.headline.weight(.bold))
                            .foregroundColor(Color(hex: "DC2626"))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(Color(hex: "FEE2E2"))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                        }
                    }

                    if let profile = vm.driverProfile {
                        HStack(spacing: 12) {
                            Text(profile.initials)
                                .font(.subheadline.weight(.black))
                                .foregroundColor(Color(hex: "FFD700"))
                                .frame(width: 42, height: 42)
                                .background(Color(hex: "111827"))
                                .clipShape(Circle())

                            VStack(alignment: .leading, spacing: 2) {
                                Text(profile.name)
                                    .font(.subheadline.weight(.bold))
                                    .foregroundColor(Color(hex: "111827"))
                                Text("\(profile.vehicle.displayTitle) • \(profile.vehicle.plate)")
                                    .font(.caption)
                                    .foregroundColor(Color(hex: "6B7280"))
                            }

                            Spacer()

                            Label("Activo", systemImage: "checkmark.seal.fill")
                                .font(.caption2.weight(.bold))
                                .foregroundColor(Color(hex: "059669"))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(Color(hex: "ECFDF5"))
                                .clipShape(Capsule())
                        }
                        .padding(12)
                        .background(Color(hex: "F9FAFB"))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 16)
            }
        }
        .padding(.bottom, 18)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.16), radius: 18, y: -6)
    }

    private var earningsPopoverView: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Resumen de Hoy")
                    .font(.caption.weight(.bold))
                    .foregroundColor(Color(hex: "6B7280"))
                Spacer()
                Button { showEarningsPopover = false } label: {
                    Image(systemName: "xmark")
                        .foregroundColor(Color(hex: "6B7280"))
                }
            }

            HStack {
                popoverStat("\(vm.earnings.todayTrips)", "Viajes")
                popoverStat(String(format: "$%.2f", vm.earnings.todayEarnings), "Ganancias")
                popoverStat(String(format: "%.1f ★", vm.driverProfile?.rating ?? 5.0), "Calificación")
            }

            Divider()

            HStack(spacing: 8) {
                Circle()
                    .fill(vm.isSocketConnected ? Color(hex: "22C55E") : Color(hex: "EF4444"))
                    .frame(width: 9, height: 9)
                Text(vm.isSocketConnected ? "Conectado a TaxiPro Central" : "Reconectando...")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(Color(hex: "374151"))
                Spacer()
            }
        }
        .padding(16)
        .background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .shadow(color: .black.opacity(0.22), radius: 16, y: 6)
        .padding(.horizontal, 24)
        .padding(.top, 6)
    }

    private func popoverStat(_ val: String, _ label: String) -> some View {
        VStack(spacing: 2) {
            Text(val).font(.headline.weight(.black)).foregroundColor(Color(hex: "111827"))
            Text(label).font(.caption2).foregroundColor(Color(hex: "6B7280"))
        }
        .frame(maxWidth: .infinity)
    }

    private func circleButton(icon: String, tint: Color = Color(hex: "111827"), action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .bold))
                .foregroundColor(tint)
                .frame(width: 48, height: 48)
                .background(Color.white)
                .clipShape(Circle())
                .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
        }
    }
}

// MARK: - Native MKMapView with Live GPS, 3D Turn-by-Turn & Route Polylines
struct NativeDriverMapView: UIViewRepresentable {
    var driverCoordinate: CLLocationCoordinate2D?
    var heading: Double
    var activeOffer: Ride?
    var currentRide: Ride?
    var resolvedPickup: CLLocationCoordinate2D?
    var resolvedDropoff: CLLocationCoordinate2D?
    var isNavigatingInApp: Bool
    var recenterTrigger: UUID
    var onNavigationUpdate: ((String, Double, TimeInterval, Double) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> MKMapView {
        let mapView = MKMapView()
        mapView.delegate = context.coordinator
        mapView.showsUserLocation = true
        mapView.showsCompass = false
        mapView.showsTraffic = true
        mapView.pointOfInterestFilter = .includingAll
        return mapView
    }

    func updateUIView(_ mapView: MKMapView, context: Context) {
        if let coord = driverCoordinate {
            if isNavigatingInApp && currentRide != nil {
                // Cámara 3D estilo Uber Navigation siguiendo rumbo del vehículo
                let camera = MKMapCamera(
                    lookingAtCenter: coord,
                    fromDistance: 420,
                    pitch: 55,
                    heading: heading
                )
                mapView.setCamera(camera, animated: true)
            } else if !context.coordinator.didInitialCenter || context.coordinator.lastRecenter != recenterTrigger {
                context.coordinator.didInitialCenter = true
                context.coordinator.lastRecenter = recenterTrigger
                let region = MKCoordinateRegion(center: coord, latitudinalMeters: 1200, longitudinalMeters: 1200)
                mapView.setRegion(region, animated: true)
            }
        }

        // Trazar ruta si hay oferta o viaje activo (y recalcular si cambian coordenadas resueltas)
        let pKey = resolvedPickup.map { String(format: "%.4f,%.4f", $0.latitude, $0.longitude) } ?? ""
        let dKey = resolvedDropoff.map { String(format: "%.4f,%.4f", $0.latitude, $0.longitude) } ?? ""
        let routeKey = "\(activeOffer?.id ?? "")|\(currentRide?.id ?? "")|\(currentRide?.status ?? "")|\(pKey)|\(dKey)|\(isNavigatingInApp)"

        if context.coordinator.lastRouteKey != routeKey {
            context.coordinator.lastRouteKey = routeKey
            mapView.removeOverlays(mapView.overlays)
            mapView.removeAnnotations(mapView.annotations.filter { !($0 is MKUserLocation) })

            if let offer = activeOffer {
                drawRoute(
                    on: mapView,
                    from: driverCoordinate ?? offer.pickup.coordinate,
                    to: offer.destination.coordinate,
                    pickupPin: offer.pickup.coordinate,
                    dropoffPin: offer.destination.coordinate,
                    fitRoute: true
                )
            } else if let ride = currentRide {
                let pCoord = resolvedPickup ?? ride.pickup.coordinate
                let dCoord = resolvedDropoff ?? ride.destination.coordinate
                let target = ride.isInProgress ? dCoord : pCoord
                drawRoute(
                    on: mapView,
                    from: driverCoordinate ?? pCoord,
                    to: target,
                    pickupPin: pCoord,
                    dropoffPin: dCoord,
                    fitRoute: !isNavigatingInApp
                )
            }
        }
    }

    private func drawRoute(on mapView: MKMapView, from: CLLocationCoordinate2D?, to: CLLocationCoordinate2D?, pickupPin: CLLocationCoordinate2D?, dropoffPin: CLLocationCoordinate2D?, fitRoute: Bool) {
        if let p = pickupPin {
            let ann = MKPointAnnotation()
            ann.coordinate = p
            ann.title = "Recogida"
            mapView.addAnnotation(ann)
        }
        if let d = dropoffPin {
            let ann = MKPointAnnotation()
            ann.coordinate = d
            ann.title = "Destino"
            mapView.addAnnotation(ann)
        }
        guard let origin = from, let dest = to else { return }
        let req = MKDirections.Request()
        req.source = MKMapItem(placemark: MKPlacemark(coordinate: origin))
        req.destination = MKMapItem(placemark: MKPlacemark(coordinate: dest))
        req.transportType = .automobile

        MKDirections(request: req).calculate { response, _ in
            guard let route = response?.routes.first else { return }
            DispatchQueue.main.async {
                mapView.addOverlay(route.polyline)
                if fitRoute {
                    mapView.setVisibleMapRect(
                        route.polyline.boundingMapRect,
                        edgePadding: UIEdgeInsets(top: 130, left: 40, bottom: 340, right: 40),
                        animated: true
                    )
                }

                // Extraer próxima maniobra Turn-by-Turn para el banner estilo Uber
                let nextStep = route.steps.first(where: { !$0.instructions.isEmpty }) ?? route.steps.first
                let instruction = nextStep?.instructions ?? "Sigue la ruta marcada"
                let stepDist = nextStep?.distance ?? route.distance
                onNavigationUpdate?(instruction, stepDist, route.expectedTravelTime, route.distance)
            }
        }
    }

    class Coordinator: NSObject, MKMapViewDelegate {
        var didInitialCenter = false
        var lastRecenter = UUID()
        var lastRouteKey = ""

        func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
            if let polyline = overlay as? MKPolyline {
                let renderer = MKPolylineRenderer(polyline: polyline)
                renderer.strokeColor = UIColor(red: 0.15, green: 0.43, blue: 0.95, alpha: 0.95)
                renderer.lineWidth = 6
                return renderer
            }
            return MKOverlayRenderer(overlay: overlay)
        }
    }
}
