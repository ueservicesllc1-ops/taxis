import SwiftUI

struct RootView: View {
    @EnvironmentObject var vm: DriverAppViewModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            switch vm.route {
            case .loading:
                ZStack {
                    Color(hex: "0A0A0A").ignoresSafeArea()
                    VStack(spacing: 16) {
                        Image(systemName: "car.fill")
                            .font(.system(size: 48))
                            .foregroundColor(Color(hex: "FFD700"))
                        ProgressView()
                            .tint(Color(hex: "FFD700"))
                        Text("TaxiPro Driver")
                            .font(.headline)
                            .foregroundColor(.white)
                    }
                }
            case .login:
                LoginView()
            case .registration:
                RegistrationWizardView()
            case .pendingVerification:
                PendingVerificationView()
            case .mainMap:
                UberMapMainView()
            }

            if let toast = vm.toastMessage {
                VStack {
                    HStack(spacing: 10) {
                        Image(systemName: "bell.fill")
                            .foregroundColor(Color(hex: "FFD700"))
                        Text(toast)
                            .font(.subheadline.weight(.semibold))
                            .foregroundColor(.white)
                            .multilineTextAlignment(.leading)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(Color(hex: "111827").opacity(0.95))
                    .clipShape(Capsule())
                    .shadow(color: .black.opacity(0.35), radius: 12, y: 6)
                    .padding(.top, 56)
                    Spacer()
                }
                .transition(.move(edge: .top).combined(with: .opacity))
                .animation(.spring(response: 0.3), value: vm.toastMessage)
                .zIndex(999)
            }
        }
        .onChange(of: scenePhase) { newPhase in
            if newPhase == .active {
                vm.handleAppBecameActive()
            }
        }
    }
}

extension Color {
    init(hex: String) {
        let hex = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: hex).scanHexInt64(&int)
        let r, g, b: UInt64
        switch hex.count {
        case 6:
            (r, g, b) = (int >> 16, int >> 8 & 0xFF, int & 0xFF)
        default:
            (r, g, b) = (0, 0, 0)
        }
        self.init(.sRGB, red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255, opacity: 1)
    }
}
