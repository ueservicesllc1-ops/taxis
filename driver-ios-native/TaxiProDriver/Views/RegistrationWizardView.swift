import SwiftUI
import PhotosUI

struct RegistrationWizardView: View {
    @EnvironmentObject var vm: DriverAppViewModel

    @State private var step: Int = 1
    @State private var errorMessage: String?

    // Step 1: Personal
    @State private var name: String = ""
    @State private var email: String = ""
    @State private var phone: String = ""
    @State private var dobDate: Date = Calendar.current.date(byAdding: .year, value: -25, to: Date()) ?? Date()
    @State private var address: String = ""
    @State private var city: String = ""
    @State private var stateCode: String = "NJ"
    @State private var zip: String = ""
    @State private var ssn: String = ""

    // Step 2: Vehicle
    @State private var brand: String = "Toyota"
    @State private var model: String = "Camry"
    @State private var year: String = "2024"
    @State private var color: String = "Blanco"
    @State private var plate: String = ""
    @State private var plateState: String = "NJ"
    @State private var vin: String = ""
    @State private var vehicleType: String = "Sedan"
    @State private var capacity: Int = 4
    @State private var doors: Int = 4
    @State private var fuelType: String = "Gasolina"

    // Step 3: 4-Angle Photos
    @State private var frontItem: PhotosPickerItem?
    @State private var backItem: PhotosPickerItem?
    @State private var sideItem: PhotosPickerItem?
    @State private var interiorItem: PhotosPickerItem?
    @State private var photoFront: Data?
    @State private var photoBack: Data?
    @State private var photoSide: Data?
    @State private var photoInterior: Data?

    // Step 4: Official Documents (SSN doc hidden as requested)
    @State private var licenseItem: PhotosPickerItem?
    @State private var registrationItem: PhotosPickerItem?
    @State private var insuranceItem: PhotosPickerItem?
    @State private var addressProofItem: PhotosPickerItem?

    @State private var licenseData: Data?
    @State private var registrationData: Data?
    @State private var insuranceData: Data?
    @State private var addressProofData: Data?

    @State private var licenseExpiry = Calendar.current.date(byAdding: .year, value: 2, to: Date()) ?? Date()
    @State private var registrationExpiry = Calendar.current.date(byAdding: .year, value: 1, to: Date()) ?? Date()
    @State private var insuranceExpiry = Calendar.current.date(byAdding: .month, value: 6, to: Date()) ?? Date()

    private let stepMeta: [(title: String, subtitle: String, icon: String, short: String)] = [
        ("Datos Personales", "Completa tu información básica para crear tu perfil de conductor.", "person.fill", "Personal"),
        ("Datos del Vehículo", "Ingresa los detalles principales del vehículo con el que trabajarás.", "car.fill", "Vehículo"),
        ("Inspección del Vehículo", "Sube fotos claras de los 4 ángulos de tu vehículo.", "camera.fill", "Fotos"),
        ("Documentación Oficial", "Adjunta tu licencia y documentos vigentes para la verificación.", "doc.badge.checkmark", "Documentos")
    ]

    var body: some View {
        ZStack {
            Color(hex: "0A0A0A").ignoresSafeArea()

            VStack(spacing: 0) {
                wizardHeader

                ScrollView(showsIndicators: false) {
                    VStack(spacing: 16) {
                        if let errorMessage {
                            HStack(spacing: 8) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundColor(.red)
                                Text(errorMessage)
                                    .font(.caption.weight(.semibold))
                                    .foregroundColor(Color(hex: "FCA5A5"))
                                Spacer()
                            }
                            .padding(12)
                            .background(Color.red.opacity(0.14))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.red.opacity(0.45)))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                        }

                        switch step {
                        case 1: stepPersonalView
                        case 2: stepVehicleView
                        case 3: stepPhotosView
                        default: stepDocumentsView
                        }
                    }
                    .padding(16)
                }

