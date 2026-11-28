# TaxiPro Driver — App Nativa iOS (Swift + SwiftUI)

Aplicación **100% nativa para iOS** (Swift 5.9, SwiftUI, MapKit, CoreLocation, Firebase SDK, Google Sign-In y Socket.IO-Client-Swift), sin WebView ni Capacitor.

## Funcionalidades Incluidas
- **Autenticación nativa con Google** (`GoogleSignIn-iOS` + `FirebaseAuth`).
- **Wizard de Registro en 4 Pasos**: Datos Personales, Datos del Vehículo (catálogo dinámico), Fotos 4 Ángulos (`PhotosPicker` nativo) y Documentación Oficial con subida directa a Backblaze B2 (`/api/storage/upload`) y sincronización con Firestore + Backend Node.js (`/api/driver/register`).
- **Pantalla de Verificación y Expediente**: progreso en tiempo real vía Firestore listener, contadores de documentos, observaciones de la central y subida selectiva de documentos faltantes.
- **Experiencia Uber Driver a Pantalla Completa**:
  - Mapa nativo **MapKit** con GPS real del iPhone (`CoreLocation` en primer y segundo plano) y rutas reales (`MKDirections`).
  - Barra superior flotante: Menú lateral, píldora negra de **Ganancias de Hoy** (`$0.00`) y botón de centrar GPS real.
  - Botón circular azul **IR** para conectarse y panel inferior con estado claro (**"Estás desconectado"** vs **"Tienes conexión • Buscando viajes cercanos..."**) + botón rojo **Desconectarse**.
  - **Tarjeta de Oferta Entrante** estilo Uber con cuenta regresiva de 15 s, ruta en el mapa, vibración/sonido y botones **Aceptar / Rechazar**.
  - **Flujo completo de Viaje Activo**: banner superior con **Navegar** (abre Google Maps o Apple Maps), llamada directa al pasajero, etapas `Llegué al punto de recogida` (con cronómetro de espera) → `Iniciar Viaje` → `Finalizar Viaje` con confirmación de cobro.
  - **Menú Lateral (Drawer)**: Ganancias, Historial de Viajes, Cuenta/Vehículo, Cerrar Sesión y Centro de Seguridad (911 / compartir GPS).

## Cómo compilar en macOS / Xcode (o Codemagic)
> **Nota:** Apple requiere macOS + Xcode 15+ para compilar y firmar apps nativas de iOS (`.ipa`).

1. En **Firebase Console** (`superprice-fa792`), agrega una app iOS con Bundle ID **`com.taxipro.driver`** y descarga **`GoogleService-Info.plist`**.
2. Coloca `GoogleService-Info.plist` dentro de `driver-ios-native/TaxiProDriver/`.
3. Copia el valor `REVERSED_CLIENT_ID` de `GoogleService-Info.plist` y agrégalo como `CFBundleURLTypes` en `Info.plist` (para el callback de Google Sign-In).
4. En macOS, instala XcodeGen (`brew install xcodegen`) y ejecuta:
   ```bash
   cd driver-ios-native
   xcodegen generate
   open TaxiProDriver.xcodeproj
   ```
5. En Xcode:
   - Selecciona tu **Apple Developer Team** en *Signing & Capabilities*.
   - Verifica que estén activas las capacidades **Background Modes** (`Location updates`, `Remote notifications`).
   - Presiona **Run (⌘R)** en tu iPhone o Simulador iOS 16+.
