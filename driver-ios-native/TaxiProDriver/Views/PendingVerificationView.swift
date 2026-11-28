import SwiftUI
import PhotosUI

struct PendingVerificationView: View {
    @EnvironmentObject var vm: DriverAppViewModel
    @State private var showSelectiveUpload = false
    @State private var selectedDocType = "license"
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var selectedFileData: Data?
    @State private var notesText = ""

    var body: some View {
        let profile = vm.driverProfile
        let status = profile?.resolvedApprovalStatus ?? .pending
        let percent = Int((Double(profile?.docsUploadedCount ?? 0) / 4.0) * 100.0)

        ZStack {
            Color(hex: "0A0A0A").ignoresSafeArea()

            ScrollView {
                VStack(spacing: 20) {
                    Spacer(minLength: 24)

                    ZStack {
                        Circle()
                            .fill(iconBg(status))
                            .frame(width: 76, height: 76)
                        Image(systemName: iconName(status))
                            .font(.system(size: 34))
                            .foregroundColor(iconColor(status))
                    }

                    VStack(spacing: 8) {
                        Text(statusTitle(status))
                            .font(.title2.weight(.heavy))
                            .foregroundColor(.white)
                            .multilineTextAlignment(.center)

                        Text(statusDescription(status))
                            .font(.subheadline)
                            .foregroundColor(Color(hex: "94A3B8"))
                            .multilineTextAlignment(.center)
                    }

                    // Progreso del Expediente
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Progreso del Expediente:")
                                .font(.caption.weight(.bold))
                                .foregroundColor(Color(hex: "94A3B8"))
                            Spacer()
                            Text("\(percent)%")
                                .font(.caption.weight(.black))
                                .foregroundColor(Color(hex: "38BDF8"))
                        }

                        ProgressView(value: Double(percent), total: 100)
                            .tint(Color(hex: "10B981"))

                        HStack(spacing: 8) {
                            statMini("\(profile?.docsApprovedCount ?? 0)", "Aprobados", Color(hex: "10B981"))
                            statMini("\(profile?.docsPendingCount ?? 0)", "Pendientes", Color(hex: "F59E0B"))
                            statMini("\(profile?.docsMissingCount ?? 0)", "Requeridos", Color(hex: "EF4444"))
                            statMini("\(profile?.docsExpiringCount ?? 0)", "Por Vencer", Color(hex: "38BDF8"))
                        }
                    }
                    .padding(16)
                    .background(Color(hex: "161B26"))
                    .clipShape(RoundedRectangle(cornerRadius: 16))

                    if let notes = profile?.verificationNotes, !notes.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Observación de la Central:")
                                .font(.caption.weight(.bold))
                                .foregroundColor(Color(hex: "F59E0B"))
                            Text(notes)
                                .font(.caption)
                                .foregroundColor(Color(hex: "CBD5E1"))
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .background(Color(hex: "1E293B"))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }

                    if status == .missingDocs {
                        Button {
                            showSelectiveUpload = true
                        } label: {
                            Text("SUBIR DOCUMENTACIÓN")
                                .font(.headline.weight(.bold))
                                .foregroundColor(.black)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(Color(hex: "FFD700"))
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                        }
                    }

                    Button {
                        Task { await vm.refreshDriverStatus() }
                    } label: {
                        HStack {
                            if vm.isBusy { ProgressView().tint(.white) }
                            Text("Verificar Estado")
                                .font(.headline)
                        }
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Color.white.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }

                    Button("Cerrar Sesión") {
                        vm.signOut()
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(Color(hex: "EF4444"))
                    .padding(.top, 8)
                }
                .padding(20)
            }
        }
        .sheet(isPresented: $showSelectiveUpload) {
            NavigationStack {
                Form {
                    Picker("Documento", selection: $selectedDocType) {
                        Text("Licencia de Conducir").tag("license")
                        Text("Registración del Vehículo").tag("registration")
                        Text("Póliza de Seguro").tag("insurance")
                        Text("Comprobante de Domicilio").tag("address_proof")
                    }
                    PhotosPicker("Seleccionar Foto", selection: $selectedPhoto, matching: .images)
                    if selectedFileData != nil {
                        Label("Foto seleccionada", systemImage: "checkmark.circle.fill")
                            .foregroundColor(.green)
                    }
                    TextField("Notas (opcional)", text: $notesText)
                }
                .navigationTitle("Subir Documento")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { showSelectiveUpload = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Enviar") {
                            guard let data = selectedFileData else { return }
                            Task {
                                let ok = await vm.uploadSelectiveDocument(docType: selectedDocType, fileData: data, expiryDate: nil, notes: notesText)
                                if ok { showSelectiveUpload = false }
                            }
                        }
                        .disabled(selectedFileData == nil || vm.isBusy)
                    }
                }
            }
        }
        .onChange(of: selectedPhoto) { item in
            Task {
                selectedFileData = try? await item?.loadTransferable(type: Data.self)
            }
        }
    }

    private func statMini(_ value: String, _ label: String, _ color: Color) -> some View {
        VStack(spacing: 2) {
            Text(value).font(.headline.weight(.bold)).foregroundColor(color)
            Text(label).font(.system(size: 10)).foregroundColor(Color(hex: "94A3B8"))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .background(Color(hex: "0B0F17"))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private func iconName(_ s: DriverApprovalStatus) -> String {
        switch s {
        case .underReview: return "doc.text.magnifyingglass"
        case .missingDocs: return "exclamationmark.triangle.fill"
        case .rejected, .blocked, .suspended: return "xmark.shield.fill"
        default: return "clock.fill"
        }
    }

    private func iconColor(_ s: DriverApprovalStatus) -> Color {
        switch s {
        case .underReview: return Color(hex: "38BDF8")
        case .missingDocs: return Color(hex: "F97316")
        case .rejected, .blocked, .suspended: return Color(hex: "EF4444")
        default: return Color(hex: "F59E0B")
        }
    }

    private func iconBg(_ s: DriverApprovalStatus) -> Color {
        iconColor(s).opacity(0.18)
    }

    private func statusTitle(_ s: DriverApprovalStatus) -> String {
        switch s {
        case .underReview: return "Expediente En Revisión"
        case .missingDocs: return "Documentación Requerida"
        case .suspended: return "Cuenta Suspendida"
        case .blocked: return "Acceso Bloqueado"
        case .rejected: return "Solicitud Declinada"
        default: return "Solicitud en Revisión"
        }
    }

    private func statusDescription(_ s: DriverApprovalStatus) -> String {
        switch s {
        case .underReview: return "La central de despacho está revisando tu expediente y documentación."
        case .missingDocs: return "La central necesita que adjuntes o corrijas algunos documentos."
        case .suspended: return "Tu cuenta ha sido suspendida temporalmente por la administración."
        case .blocked: return "El acceso ha sido revocado. Contacta a la administración."
        case .rejected: return "Tu solicitud de ingreso ha sido declinada."
        default: return "Tus documentos están siendo verificados por la central. Te notificaremos cuando tu cuenta sea aprobada."
        }
    }
}
