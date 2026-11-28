import SwiftUI
import FirebaseCore
import GoogleSignIn

@main
struct TaxiProDriverApp: App {
    @StateObject private var viewModel = DriverAppViewModel()

    init() {
        if FirebaseApp.app() == nil {
            FirebaseApp.configure()
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(viewModel)
                .onOpenURL { url in
                    GIDSignIn.sharedInstance.handle(url)
                }
        }
    }
}
