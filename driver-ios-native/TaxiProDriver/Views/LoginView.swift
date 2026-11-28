import SwiftUI

struct LoginView: View {
    @EnvironmentObject var vm: DriverAppViewModel

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: "0A0A0A"), Color(hex: "141824")],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            VStack(spacing: 28) {
                Spacer()

                // Logo TaxiPro
                ZStack {
                    RoundedRectangle(cornerRadius: 24)
                        .fill(Color(hex: "FFD700"))
                        .frame(width: 96, height: 96)
                        .shadow(color: Color(hex: "FFD700").opacity(0.35), radius: 20, y: 8)

                    Image(systemName: "car.fill")
                        .font(.system(size: 44, weight: .bold))
                        .foregroundColor(.black)
                }

                VStack(spacing: 8) {
                    Text("TaxiPro Driver")
                        .font(.system(size: 32, weight: .black))
                        .foregroundColor(.white)

                    Text("Bienvenido, socio conductor")
                        .font(.subheadline)
                        .foregroundColor(Color(hex: "94A3B8"))
                }

                Spacer()

                Button {
                    Task { await vm.signInWithGoogle() }
                } label: {
                    HStack(spacing: 12) {
                        if vm.isBusy {
                            ProgressView()
                                .tint(.black)
                        } else {
                            Image(systemName: "g.circle.fill")
                                .font(.title2)
                                .foregroundColor(Color(hex: "4285F4"))
                            Text("Continuar con Google")
                                .font(.headline.weight(.bold))
                                .foregroundColor(Color(hex: "111827"))
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(Color.white)
                    .clipShape(RoundedRectangle(cornerRadius: 14))
                    .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
                }
                .disabled(vm.isBusy)
                .padding(.horizontal, 24)

                Text("Conexión segura con TaxiPro Central")
                    .font(.caption)
                    .foregroundColor(Color(hex: "64748B"))
                    .padding(.bottom, 28)
            }
        }
    }
}