                wizardFooter
            }
        }
        .onAppear {
            name = vm.firebaseUser?.displayName ?? ""
            email = vm.firebaseUser?.email ?? ""
        }
        .onChange(of: brand) { newBrand in
            model = AppConfig.vehicleCatalog[newBrand]?.first ?? ""
        }
        .onChange(of: frontItem) { item in loadData(item) { photoFront = $0 } }
        .onChange(of: backItem) { item in loadData(item) { photoBack = $0 } }
        .onChange(of: sideItem) { item in loadData(item) { photoSide = $0 } }
        .onChange(of: interiorItem) { item in loadData(item) { photoInterior = $0 } }
        .onChange(of: licenseItem) { item in loadData(item) { licenseData = $0 } }
        .onChange(of: registrationItem) { item in loadData(item) { registrationData = $0 } }
        .onChange(of: insuranceItem) { item in loadData(item) { insuranceData = $0 } }
        .onChange(of: addressProofItem) { item in loadData(item) { addressProofData = $0 } }
    }

    private var wizardHeader: some View {
        let meta = stepMeta[step - 1]
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("PASO \(step) DE 4")
                        .font(.caption2.weight(.black))
                        .foregroundColor(.black)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color(hex: "FFD700"))
                        .clipShape(Capsule())

                    Text(meta.title)
                        .font(.title3.weight(.heavy))
                        .foregroundColor(.white)
                }
                Spacer()
                ZStack {
                    RoundedRectangle(cornerRadius: 14)
                        .fill(Color(hex: "FFD700").opacity(0.14))
                        .frame(width: 44, height: 44)
                    Image(systemName: meta.icon)
                        .foregroundColor(Color(hex: "FFD700"))
                }
            }

            Text(meta.subtitle)
                .font(.caption)
                .foregroundColor(Color(hex: "94A3B8"))

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.08))
                    Capsule()
                        .fill(Color(hex: "FFD700"))
                        .frame(width: geo.size.width * CGFloat(step) / 4.0)
                        .animation(.easeInOut(duration: 0.25), value: step)
                }
            }
            .frame(height: 6)

            HStack(spacing: 6) {
                ForEach(1...4, id: \.self) { idx in
                    Button {
                        if idx < step { step = idx; errorMessage = nil }
                    } label: {
                        VStack(spacing: 4) {
                            Text("\(idx)")
                                .font(.caption2.weight(.bold))
                                .frame(width: 22, height: 22)
                                .background(idx == step ? Color(hex: "FFD700") : (idx < step ? Color(hex: "10B981") : Color.white.opacity(0.08)))
                                .foregroundColor(idx == step ? .black : .white)
                                .clipShape(Circle())
                            Text(stepMeta[idx - 1].short)
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundColor(idx == step ? Color(hex: "FFD700") : Color(hex: "94A3B8"))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(Color.white.opacity(idx == step ? 0.08 : 0.03))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                }
            }
        }
        .padding(16)
        .background(Color(hex: "161B26"))
    }

    private var stepPersonalView: some View {
        VStack(spacing: 12) {
            darkField("Nombre Completo", text: $name, disabled: true)
            darkField("Email", text: $email, disabled: true)
            darkField("Teléfono Móvil *", text: $phone, keyboard: .phonePad, placeholder: "Ej: 9735551234")

            VStack(alignment: .leading, spacing: 6) {
                Text("Fecha de Nacimiento *").font(.caption.weight(.semibold)).foregroundColor(Color(hex: "CBD5E1"))
                DatePicker("", selection: $dobDate, displayedComponents: .date)
                    .labelsHidden()
                    .colorScheme(.dark)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Color(hex: "0B0F17"))
                    .clipShape(RoundedRectangle(cornerRadius: 11))
            }

            darkField("Dirección Residencial *", text: $address, placeholder: "Calle y número")
            darkField("Ciudad *", text: $city, placeholder: "Ej: Paterson")

            HStack(spacing: 10) {
                darkField("Estado *", text: $stateCode, placeholder: "NJ")
                    .frame(width: 82)
                darkField("ZIP *", text: $zip, keyboard: .numberPad, placeholder: "07501")
            }

            darkField("SSN / ITIN *", text: $ssn, placeholder: "XXX-XX-1234")
        }
    }

    private var stepVehicleView: some View {
        VStack(spacing: 12) {
            darkPicker("Marca *", selection: $brand, options: AppConfig.vehicleCatalog.keys.sorted())
            darkPicker("Modelo *", selection: $model, options: AppConfig.vehicleCatalog[brand] ?? ["Sedán"])

            HStack(spacing: 10) {
                darkPicker("Año *", selection: $year, options: AppConfig.vehicleYears)
                darkPicker("Color *", selection: $color, options: AppConfig.vehicleColors)
            }

            HStack(spacing: 10) {
                darkField("Placa *", text: $plate, placeholder: "TX-1234")
                darkField("Estado *", text: $plateState, placeholder: "NJ").frame(width: 82)
            }

            darkField("Número VIN (17 dígitos)", text: $vin, placeholder: "1HGCR2F83HA000000")

            HStack(spacing: 10) {
                darkPicker("Tipo", selection: $vehicleType, options: AppConfig.vehicleTypes)
                darkPicker("Combustible", selection: $fuelType, options: AppConfig.vehicleFuelTypes)
            }
        }
    }

    private var stepPhotosView: some View {
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
            photoTile("1. Frontal", data: photoFront, item: $frontItem)
            photoTile("2. Trasera", data: photoBack, item: $backItem)
            photoTile("3. Lateral", data: photoSide, item: $sideItem)
            photoTile("4. Interior", data: photoInterior, item: $interiorItem)
        }
    }

    private var stepDocumentsView: some View {
        VStack(spacing: 12) {
            docUploadCard(title: "Licencia de Conducir *", data: licenseData, item: $licenseItem, expiry: $licenseExpiry)
            docUploadCard(title: "Registración del Vehículo", data: registrationData, item: $registrationItem, expiry: $registrationExpiry)
            docUploadCard(title: "Póliza de Seguro", data: insuranceData, item: $insuranceItem, expiry: $insuranceExpiry)
            docUploadCard(title: "Comprobante de Domicilio", data: addressProofData, item: $addressProofItem, expiry: nil)
        }
    }

    private var wizardFooter: some View {
        HStack(spacing: 12) {
            if step > 1 {
                Button {
                    step -= 1
                    errorMessage = nil
                } label: {
                    HStack {
                        Image(systemName: "arrow.left")
                        Text("Atrás")
                    }
                    .font(.headline)
                    .foregroundColor(.white)
                    .padding(.vertical, 14)
                    .padding(.horizontal, 18)
                    .background(Color.white.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }

            Button {
                handlePrimaryAction()
            } label: {
                HStack {
                    if vm.isBusy {
                        ProgressView().tint(.black)
                    } else {
                        Text(step == 4 ? "Enviar Solicitud" : "Siguiente")
                        Image(systemName: step == 4 ? "checkmark.circle.fill" : "arrow.right")
                    }
                }
                .font(.headline.weight(.bold))
                .foregroundColor(step == 4 ? .white : .black)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(step == 4 ? Color(hex: "10B981") : Color(hex: "FFD700"))
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            .disabled(vm.isBusy)
        }
        .padding(16)
        .background(Color(hex: "161B26"))
    }

    private func handlePrimaryAction() {
        errorMessage = nil
        if step == 1 {
            guard !phone.isEmpty, !address.isEmpty, !city.isEmpty, !stateCode.isEmpty, !zip.isEmpty, !ssn.isEmpty else {
                errorMessage = "Por favor completa todos los campos obligatorios marcados con *."
                return
            }
            step = 2
        } else if step == 2 {
            guard !brand.isEmpty, !model.isEmpty, !plate.isEmpty, !plateState.isEmpty else {
                errorMessage = "Completa los datos obligatorios del vehículo."
                return
            }
            step = 3
        } else if step == 3 {
            step = 4
        } else {
            guard licenseData != nil else {
                errorMessage = "Por favor adjunta la foto de tu Licencia de Conducir."
                return
            }
            let fmt = DateFormatter()
            fmt.dateFormat = "yyyy-MM-dd"
            let payload = DriverAppViewModel.RegistrationPayload(
                name: name, email: email, phone: phone, dob: fmt.string(from: dobDate),
                address: address, city: city, state: stateCode, zip: zip, ssn: ssn,
                brand: brand, model: model, year: year, color: color, plate: plate,
                plateState: plateState, vin: vin, vehicleType: vehicleType,
                capacity: capacity, doors: doors, fuelType: fuelType,
                photoFront: photoFront, photoBack: photoBack, photoSide: photoSide, photoInterior: photoInterior,
                licenseData: licenseData, licenseExpiry: fmt.string(from: licenseExpiry),
                registrationData: registrationData, registrationExpiry: fmt.string(from: registrationExpiry),
                insuranceData: insuranceData, insuranceExpiry: fmt.string(from: insuranceExpiry),
                addressProofData: addressProofData
            )
            Task { _ = await vm.submitRegistration(payload) }
        }
    }

    private func loadData(_ item: PhotosPickerItem?, completion: @escaping (Data?) -> Void) {
        Task {
            let data = try? await item?.loadTransferable(type: Data.self)
            await MainActor.run { completion(data) }
        }
    }

    private func darkField(_ label: String, text: Binding<String>, keyboard: UIKeyboardType = .default, disabled: Bool = false, placeholder: String = "") -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.caption.weight(.semibold)).foregroundColor(Color(hex: "CBD5E1"))
            TextField(placeholder, text: text)
                .keyboardType(keyboard)
                .disabled(disabled)
                .padding(12)
                .background(disabled ? Color.white.opacity(0.05) : Color(hex: "0B0F17"))
                .foregroundColor(disabled ? Color(hex: "94A3B8") : .white)
                .overlay(RoundedRectangle(cornerRadius: 11).stroke(Color(hex: "2D3748")))
                .clipShape(RoundedRectangle(cornerRadius: 11))
        }
    }

    private func darkPicker(_ label: String, selection: Binding<String>, options: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.caption.weight(.semibold)).foregroundColor(Color(hex: "CBD5E1"))
            Picker(label, selection: selection) {
                ForEach(options, id: \.self) { opt in
                    Text(opt).tag(opt)
                }
            }
            .pickerStyle(.menu)
            .tint(Color(hex: "FFD700"))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(Color(hex: "0B0F17"))
            .overlay(RoundedRectangle(cornerRadius: 11).stroke(Color(hex: "2D3748")))
            .clipShape(RoundedRectangle(cornerRadius: 11))
        }
    }

    private func photoTile(_ title: String, data: Data?, item: Binding<PhotosPickerItem?>) -> some View {
        PhotosPicker(selection: item, matching: .images) {
            ZStack {
                if let data, let uiImage = UIImage(data: data) {
                    Image(uiImage: uiImage)
                        .resizable()
                        .scaledToFill()
                        .frame(height: 130)
                        .clipped()
                } else {
                    VStack(spacing: 6) {
                        Image(systemName: "camera.fill")
                            .font(.title2)
                            .foregroundColor(Color(hex: "FFD700"))
                        Text(title)
                            .font(.caption.weight(.bold))
                            .foregroundColor(.white)
                        Text("Toca para subir")
                            .font(.caption2)
                            .foregroundColor(Color(hex: "94A3B8"))
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 130)
                    .background(Color(hex: "0B0F17"))
                }
            }
            .overlay(
                RoundedRectangle(cornerRadius: 14)
                    .stroke(data != nil ? Color(hex: "10B981") : Color(hex: "334155"), style: StrokeStyle(lineWidth: 1.5, dash: data != nil ? [] : [6]))
            )
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }

    private func docUploadCard(title: String, data: Data?, item: Binding<PhotosPickerItem?>, expiry: Binding<Date>?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.subheadline.weight(.bold)).foregroundColor(.white)
            PhotosPicker(selection: item, matching: .images) {
                HStack {
                    Image(systemName: data != nil ? "checkmark.circle.fill" : "arrow.up.doc.fill")
                        .foregroundColor(data != nil ? Color(hex: "10B981") : Color(hex: "FFD700"))
                    Text(data != nil ? "Archivo adjuntado correctamente" : "Seleccionar foto del documento")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(data != nil ? Color(hex: "6EE7B7") : Color(hex: "CBD5E1"))
                    Spacer()
                }
                .padding(12)
                .background(Color(hex: "0B0F17"))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(data != nil ? Color(hex: "10B981") : Color(hex: "334155")))
                .clipShape(RoundedRectangle(cornerRadius: 10))
            }
            if let expiry {
                DatePicker("Vencimiento", selection: expiry, displayedComponents: .date)
                    .font(.caption)
                    .foregroundColor(Color(hex: "94A3B8"))
                    .colorScheme(.dark)
            }
        }
        .padding(14)
        .background(Color(hex: "161B26"))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}
