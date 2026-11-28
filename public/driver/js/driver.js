import { auth, googleProvider, signInWithPopup, signOut, db, doc, getDoc, setDoc, updateDoc, onAuthStateChanged } from '../../config/firebase.js';

// Conexión Socket.io (usa el host actual automáticamente)
const socket = io();

// Estado de la aplicación
const state = {
    driver: null,
    currentRide: null,
    activeOffer: null,
    availableRides: [],
    stats: {
        todayRides: 0,
        todayEarnings: 0
    },
    available: false,
    connected: false,
    soundEnabled: true,
    location: null,
    hasRealGps: false,
    gpsAccuracy: null,
    heading: 0,
    user: null // Firebase Auth User
};

// Instancias del Mapa Uber Driver
let driverMap = null;
let driverMarker = null;
let directionsService = null;
let directionsRenderer = null;
let offerPickupMarker = null;
let offerDropoffMarker = null;
let offerTimerInterval = null;
let waitingTimerInterval = null;
let arrivedAtTimestamp = null;
let geoWatchId = null;

// Datos de Vehículos (USA Comunes)
const vehicleData = {
    "Toyota": ["Camry", "Corolla", "Prius", "RAV4", "Highlander", "Sienna", "Tacoma"],
    "Honda": ["Civic", "Accord", "CR-V", "Pilot", "Odyssey", "HR-V"],
    "Ford": ["F-150", "Escape", "Explorer", "Fusion", "Mustang", "Edge"],
    "Chevrolet": ["Malibu", "Impala", "Equinox", "Traverse", "Tahoe", "Suburban"],
    "Nissan": ["Altima", "Sentra", "Rogue", "Versa", "Pathfinder"],
    "Hyundai": ["Elantra", "Sonata", "Tucson", "Santa Fe"],
    "Kia": ["Optima", "Sorento", "Soul", "Sportage", "Forte"],
    "Tesla": ["Model 3", "Model Y", "Model S", "Model X"],
    "Jeep": ["Grand Cherokee", "Wrangler", "Cherokee", "Compass"],
    "Subaru": ["Outback", "Forester", "Crosstrek", "Impreza"],
    "Volkswagen": ["Jetta", "Passat", "Tiguan", "Atlas"],
    "BMW": ["3 Series", "5 Series", "X3", "X5"],
    "Mercedes-Benz": ["C-Class", "E-Class", "GLC", "GLE"],
    "Ram": ["1500", "2500"],
    "GMC": ["Sierra", "Terrain", "Acadia", "Yukon"]
};

// Elementos del DOM
const elements = {
    loginScreen: document.getElementById('loginScreen'),
    mainScreen: document.getElementById('mainScreen'),
    loginActions: document.getElementById('loginActions'),
    googleLoginBtn: document.getElementById('googleLoginBtn'),
    registrationForm: document.getElementById('registrationForm'),
    pendingView: document.getElementById('pendingView'),
    checkStatusBtn: document.getElementById('checkStatusBtn'),

    // Registration Fields
    regName: document.getElementById('regName'),
    regEmail: document.getElementById('regEmail'),
    regPhone: document.getElementById('regPhone'),
    regDob: document.getElementById('regDob'),
    regAddress: document.getElementById('regAddress'),
    regCity: document.getElementById('regCity'),
    regState: document.getElementById('regState'),
    regZip: document.getElementById('regZip'),
    regSsn: document.getElementById('regSsn'),

    regBrand: document.getElementById('regBrand'),
    regModel: document.getElementById('regModel'),
    regYear: document.getElementById('regYear'),
    regColor: document.getElementById('regColor'),
    regPlate: document.getElementById('regPlate'),
    regPlateState: document.getElementById('regPlateState'),
    regVin: document.getElementById('regVin'),
    regVehCapacity: document.getElementById('regVehCapacity'),
    regVehType: document.getElementById('regVehType'),
    regVehDoors: document.getElementById('regVehDoors'),
    regVehFuelType: document.getElementById('regVehFuelType'),
    regLicenseExpiry: document.getElementById('regLicenseExpiry'),
    regRegistrationExpiry: document.getElementById('regRegistrationExpiry'),
    regInsuranceExpiry: document.getElementById('regInsuranceExpiry'),

    regVehFront: document.getElementById('regVehFront'),
    regVehBack: document.getElementById('regVehBack'),
    regVehSide: document.getElementById('regVehSide'),
    regVehInterior: document.getElementById('regVehInterior'),

    regLicense: document.getElementById('regLicense'),
    regRegistration: document.getElementById('regRegistration'),
    regInsurance: document.getElementById('regInsurance'),
    regAddressProof: document.getElementById('regAddressProof'),
    regIdentification: document.getElementById('regIdentification'),
    licenseUpload: document.getElementById('licenseUpload'),
    licensePreview: document.getElementById('licensePreview'),

    // Pending Status Elements
    pendingTitle: document.getElementById('pendingTitle'),
    pendingDescription: document.getElementById('pendingDescription'),
    pendingNotesBox: document.getElementById('pendingNotesBox'),
    pendingNotesText: document.getElementById('pendingNotesText'),
    pendingIconContainer: document.getElementById('pendingIconContainer'),
    pendingIcon: document.getElementById('pendingIcon'),
    btnResubmitDocs: document.getElementById('btnResubmitDocs'),
    pendingDocsPercent: document.getElementById('pendingDocsPercent'),
    pendingDocsProgressBar: document.getElementById('pendingDocsProgressBar'),
    cntDocsApproved: document.getElementById('cntDocsApproved'),
    cntDocsPending: document.getElementById('cntDocsPending'),
    cntDocsMissing: document.getElementById('cntDocsMissing'),
    cntDocsExpiring: document.getElementById('cntDocsExpiring'),
    missingDocsAlertBox: document.getElementById('missingDocsAlertBox'),
    missingDocsList: document.getElementById('missingDocsList'),

    // Selective Upload Modal
    selectiveUploadModal: document.getElementById('selectiveUploadModal'),
    btnCloseSelectiveModal: document.getElementById('btnCloseSelectiveModal'),
    selectiveUploadForm: document.getElementById('selectiveUploadForm'),
    selDocType: document.getElementById('selDocType'),
    selDocFile: document.getElementById('selDocFile'),
    selDocExpiry: document.getElementById('selDocExpiry'),
    selDocNotes: document.getElementById('selDocNotes'),
    btnSubmitSelectiveDoc: document.getElementById('btnSubmitSelectiveDoc'),

    // Main UI
    statusIndicator: document.getElementById('statusIndicator'),
    statusText: document.getElementById('statusText'),
    toggleAvailability: document.getElementById('toggleAvailability'),
    availabilityText: document.getElementById('availabilityText'),
    driverAvatarLarge: document.getElementById('driverAvatarLarge'),
    welcomeName: document.getElementById('welcomeName'),
    vehicleInfo: document.getElementById('vehicleInfo'),
    todayRides: document.getElementById('todayRides'),
    todayEarnings: document.getElementById('todayEarnings'),
    availableRides: document.getElementById('availableRides'),
    currentRideSection: document.getElementById('currentRideSection'),
    currentRideCard: document.getElementById('currentRideCard'),
    toast: document.getElementById('toast'),
    rideNotification: document.getElementById('rideNotification'),
    rideAccepted: document.getElementById('rideAccepted')
};

// Inicialización
function init() {
    setupAuthListener();
    setupSocketListeners();
    setupEventListeners();
    initRegistrationWizard();
    startLocationTracking();
    initVehicleSelects();

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ============================================
// WIZARD DE REGISTRO PASO A PASO (4 PASOS)
// ============================================
const WIZARD_STEPS_META = {
    1: {
        title: 'Datos Personales',
        subtitle: 'Completa tu información básica para crear tu perfil de conductor.',
        icon: 'user'
    },
    2: {
        title: 'Datos del Vehículo',
        subtitle: 'Ingresa los detalles principales del vehículo con el que trabajarás.',
        icon: 'car'
    },
    3: {
        title: 'Inspección del Vehículo',
        subtitle: 'Sube fotos claras de los 4 ángulos de tu vehículo (opcional para iniciar).',
        icon: 'camera'
    },
    4: {
        title: 'Documentación Oficial',
        subtitle: 'Adjunta tu licencia y documentos vigentes para la verificación.',
        icon: 'file-check'
    }
};

let currentRegStep = 1;
let maxReachedRegStep = 1;

function showWizardError(message) {
    const banner = document.getElementById('wizardErrorBanner');
    const text = document.getElementById('wizardErrorText');
    if (banner && text) {
        text.textContent = message;
        banner.classList.remove('hidden');
        if (typeof lucide !== 'undefined') lucide.createIcons();
    }
}

function clearWizardError() {
    const banner = document.getElementById('wizardErrorBanner');
    if (banner) banner.classList.add('hidden');
}

function goToRegStep(stepNumber) {
    const totalSteps = 4;
    const target = Math.max(1, Math.min(totalSteps, stepNumber));
    currentRegStep = target;
    if (target > maxReachedRegStep) maxReachedRegStep = target;

    clearWizardError();

    // Mostrar solo el paso activo
    document.querySelectorAll('#registrationForm .wizard-step').forEach(sec => {
        const s = parseInt(sec.dataset.step, 10);
        sec.classList.toggle('active', s === target);
    });

    // Actualizar indicadores del stepper
    document.querySelectorAll('#wizardStepsNav .wizard-step-dot').forEach(dot => {
        const s = parseInt(dot.dataset.step, 10);
        dot.classList.toggle('active', s === target);
        dot.classList.toggle('completed', s < target);
    });

    // Actualizar barra de progreso y textos
    const progressFill = document.getElementById('wizardProgressFill');
    if (progressFill) progressFill.style.width = `${(target / totalSteps) * 100}%`;

    const badge = document.getElementById('wizardStepBadge');
    const title = document.getElementById('wizardStepTitle');
    const subtitle = document.getElementById('wizardStepSubtitle');
    const iconBox = document.getElementById('wizardStepIcon');
    const meta = WIZARD_STEPS_META[target];

    if (badge) badge.textContent = `Paso ${target} de ${totalSteps}`;
    if (title && meta) title.textContent = meta.title;
    if (subtitle && meta) subtitle.textContent = meta.subtitle;
    if (iconBox && meta) {
        iconBox.innerHTML = `<i data-lucide="${meta.icon}"></i>`;
    }

    // Botones del footer
    const btnPrev = document.getElementById('btnWizardPrev');
    const btnNext = document.getElementById('btnWizardNext');
    const btnSubmit = document.getElementById('btnWizardSubmit');

    if (btnPrev) btnPrev.classList.toggle('hidden', target === 1);
    if (btnNext) btnNext.classList.toggle('hidden', target === totalSteps);
    if (btnSubmit) btnSubmit.classList.toggle('hidden', target !== totalSteps);

    if (typeof lucide !== 'undefined') lucide.createIcons();

    // Desplazar al inicio del wizard suavemente
    const formEl = document.getElementById('registrationForm');
    if (formEl) {
        formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

function validateCurrentRegStep() {
    const activeSection = document.querySelector(`#registrationForm .wizard-step[data-step="${currentRegStep}"]`);
    if (!activeSection) return true;

    const requiredFields = activeSection.querySelectorAll('input[required], select[required], textarea[required]');
    let firstInvalid = null;

    requiredFields.forEach(field => {
        field.classList.remove('field-invalid');
        if (field.id === 'regLicense' && elements.licenseUpload) {
            elements.licenseUpload.classList.remove('field-invalid');
        }

        let isValid = true;
        if (field.type === 'file') {
            isValid = field.files && field.files.length > 0;
        } else {
            isValid = field.value && field.value.trim().length > 0 && field.checkValidity();
        }

        if (!isValid) {
            if (field.id === 'regLicense' && elements.licenseUpload) {
                elements.licenseUpload.classList.add('field-invalid');
            } else {
                field.classList.add('field-invalid');
            }
            if (!firstInvalid) firstInvalid = field;
        }
    });

    if (firstInvalid) {
        const msg = firstInvalid.id === 'regLicense'
            ? 'Por favor sube la foto de tu Licencia de Conducir para continuar.'
            : 'Por favor completa todos los campos obligatorios marcados con *.';
        showWizardError(msg);
        if (firstInvalid.type !== 'file') firstInvalid.focus();
        return false;
    }

    clearWizardError();
    return true;
}

function initRegistrationWizard() {
    const btnPrev = document.getElementById('btnWizardPrev');
    const btnNext = document.getElementById('btnWizardNext');

    btnNext?.addEventListener('click', () => {
        if (validateCurrentRegStep()) {
            goToRegStep(currentRegStep + 1);
        }
    });

    btnPrev?.addEventListener('click', () => {
        goToRegStep(currentRegStep - 1);
    });

    // Click en indicadores de pasos
    document.querySelectorAll('#wizardStepsNav .wizard-step-dot').forEach(dot => {
        dot.addEventListener('click', () => {
            const targetStep = parseInt(dot.dataset.step, 10);
            if (targetStep < currentRegStep) {
                goToRegStep(targetStep);
            } else if (targetStep > currentRegStep && targetStep <= maxReachedRegStep) {
                if (validateCurrentRegStep()) goToRegStep(targetStep);
            } else if (targetStep === currentRegStep + 1) {
                if (validateCurrentRegStep()) goToRegStep(targetStep);
            }
        });
    });

    // Limpiar estilo de error al escribir/cambiar
    elements.registrationForm?.addEventListener('input', (e) => {
        if (e.target.classList.contains('field-invalid')) {
            e.target.classList.remove('field-invalid');
            clearWizardError();
        }
    });
    elements.registrationForm?.addEventListener('change', (e) => {
        if (e.target.classList.contains('field-invalid')) {
            e.target.classList.remove('field-invalid');
            clearWizardError();
        }
        if (e.target.id === 'regLicense' && elements.licenseUpload) {
            elements.licenseUpload.classList.remove('field-invalid');
            clearWizardError();
        }
    });

    // Vista previa en tarjetas de fotos del vehículo (Paso 3)
    ['regVehFront', 'regVehBack', 'regVehSide', 'regVehInterior'].forEach(inputId => {
        const input = document.getElementById(inputId);
        if (!input) return;
        input.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            const card = input.closest('.photo-upload-card');
            if (!card) return;
            const thumb = card.querySelector('.photo-thumb');
            const hint = card.querySelector('.photo-hint');

            if (file) {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    if (thumb) {
                        thumb.src = ev.target.result;
                        thumb.classList.remove('hidden');
                    }
                    card.classList.add('has-file');
                    if (hint) hint.textContent = '✓ Foto cargada';
                };
                reader.readAsDataURL(file);
            } else {
                if (thumb) {
                    thumb.src = '';
                    thumb.classList.add('hidden');
                }
                card.classList.remove('has-file');
                if (hint) hint.textContent = 'Toca para subir';
            }
        });
    });

    // Etiqueta de archivo seleccionado en documentos (Paso 4)
    ['regRegistration', 'regInsurance', 'regAddressProof', 'regIdentification'].forEach(inputId => {
        const input = document.getElementById(inputId);
        if (!input) return;
        input.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            const btn = input.closest('.compact-file-btn');
            const label = btn?.querySelector('.compact-file-label');
            if (!btn || !label) return;

            if (file) {
                btn.classList.add('has-file');
                label.textContent = `✓ ${file.name}`;
            } else {
                btn.classList.remove('has-file');
                label.textContent = 'Seleccionar imagen o PDF';
            }
        });
    });
}

function initVehicleSelects() {
    // Llenar Marcas
    const brands = Object.keys(vehicleData).sort();
    brands.forEach(brand => {
        const option = document.createElement('option');
        option.value = brand;
        option.textContent = brand;
        elements.regBrand.appendChild(option);
    });

    // Llenar Años (2015 - 2026)
    const currentYear = 2026;
    for (let year = currentYear; year >= 2015; year--) {
        const option = document.createElement('option');
        option.value = year;
        option.textContent = year;
        elements.regYear.appendChild(option);
    }

    // Listener para cambio de Marca
    elements.regBrand.addEventListener('change', (e) => {
        const brand = e.target.value;
        elements.regModel.innerHTML = '<option value="">Selecciona Modelo</option>';

        if (brand && vehicleData[brand]) {
            elements.regModel.disabled = false;
            vehicleData[brand].sort().forEach(model => {
                const option = document.createElement('option');
                option.value = model;
                option.textContent = model;
                elements.regModel.appendChild(option);
            });
        } else {
            elements.regModel.disabled = true;
            elements.regModel.innerHTML = '<option value="">Selecciona Marca primero</option>';
        }
    });
}

// Auth Listener
function setupAuthListener() {
    onAuthStateChanged(auth, async (user) => {
        if (user) {
            console.log('Usuario autenticado:', user.email);
            state.user = user;
            await checkDriverStatus(user);
        } else {
            console.log('No hay usuario autenticado');
            showLoginView();
        }
    });
}

// Helper para subir archivos a Backblaze B2 vía API de almacenamiento
async function uploadDriverFile(file, category, token) {
    if (!file) return '';
    try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('category', category);

        const uploadRes = await fetch('/api/storage/upload', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });

        if (uploadRes.ok) {
            const uploadData = await uploadRes.json();
            return uploadData.url || '';
        }
    } catch (e) {
        console.warn(`Error subiendo archivo ${category}:`, e);
    }
    return '';
}

// Check Driver Status in Firestore
async function checkDriverStatus(user) {
    try {
        const driverRef = doc(db, "drivers", user.uid);
        const driverSnap = await getDoc(driverRef);

        if (driverSnap.exists()) {
            const driverData = driverSnap.data();
            driverData.id = driverSnap.id;
            console.log('Driver data found:', driverData);

            const st = (driverData.approvalStatus || driverData.status || 'pending').toLowerCase();

            if (st === 'approved') {
                proceedToMainApp(driverData);
            } else {
                showPendingView(st, driverData);
            }
        } else {
            console.log('Nuevo conductor, mostrar registro');
            showRegistrationForm(user);
        }
    } catch (error) {
        console.error("Error checking driver status:", error);
        if (error.code === 'permission-denied') {
            alert("Error de permisos: No se pudo acceder a la base de datos.");
        } else {
            alert("Error verificando estado: " + error.message);
        }
    }
}

// UI Transitions
function showLoginView() {
    document.body.classList.remove('uber-mode');
    elements.loginScreen.classList.remove('hidden');
    elements.mainScreen.classList.add('hidden');
    elements.loginActions.classList.remove('hidden');
    elements.registrationForm.classList.add('hidden');
    elements.pendingView.classList.add('hidden');
    document.querySelector('#loginScreen .login-container')?.classList.remove('wizard-mode');
}

function showRegistrationForm(user, prefillData = null) {
    elements.loginActions.classList.add('hidden');
    elements.registrationForm.classList.remove('hidden');
    elements.pendingView.classList.add('hidden');
    document.querySelector('#loginScreen .login-container')?.classList.add('wizard-mode');

    currentRegStep = 1;
    maxReachedRegStep = 1;
    goToRegStep(1);

    elements.regName.value = prefillData?.name || user.displayName || '';
    elements.regEmail.value = prefillData?.email || user.email || '';
    if (prefillData) {
        if (elements.regPhone) elements.regPhone.value = prefillData.phone || '';
        if (elements.regDob) elements.regDob.value = prefillData.dob || '';
        if (elements.regAddress) elements.regAddress.value = prefillData.address || '';
        if (elements.regCity) elements.regCity.value = prefillData.city || '';
        if (elements.regState) elements.regState.value = prefillData.state || 'NJ';
        if (elements.regZip) elements.regZip.value = prefillData.zip || '';
        if (elements.regSsn) elements.regSsn.value = prefillData.ssnItinMasked || '';

        const v = prefillData.vehicle || {};
        if (elements.regBrand && v.brand) {
            elements.regBrand.value = v.brand;
            elements.regBrand.dispatchEvent(new Event('change'));
            if (elements.regModel && v.model) elements.regModel.value = v.model;
        }
        if (elements.regYear && v.year) elements.regYear.value = v.year;
        if (elements.regColor && v.color) elements.regColor.value = v.color;
        if (elements.regPlate && (prefillData.plate || v.plate)) elements.regPlate.value = prefillData.plate || v.plate;
        if (elements.regPlateState && v.plateState) elements.regPlateState.value = v.plateState;
        if (elements.regVin && v.vin) elements.regVin.value = v.vin;
        if (elements.regVehCapacity && v.capacity) elements.regVehCapacity.value = v.capacity;
    }

    // Init Autocomplete
    setTimeout(initAddressAutocomplete, 500);
}

function initAddressAutocomplete() {
    if (typeof google === 'undefined' || !elements.regAddress) return;

    const autocomplete = new google.maps.places.Autocomplete(elements.regAddress, {
        fields: ["formatted_address", "geometry"],
        strictBounds: false,
    });

    autocomplete.addListener("place_changed", () => {
        const place = autocomplete.getPlace();
        if (place.formatted_address) {
            elements.regAddress.value = place.formatted_address;
        }
    });
}

function showPendingView(status = 'pending', driverData = {}) {
    document.body.classList.remove('uber-mode');
    elements.loginActions.classList.add('hidden');
    elements.registrationForm.classList.add('hidden');
    elements.pendingView.classList.remove('hidden');
    document.querySelector('#loginScreen .login-container')?.classList.remove('wizard-mode');

    const titleEl = elements.pendingTitle;
    const descEl = elements.pendingDescription;
    const notesBox = elements.pendingNotesBox;
    const notesText = elements.pendingNotesText;
    const resubmitBtn = elements.btnResubmitDocs;
    const iconContainer = elements.pendingIconContainer;
    const icon = elements.pendingIcon;

    if (resubmitBtn) resubmitBtn.classList.add('hidden');
    if (notesBox) notesBox.style.display = 'none';
    if (elements.missingDocsAlertBox) elements.missingDocsAlertBox.style.display = 'none';

    const notes = driverData.verificationNotes || driverData.observations || driverData.statusObservations || '';

    // Calcular estadísticas y porcentaje de documentación
    const docs = driverData.documents || {};
    const docKeys = [
        { key: 'license', label: 'Licencia de Conducir' },
        { key: 'registration', label: 'Registración del Vehículo' },
        { key: 'insurance', label: 'Póliza de Seguro' },
        { key: 'address_proof', label: 'Comprobante de Domicilio' },
        { key: 'identification', label: 'Identificación Oficial' }
    ];

    let uploadedCount = 0;
    let approvedCount = 0;
    let pendingCount = 0;
    let missingCount = 0;
    let expiringCount = 0;
    const missingLabels = [];
    const now = new Date();

    docKeys.forEach(dk => {
        const dItem = docs[dk.key] || docs[dk.key + 'Url'] || docs[dk.key + '_url'];
        if (!dItem) {
            missingCount++;
            missingLabels.push(dk.label);
        } else {
            uploadedCount++;
            const dStatus = (typeof dItem === 'object' ? (dItem.status || 'pending') : 'pending').toLowerCase();
            if (dStatus === 'approved') approvedCount++;
            else if (dStatus === 'rejected') {
                missingCount++;
                missingLabels.push(`${dk.label} (Rechazado)`);
            } else {
                pendingCount++;
            }

            if (typeof dItem === 'object' && dItem.expiryDate) {
                const exp = new Date(dItem.expiryDate);
                if (!isNaN(exp.getTime()) && (exp - now) < (30 * 24 * 60 * 60 * 1000)) {
                    expiringCount++;
                }
            }
        }
    });

    const percent = Math.round((uploadedCount / docKeys.length) * 100);
    if (elements.pendingDocsPercent) elements.pendingDocsPercent.textContent = `${percent}%`;
    if (elements.pendingDocsProgressBar) elements.pendingDocsProgressBar.style.width = `${percent}%`;
    if (elements.cntDocsApproved) elements.cntDocsApproved.textContent = approvedCount;
    if (elements.cntDocsPending) elements.cntDocsPending.textContent = pendingCount;
    if (elements.cntDocsMissing) elements.cntDocsMissing.textContent = missingCount;
    if (elements.cntDocsExpiring) elements.cntDocsExpiring.textContent = expiringCount;

    switch (status) {
        case 'under_review':
            if (titleEl) titleEl.textContent = 'Expediente En Revisión';
            if (descEl) descEl.textContent = 'La central de despacho está revisando tu expediente y documentación. Te notificaremos una vez concluida.';
            if (iconContainer) iconContainer.style.background = '#e0f2fe';
            if (icon) {
                icon.setAttribute('data-lucide', 'file-search');
                icon.style.color = '#0284c7';
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            break;

        case 'missing_docs':
            if (titleEl) titleEl.textContent = 'DOCUMENTACIÓN REQUERIDA';
            if (descEl) descEl.textContent = 'La central ha revisado tu solicitud pero necesita que adjuntes o corrijas algunos documentos.';
            if (iconContainer) iconContainer.style.background = '#ffedd5';
            if (icon) {
                icon.setAttribute('data-lucide', 'alert-circle');
                icon.style.color = '#ea580c';
            }
            if (elements.missingDocsAlertBox && elements.missingDocsList) {
                elements.missingDocsAlertBox.style.display = 'block';
                const itemsHtml = (missingLabels.length > 0 ? missingLabels : ['Documentos señalados en la observación']).map(l => `<li><strong>${l}</strong></li>`).join('');
                elements.missingDocsList.innerHTML = itemsHtml;
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            if (resubmitBtn) {
                resubmitBtn.classList.remove('hidden');
                resubmitBtn.textContent = 'SUBIR DOCUMENTACIÓN';
                resubmitBtn.onclick = () => openSelectiveUploadModal(driverData);
            }
            break;

        case 'suspended':
            if (titleEl) titleEl.textContent = 'Cuenta Temporalmente Suspendida';
            if (descEl) descEl.textContent = 'Tu cuenta de conductor ha sido suspendida temporalmente por la administración.';
            if (iconContainer) iconContainer.style.background = '#fee2e2';
            if (icon) {
                icon.setAttribute('data-lucide', 'pause-circle');
                icon.style.color = '#dc2626';
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            break;

        case 'blocked':
            if (titleEl) titleEl.textContent = 'Acceso Bloqueado';
            if (descEl) descEl.textContent = 'El acceso de este usuario a la red de taxis ha sido revocado. Contacta a la administración para más información.';
            if (iconContainer) iconContainer.style.background = '#fee2e2';
            if (icon) {
                icon.setAttribute('data-lucide', 'shield-ban');
                icon.style.color = '#991b1b';
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            break;

        case 'rejected':
            if (titleEl) titleEl.textContent = 'Solicitud Declinada';
            if (descEl) descEl.textContent = 'Tu solicitud de ingreso como conductor ha sido declinada.';
            if (iconContainer) iconContainer.style.background = '#fee2e2';
            if (icon) {
                icon.setAttribute('data-lucide', 'x-circle');
                icon.style.color = '#dc2626';
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            break;

        default: // 'pending'
            if (titleEl) titleEl.textContent = 'Solicitud en Revisión';
            if (descEl) descEl.textContent = 'Tus documentos están siendo verificados por el equipo de administración. Te notificaremos cuando tu cuenta esté activa.';
            if (iconContainer) iconContainer.style.background = '#fef3c7';
            if (icon) {
                icon.setAttribute('data-lucide', 'clock');
                icon.style.color = '#f59e0b';
            }
            if (notes && notesBox && notesText) {
                notesBox.style.display = 'block';
                notesText.textContent = notes;
            }
            break;
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function openSelectiveUploadModal(driverData) {
    if (!elements.selectiveUploadModal) return;
    elements.selectiveUploadModal.style.display = 'flex';
}

function closeSelectiveUploadModal() {
    if (!elements.selectiveUploadModal) return;
    elements.selectiveUploadModal.style.display = 'none';
}

function proceedToMainApp(driverData) {
    state.driver = driverData;

    const plate = driverData.plate || (driverData.vehicle && typeof driverData.vehicle === 'object' ? driverData.vehicle.plate : 'Placa Taxi');
    const vehicleStr = typeof driverData.vehicle === 'string'
        ? driverData.vehicle
        : `${driverData.vehicle?.brand || driverData.vehicle?.make || ''} ${driverData.vehicle?.model || ''}`.trim() || 'Vehículo Taxi';

    socket.emit('register:driver', {
        id: auth.currentUser.uid,
        driverId: auth.currentUser.uid,
        userId: auth.currentUser.uid,
        ...driverData,
        vehicle: vehicleStr,
        plate: plate,
        location: state.location || { lat: 40.9168, lng: -74.1718 }
    });

    const initials = getInitials(driverData.name || 'TX');
    if (elements.driverAvatarLarge) elements.driverAvatarLarge.textContent = initials;
    if (elements.welcomeName) elements.welcomeName.textContent = driverData.name || 'Socio Conductor';
    if (elements.vehicleInfo) elements.vehicleInfo.textContent = `${vehicleStr} • ${plate}`;

    // Poblar Drawer del conductor
    const drawerAvatar = document.getElementById('drawerAvatar');
    const drawerDriverName = document.getElementById('drawerDriverName');
    const drawerVehicleInfo = document.getElementById('drawerVehicleInfo');
    const drawerEmail = document.getElementById('drawerEmail');
    const drawerPhone = document.getElementById('drawerPhone');
    const drawerPlate = document.getElementById('drawerPlate');
    const ratingEl = document.getElementById('driverRatingDisplay');

    if (drawerAvatar) drawerAvatar.textContent = initials;
    if (drawerDriverName) drawerDriverName.textContent = driverData.name || 'Socio Conductor';
    if (drawerVehicleInfo) drawerVehicleInfo.textContent = `${vehicleStr} • ${plate}`;
    if (drawerEmail) drawerEmail.textContent = driverData.email || auth.currentUser?.email || '-';
    if (drawerPhone) drawerPhone.textContent = driverData.phone || '-';
    if (drawerPlate) drawerPlate.textContent = plate;
    if (ratingEl) ratingEl.textContent = `${Number(driverData.rating || 5.0).toFixed(1)} ★`;

    elements.loginScreen.classList.add('hidden');
    elements.mainScreen.classList.remove('hidden');
    document.body.classList.add('uber-mode');

    // Inicializar mapa Uber a pantalla completa y sincronizar ganancias/estado
    setTimeout(() => {
        initDriverMap();
        updateAvailabilityUI(true);
        updateStats();
        loadDriverEarningsAndTrips();
        if (typeof lucide !== 'undefined') lucide.createIcons();
    }, 80);
}

// Event Listeners
function setupEventListeners() {
    elements.googleLoginBtn.addEventListener('click', async () => {
        try {
            await signInWithPopup(auth, googleProvider);
        } catch (error) {
            console.error("Error login:", error);
            alert("Error iniciando sesión con Google");
        }
    });

    elements.regLicense?.addEventListener('change', function (e) {
        const file = e.target.files[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = function (e) {
                elements.licensePreview.querySelector('img').src = e.target.result;
                elements.licensePreview.classList.remove('hidden');
                elements.licenseUpload.classList.add('hidden');
            };
            reader.readAsDataURL(file);
        }
    });

    elements.licensePreview?.querySelector('.btn-remove-file')?.addEventListener('click', () => {
        elements.regLicense.value = '';
        elements.licensePreview.classList.add('hidden');
        elements.licenseUpload.classList.remove('hidden');
    });

    elements.registrationForm.addEventListener('submit', handleRegistration);

    elements.checkStatusBtn?.addEventListener('click', () => {
        if (state.user) checkDriverStatus(state.user);
    });

    elements.toggleAvailability?.addEventListener('click', toggleAvailability);

    // Modal selectivo de documentos
    elements.btnCloseSelectiveModal?.addEventListener('click', closeSelectiveUploadModal);
    elements.selectiveUploadForm?.addEventListener('submit', handleSelectiveDocUpload);

    // Controles Uber Driver UI
    setupUberUIListeners();
}

// Subida selectiva de documentos requeridos (Fase 2)
async function handleSelectiveDocUpload(e) {
    e.preventDefault();
    if (!state.user) return;

    const submitBtn = elements.btnSubmitSelectiveDoc;
    const docType = elements.selDocType?.value || 'license';
    const file = elements.selDocFile?.files[0];
    const expiryDate = elements.selDocExpiry?.value || null;
    const notes = elements.selDocNotes?.value || '';

    if (!file) {
        alert('Por favor selecciona un archivo para subir.');
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Subiendo a Backblaze B2...';

    try {
        const token = await state.user.getIdToken();
        const uploadedUrl = await uploadDriverFile(file, docType, token);

        if (!uploadedUrl) {
            throw new Error('No se pudo obtener la URL del archivo subido.');
        }

        submitBtn.textContent = 'Actualizando expediente...';

        const updatePayload = {
            documents: {
                [docType]: {
                    type: docType,
                    url: uploadedUrl,
                    secureUrl: uploadedUrl,
                    expiryDate: expiryDate,
                    uploadedAt: new Date().toISOString()
                }
            },
            notes: notes || `Documento ${docType} actualizado por el conductor.`
        };

        const res = await fetch('/api/driver/documents', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(updatePayload)
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || 'Error en el servidor al actualizar documento.');
        }

        closeSelectiveUploadModal();
        elements.selectiveUploadForm.reset();
        alert('¡Documento enviado con éxito! Tu expediente ha pasado a revisión.');
        await checkDriverStatus(state.user);

    } catch (err) {
        console.error('Error en subida selectiva:', err);
        alert('Error al subir documento: ' + err.message);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Enviar Documento a Revisión';
    }
}

// Handle Registration con Fotos de Vehículo y Documentos
async function handleRegistration(e) {
    e.preventDefault();

    if (!validateCurrentRegStep()) {
        return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    const originalBtnHtml = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span>Subiendo información y fotos...</span>';

    try {
        const user = auth.currentUser;
        if (!user) throw new Error("No usuario autenticado");

        const token = await user.getIdToken();

        // 1. Subida de Documentos a Backblaze B2 vía API
        const licenseUrl = await uploadDriverFile(elements.regLicense?.files[0], 'license', token);
        const registrationUrl = await uploadDriverFile(elements.regRegistration?.files[0], 'registration', token);
        const insuranceUrl = await uploadDriverFile(elements.regInsurance?.files[0], 'insurance', token);
        const addressProofUrl = await uploadDriverFile(elements.regAddressProof?.files[0], 'address_proof', token);
        const identificationUrl = await uploadDriverFile(elements.regIdentification?.files[0], 'identification', token);

        // 2. Subida de Fotos de Inspección del Vehículo (4 ángulos)
        const vFrontUrl = await uploadDriverFile(elements.regVehFront?.files[0], 'vehicle_front', token);
        const vBackUrl = await uploadDriverFile(elements.regVehBack?.files[0], 'vehicle_back', token);
        const vSideUrl = await uploadDriverFile(elements.regVehSide?.files[0], 'vehicle_side', token);
        const vInteriorUrl = await uploadDriverFile(elements.regVehInterior?.files[0], 'vehicle_interior', token);

        // Recuperar registro existente para no sobreescribir archivos previos si no se cambiaron
        const existingSnap = await getDoc(doc(db, "drivers", user.uid));
        const existing = existingSnap.exists() ? existingSnap.data() : {};
        const existingDocs = existing.documents || {};
        const existingVehPhotos = (existing.vehicle && existing.vehicle.photos) || {};

        const driverData = {
            id: user.uid,
            driverId: user.uid,
            name: elements.regName.value,
            email: elements.regEmail.value,
            phone: elements.regPhone?.value || '',
            dob: elements.regDob?.value || existing.dob || '',
            address: elements.regAddress?.value || '',
            city: elements.regCity?.value || existing.city || '',
            state: elements.regState?.value || existing.state || 'NJ',
            zip: elements.regZip?.value || existing.zip || '',
            ssnItinMasked: elements.regSsn?.value || existing.ssnItinMasked || '***-**-****',
            vehicle: {
                brand: elements.regBrand?.value || '',
                model: elements.regModel?.value || '',
                year: elements.regYear?.value || '',
                color: elements.regColor?.value || '',
                plate: elements.regPlate?.value || '',
                plateState: elements.regPlateState?.value || 'NJ',
                vin: (elements.regVin?.value || existing.vehicle?.vin || '').toUpperCase(),
                vehicleType: elements.regVehType?.value || existing.vehicle?.vehicleType || 'Sedan',
                capacity: parseInt(elements.regVehCapacity?.value || '4', 10),
                doors: parseInt(elements.regVehDoors?.value || '4', 10),
                fuelType: elements.regVehFuelType?.value || existing.vehicle?.fuelType || 'Gasolina',
                photos: {
                    front: vFrontUrl || existingVehPhotos.front || '',
                    back: vBackUrl || existingVehPhotos.back || '',
                    side: vSideUrl || existingVehPhotos.side || '',
                    interior: vInteriorUrl || existingVehPhotos.interior || ''
                }
            },
            documents: {
                license: {
                    type: 'license',
                    url: licenseUrl || existingDocs.license?.url || existingDocs.licenseUrl || existingDocs.license || '',
                    secureUrl: licenseUrl || existingDocs.license?.url || existingDocs.licenseUrl || existingDocs.license || '',
                    expiryDate: elements.regLicenseExpiry?.value || existingDocs.license?.expiryDate || null,
                    uploadedAt: new Date().toISOString(),
                    status: 'pending'
                },
                licenseUrl: licenseUrl || existingDocs.licenseUrl || existingDocs.license?.url || existingDocs.license || '',
                license: licenseUrl || existingDocs.license || existingDocs.licenseUrl || '',
                registration: {
                    type: 'registration',
                    url: registrationUrl || existingDocs.registration?.url || existingDocs.registrationUrl || existingDocs.registration || '',
                    secureUrl: registrationUrl || existingDocs.registration?.url || existingDocs.registrationUrl || existingDocs.registration || '',
                    expiryDate: elements.regRegistrationExpiry?.value || existingDocs.registration?.expiryDate || null,
                    uploadedAt: new Date().toISOString(),
                    status: 'pending'
                },
                registrationUrl: registrationUrl || existingDocs.registrationUrl || existingDocs.registration?.url || existingDocs.registration || '',
                insurance: {
                    type: 'insurance',
                    url: insuranceUrl || existingDocs.insurance?.url || existingDocs.insuranceUrl || existingDocs.insurance || '',
                    secureUrl: insuranceUrl || existingDocs.insurance?.url || existingDocs.insuranceUrl || existingDocs.insurance || '',
                    expiryDate: elements.regInsuranceExpiry?.value || existingDocs.insurance?.expiryDate || null,
                    uploadedAt: new Date().toISOString(),
                    status: 'pending'
                },
                insuranceUrl: insuranceUrl || existingDocs.insuranceUrl || existingDocs.insurance?.url || existingDocs.insurance || '',
                address_proof: {
                    type: 'address_proof',
                    url: addressProofUrl || existingDocs.address_proof?.url || existingDocs.address_proof || '',
                    secureUrl: addressProofUrl || existingDocs.address_proof?.url || existingDocs.address_proof || '',
                    uploadedAt: new Date().toISOString(),
                    status: 'pending'
                },
                addressProofUrl: addressProofUrl || existingDocs.address_proof?.url || existingDocs.address_proof || '',
                identification: {
                    type: 'identification',
                    url: identificationUrl || existingDocs.identification?.url || existingDocs.identification || '',
                    secureUrl: identificationUrl || existingDocs.identification?.url || existingDocs.identification || '',
                    uploadedAt: new Date().toISOString(),
                    status: 'pending'
                },
                identificationUrl: identificationUrl || existingDocs.identification?.url || existingDocs.identification || ''
            },
            approvalStatus: 'pending',
            status: 'pending',
            available: false,
            isOnline: false,
            updatedAt: new Date().toISOString(),
            createdAt: existing.createdAt || new Date().toISOString(),
            rating: existing.rating || 5.0,
            ridesCompleted: existing.ridesCompleted || 0
        };

        await setDoc(doc(db, "drivers", user.uid), driverData, { merge: true });

        // Sincronizar también con el backend Node.js para que aparezca al instante en la Central
        try {
            await fetch('/api/driver/register', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(driverData)
            });
        } catch (syncErr) {
            console.warn('No se pudo sincronizar registro con backend REST:', syncErr);
        }

        showPendingView('pending', driverData);

    } catch (error) {
        console.error("Error registering:", error);
        alert("Error al registrar: " + error.message);
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnHtml;
        if (typeof lucide !== 'undefined') lucide.createIcons();
    }
}

// ============================================
// UBER DRIVER UI LISTENERS & MAPA EN TIEMPO REAL
// ============================================
function setupUberUIListeners() {
    // Botón circular azul "IR" (Conectarse)
    document.getElementById('btnGoOnline')?.addEventListener('click', () => {
        if (!state.available) toggleAvailability();
    });

    // Botón rojo "Desconectarse"
    document.getElementById('btnGoOffline')?.addEventListener('click', () => {
        if (state.available) toggleAvailability();
    });

    // Expandir / contraer bottom sheet
    const toggleSheetExpand = () => {
        const sheet = document.getElementById('uberBottomSheet');
        const icon = document.getElementById('sheetExpandIcon');
        if (!sheet) return;
        const expanded = sheet.classList.toggle('expanded');
        if (icon) {
            icon.setAttribute('data-lucide', expanded ? 'chevron-down' : 'chevron-up');
            if (typeof lucide !== 'undefined') lucide.createIcons();
        }
    };
    document.getElementById('btnSheetToggleExpand')?.addEventListener('click', toggleSheetExpand);
    document.getElementById('sheetHandleBar')?.addEventListener('click', toggleSheetExpand);
    document.getElementById('btnSheetPrefs')?.addEventListener('click', toggleSheetExpand);

    // Píldora superior de ganancias ($0.00)
    const earningsPopover = document.getElementById('earningsPopover');
    document.getElementById('earningsPill')?.addEventListener('click', () => {
        earningsPopover?.classList.toggle('hidden');
    });
    document.getElementById('btnCloseEarningsPopover')?.addEventListener('click', () => {
        earningsPopover?.classList.add('hidden');
    });

    // Centrar GPS real en el mapa
    document.getElementById('btnRecenterMap')?.addEventListener('click', () => {
        if (driverMap && state.hasRealGps && state.location) {
            driverMap.panTo(state.location);
            driverMap.setZoom(16);
        }
        requestRealDeviceLocation(true);
    });

    // Sonido on/off
    document.getElementById('btnToggleSound')?.addEventListener('click', () => {
        state.soundEnabled = !state.soundEnabled;
        const icon = document.getElementById('soundToggleIcon');
        if (icon) {
            icon.setAttribute('data-lucide', state.soundEnabled ? 'volume-2' : 'volume-x');
            if (typeof lucide !== 'undefined') lucide.createIcons();
        }
        showToast(state.soundEnabled ? 'Sonido activado' : 'Sonido silenciado', state.soundEnabled ? 'Recibirás alertas sonoras de viajes' : 'Alertas en silencio');
    });

    // Drawer lateral (Menú)
    const drawer = document.getElementById('uberDrawer');
    const drawerBackdrop = document.getElementById('uberDrawerBackdrop');
    const openDrawer = () => {
        drawer?.classList.add('open');
        drawerBackdrop?.classList.remove('hidden');
        loadDriverEarningsAndTrips();
    };
    const closeDrawer = () => {
        drawer?.classList.remove('open');
        drawerBackdrop?.classList.add('hidden');
    };
    document.getElementById('btnOpenDrawer')?.addEventListener('click', openDrawer);
    document.getElementById('btnCloseDrawer')?.addEventListener('click', closeDrawer);
    drawerBackdrop?.addEventListener('click', closeDrawer);

    // Pestañas del Drawer (Ganancias / Viajes / Cuenta)
    document.querySelectorAll('.drawer-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.dataset.dtab;
            document.querySelectorAll('.drawer-tab').forEach(t => t.classList.toggle('active', t === tab));
            document.getElementById('drawerPaneEarnings')?.classList.toggle('hidden', target !== 'earnings');
            document.getElementById('drawerPaneTrips')?.classList.toggle('hidden', target !== 'trips');
            document.getElementById('drawerPaneProfile')?.classList.toggle('hidden', target !== 'profile');
        });
    });

    // Cerrar sesión desde el Drawer
    document.getElementById('btnDriverLogout')?.addEventListener('click', async () => {
        if (state.available) {
            await toggleAvailability();
        }
        closeDrawer();
        try {
            await signOut(auth);
        } catch (err) {
            console.error('Error cerrando sesión:', err);
        }
    });

    // Modal de Seguridad / SOS
    const safetyModal = document.getElementById('safetyModal');
    document.getElementById('btnSafetyToolkit')?.addEventListener('click', () => {
        safetyModal?.classList.remove('hidden');
        if (typeof lucide !== 'undefined') lucide.createIcons();
    });
    document.getElementById('btnCloseSafetyModal')?.addEventListener('click', () => {
        safetyModal?.classList.add('hidden');
    });
    safetyModal?.addEventListener('click', (e) => {
        if (e.target === safetyModal) safetyModal.classList.add('hidden');
    });
    document.getElementById('btnShareLocation')?.addEventListener('click', async () => {
        const loc = state.location && state.location.lat !== 0
            ? `https://maps.google.com/?q=${state.location.lat},${state.location.lng}`
            : 'Ubicación GPS no disponible aún';
        try {
            await navigator.clipboard.writeText(loc);
            showToast('Ubicación copiada', 'Enlace GPS copiado al portapapeles');
        } catch {
            alert(`Tu ubicación actual:\n${loc}`);
        }
    });

    // Oferta entrante: Aceptar / Rechazar
    document.getElementById('btnAcceptOffer')?.addEventListener('click', () => {
        if (!state.activeOffer || !state.user) return;
        const rideId = state.activeOffer.id;
        socket.emit('ride:accept', { rideId, driverId: state.user.uid });
        clearOfferTimer();
    });

    const handleRejectOfferClick = () => {
        if (!state.activeOffer || !state.user) return;
        const rideId = state.activeOffer.id;
        socket.emit('ride:rejected', { rideId, driverId: state.user.uid, reason: 'driver_declined' });
        state.availableRides = state.availableRides.filter(r => r.id !== rideId);
        dismissRideOffer();
        showToast('Viaje rechazado', 'Buscando otra solicitud...');
        if (state.availableRides.length > 0 && state.available) {
            showRideOffer(state.availableRides[0]);
        }
    };
    document.getElementById('btnRejectOffer')?.addEventListener('click', handleRejectOfferClick);
    document.getElementById('btnRejectOfferBottom')?.addEventListener('click', handleRejectOfferClick);

    // Modal Finalizar Viaje (Confirmar cobro)
    const completeModal = document.getElementById('completeTripModal');
    const closeCompleteModal = () => completeModal?.classList.add('hidden');
    document.getElementById('btnCloseCompleteModal')?.addEventListener('click', closeCompleteModal);
    document.getElementById('btnCancelCompleteModal')?.addEventListener('click', closeCompleteModal);
    document.getElementById('btnConfirmCompleteTrip')?.addEventListener('click', () => {
        if (!state.currentRide) return;
        const fareInput = document.getElementById('inputCompleteFare');
        const fareVal = parseFloat(fareInput?.value || '0');
        if (isNaN(fareVal) || fareVal < 0) {
            alert('Ingresa un monto válido.');
            return;
        }
        const rideId = state.currentRide.id;
        socket.emit('ride:complete', { rideId, fare: fareVal });
        state.stats.todayRides += 1;
        state.stats.todayEarnings += fareVal;
        updateStats();
        clearWaitingTimer();
        clearMapRoute();
        state.currentRide = null;
        closeCompleteModal();
        renderCurrentRide();
        showToast('¡Viaje completado!', `Ganancia registrada: $${fareVal.toFixed(2)}`);
        loadDriverEarningsAndTrips();
    });
}

function initDriverMap() {
    const mapEl = document.getElementById('driverMap');
    if (!mapEl || typeof google === 'undefined' || !google.maps) return;

    const defaultCenter = (state.location && state.location.lat !== 0)
        ? state.location
        : { lat: 40.9168, lng: -74.1718 }; // Paterson, NJ default

    if (!driverMap) {
        driverMap = new google.maps.Map(mapEl, {
            center: defaultCenter,
            zoom: 15,
            disableDefaultUI: true,
            gestureHandling: 'greedy',
            clickableIcons: false,
            styles: [
                { featureType: 'poi.business', stylers: [{ visibility: 'simplified' }] },
                { featureType: 'transit', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] }
            ]
        });

        directionsService = new google.maps.DirectionsService();
        directionsRenderer = new google.maps.DirectionsRenderer({
            map: driverMap,
            suppressMarkers: true,
            polylineOptions: {
                strokeColor: '#111827',
                strokeWeight: 5,
                strokeOpacity: 0.9
            }
        });
    } else {
        google.maps.event.trigger(driverMap, 'resize');
        driverMap.setCenter(defaultCenter);
    }

    updateDriverMapMarker();
}

function updateDriverMapMarker() {
    if (!driverMap || typeof google === 'undefined' || !google.maps) return;
    const pos = (state.location && state.location.lat !== 0)
        ? state.location
        : driverMap.getCenter();

    const navIcon = {
        path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
        scale: 6.5,
        rotation: state.heading || 0,
        fillColor: '#111827',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2.5
    };

    if (!driverMarker) {
        driverMarker = new google.maps.Marker({
            position: pos,
            map: driverMap,
            icon: navIcon,
            zIndex: 100
        });
    } else {
        driverMarker.setPosition(pos);
        driverMarker.setIcon(navIcon);
    }
}

function clearMapRoute() {
    if (directionsRenderer) directionsRenderer.setDirections({ routes: [] });
    if (offerPickupMarker) { offerPickupMarker.setMap(null); offerPickupMarker = null; }
    if (offerDropoffMarker) { offerDropoffMarker.setMap(null); offerDropoffMarker = null; }
}

function drawRouteOnMap(origin, destination, waypoint = null) {
    if (!driverMap || !directionsService || !directionsRenderer || !origin || !destination) return;
    clearMapRoute();

    const req = {
        origin,
        destination,
        travelMode: google.maps.TravelMode.DRIVING
    };
    if (waypoint) {
        req.waypoints = [{ location: waypoint, stopover: true }];
    }

    directionsService.route(req, (result, status) => {
        if (status === 'OK' && result) {
            directionsRenderer.setDirections(result);
            const legs = result.routes[0]?.legs || [];
            const pickupLoc = waypoint ? legs[0]?.end_location : legs[0]?.start_location;
            const dropoffLoc = legs[legs.length - 1]?.end_location;

            if (pickupLoc) {
                offerPickupMarker = new google.maps.Marker({
                    position: pickupLoc,
                    map: driverMap,
                    icon: {
                        path: google.maps.SymbolPath.CIRCLE,
                        scale: 9,
                        fillColor: '#276ef1',
                        fillOpacity: 1,
                        strokeColor: '#ffffff',
                        strokeWeight: 3
                    }
                });
            }
            if (dropoffLoc) {
                offerDropoffMarker = new google.maps.Marker({
                    position: dropoffLoc,
                    map: driverMap,
                    icon: {
                        path: 'M -7,-7 L 7,-7 L 7,7 L -7,7 Z',
                        scale: 1,
                        fillColor: '#111827',
                        fillOpacity: 1,
                        strokeColor: '#ffffff',
                        strokeWeight: 2.5
                    }
                });
            }
        }
    });
}

async function loadDriverEarningsAndTrips() {
    if (!state.user) return;
    try {
        const token = await state.user.getIdToken();
        const headers = { 'Authorization': `Bearer ${token}` };

        const [earnRes, tripsRes] = await Promise.all([
            fetch(`/api/drivers/${state.user.uid}/earnings`, { headers }).catch(() => null),
            fetch(`/api/drivers/${state.user.uid}/trips`, { headers }).catch(() => null)
        ]);

        if (earnRes && earnRes.ok) {
            const earnData = await earnRes.json();
            const summary = earnData.summary || earnData;
            const todayEarn = Number(summary.todayEarnings ?? summary.todayNet ?? state.stats.todayEarnings ?? 0);
            const todayCount = Number(summary.todayTrips ?? summary.todayRides ?? state.stats.todayRides ?? 0);
            const totalEarn = Number(summary.totalEarnings ?? summary.totalNet ?? todayEarn);
            const totalCount = Number(summary.totalTrips ?? summary.totalRides ?? todayCount);

            state.stats.todayEarnings = Math.max(state.stats.todayEarnings, todayEarn);
            state.stats.todayRides = Math.max(state.stats.todayRides, todayCount);
            updateStats();

            const elTotalEarn = document.getElementById('drawerTotalEarnings');
            const elTotalTrips = document.getElementById('drawerTotalTrips');
            if (elTotalEarn) elTotalEarn.textContent = `$${totalEarn.toFixed(2)}`;
            if (elTotalTrips) elTotalTrips.textContent = totalCount;
        }

        if (tripsRes && tripsRes.ok) {
            const tripsData = await tripsRes.json();
            const list = Array.isArray(tripsData) ? tripsData : (tripsData.trips || []);
            const container = document.getElementById('drawerTripsList');
            if (container) {
                if (list.length === 0) {
                    container.innerHTML = '<p class="drawer-empty">Aún no tienes viajes registrados.</p>';
                } else {
                    container.innerHTML = list.slice(0, 20).map(t => {
                        const fare = Number(t.fare || t.estimatedFare || 0).toFixed(2);
                        const pickup = typeof t.pickup === 'string' ? t.pickup : (t.pickup?.address || 'Origen');
                        const dest = typeof t.destination === 'string' ? t.destination : (t.destination?.address || 'Destino');
                        return `
                            <div class="drawer-trip-item">
                                <div class="drawer-trip-top">
                                    <span>${escapeHtml(t.customerName || 'Pasajero')}</span>
                                    <span style="color:#16a34a;">$${fare}</span>
                                </div>
                                <div class="drawer-trip-addr">📍 ${escapeHtml(pickup)}</div>
                                <div class="drawer-trip-addr">🏁 ${escapeHtml(dest)}</div>
                            </div>
                        `;
                    }).join('');
                }
            }
        }
    } catch (err) {
        console.warn('Error cargando ganancias/viajes:', err);
    }
}

// ============================================
// SOCKET.IO EVENT LISTENERS
// ============================================
function setupSocketListeners() {
    socket.on('connect', () => {
        state.connected = true;
        updateConnectionStatus();

        // Iniciar siempre desconectado al conectar/recargar
        state.available = false;
        updateAvailabilityUI(true);

        if (state.user || auth.currentUser) {
            socket.emit('driver:availability', {
                driverId: state.user?.uid || auth.currentUser?.uid,
                available: false,
                location: state.location
            });
        }
    });

    socket.on('disconnect', () => {
        state.connected = false;
        updateConnectionStatus();
    });

    socket.on('ride:new', (ride) => {
        if (!state.available || state.currentRide) return;
        addAvailableRide(ride);
        playNotificationSound();
        vibratePhone();
        if (!state.activeOffer) {
            showRideOffer(ride);
        }
    });

    socket.on('ride:assigned', (ride) => {
        clearOfferTimer();
        dismissRideOffer();
        state.currentRide = ride;
        state.availableRides = state.availableRides.filter(r => r.id !== ride.id);
        renderAvailableRides();
        renderCurrentRide();
        playAcceptedSound();
        showToast('Viaje Confirmado', 'Dirígete al punto de recogida');
    });

    socket.on('ride:expired', (data) => {
        const expId = data?.rideId;
        if (expId) {
            state.availableRides = state.availableRides.filter(r => r.id !== expId);
            if (state.activeOffer && state.activeOffer.id === expId) {
                dismissRideOffer();
                showToast('Oferta expirada', 'La solicitud fue reasignada');
                if (state.availableRides.length > 0 && state.available) {
                    showRideOffer(state.availableRides[0]);
                }
            }
            renderAvailableRides();
        }
    });

    socket.on('ride:cancelled', (ride) => {
        const rideId = ride?.id || ride?.rideId;
        if (state.currentRide && state.currentRide.id === rideId) {
            clearWaitingTimer();
            clearMapRoute();
            state.currentRide = null;
            renderCurrentRide();
            showToast('Viaje Cancelado', 'El viaje ha sido cancelado');
        }
        if (state.activeOffer && state.activeOffer.id === rideId) {
            dismissRideOffer();
        }
        state.availableRides = state.availableRides.filter(r => r.id !== rideId);
        renderAvailableRides();
    });

    socket.on('ride:error', (data) => {
        showToast('Aviso', data.message || 'Error en la solicitud');
    });

    socket.on('driver:verification_restricted', (data) => {
        state.available = false;
        updateAvailabilityUI(true);
        alert(data.message || 'Tu cuenta está en estado de revisión y no puede recibir carreras hasta ser aprobada.');
    });

    socket.on('driver:status_updated', (data) => {
        if (state.user && (data.driverId === state.user.uid || data.id === state.user.uid)) {
            checkDriverStatus(state.user);
        }
    });
}

// ============================================
// CONEXIÓN ONLINE / OFFLINE (BOTÓN "IR")
// ============================================
async function toggleAvailability() {
    const isApproved = state.driver?.approvalStatus === 'approved' || state.driver?.status === 'approved';
    if (!state.user || !isApproved) {
        showToast('Cuenta en revisión', 'Tu cuenta debe estar aprobada para conectarte.');
        return;
    }

    const newStatus = !state.available;

    try {
        state.available = newStatus;
        updateAvailabilityUI(false);

        const userRef = doc(db, "drivers", state.user.uid);
        await updateDoc(userRef, {
            available: newStatus,
            isOnline: newStatus,
            location: state.location || { lat: 40.9168, lng: -74.1718 },
            lastSeen: new Date().toISOString()
        });

        socket.emit('driver:availability', {
            driverId: state.user.uid,
            available: newStatus,
            location: state.location || { lat: 40.9168, lng: -74.1718 }
        });

        if (!newStatus) {
            dismissRideOffer();
            state.availableRides = [];
            renderAvailableRides();
        }
    } catch (error) {
        console.error("Error updating availability:", error);
        state.available = !newStatus;
        updateAvailabilityUI(true);
        showToast('Error', 'No se pudo actualizar tu estado de conexión');
    }
}

function updateAvailabilityUI(silent = false) {
    const btnGoOnline = document.getElementById('btnGoOnline');
    const onlineScanBar = document.getElementById('onlineScanBar');
    const sheetStatusText = document.getElementById('sheetStatusText');
    const sheetStatusSubtext = document.getElementById('sheetStatusSubtext');
    const sheetOnlineActions = document.getElementById('sheetOnlineActions');
    const sheet = document.getElementById('uberBottomSheet');
    const floatingControls = document.getElementById('uberFloatingControls');

    if (state.available) {
        if (btnGoOnline) btnGoOnline.classList.add('hidden');
        if (onlineScanBar) onlineScanBar.classList.remove('hidden');
        if (sheetOnlineActions) sheetOnlineActions.classList.remove('hidden');
        if (sheetStatusText) {
            sheetStatusText.textContent = 'Tienes conexión';
            sheetStatusText.classList.add('online');
        }
        if (sheetStatusSubtext) {
            sheetStatusSubtext.textContent = 'Buscando viajes cercanos...';
        }
        if (floatingControls) floatingControls.style.bottom = '118px';
        if (!silent) showToast('Tienes conexión', 'Buscando solicitudes de viaje cercanas');
    } else {
        if (btnGoOnline) btnGoOnline.classList.remove('hidden');
        if (onlineScanBar) onlineScanBar.classList.add('hidden');
        if (sheetOnlineActions) sheetOnlineActions.classList.add('hidden');
        if (sheet) sheet.classList.remove('expanded');
        if (sheetStatusText) {
            sheetStatusText.textContent = 'Estás desconectado';
            sheetStatusText.classList.remove('online');
        }
        if (sheetStatusSubtext) {
            sheetStatusSubtext.textContent = 'Toca IR para comenzar a recibir viajes';
        }
        if (floatingControls) floatingControls.style.bottom = '112px';
        if (!silent) showToast('Desconectado', 'Ya no recibirás solicitudes de viaje');
    }

    // Actualizar también botón legacy si existe
    if (elements.toggleAvailability) {
        elements.toggleAvailability.classList.toggle('available', state.available);
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// ============================================
// GPS EN TIEMPO REAL DEL DISPOSITIVO
// ============================================
function applyRealPosition(position, centerAlways = false) {
    const isFirstFix = !state.hasRealGps;
    state.hasRealGps = true;
    state.gpsAccuracy = Math.round(position.coords.accuracy || 0);
    state.location = {
        lat: position.coords.latitude,
        lng: position.coords.longitude
    };
    if (typeof position.coords.heading === 'number' && !isNaN(position.coords.heading)) {
        state.heading = position.coords.heading;
    }
    updateDriverMapMarker();
    if (driverMap && (centerAlways || isFirstFix || (!state.activeOffer && !state.currentRide))) {
        driverMap.panTo(state.location);
        if (isFirstFix || centerAlways) driverMap.setZoom(16);
    }
    if (state.connected && (state.driver?.approvalStatus === 'approved' || state.driver?.status === 'approved')) {
        socket.emit('driver:location', {
            lat: state.location.lat,
            lng: state.location.lng,
            heading: state.heading || 0
        });
    }
}

function requestRealDeviceLocation(showFeedback = false) {
    if (!('geolocation' in navigator)) {
        if (showFeedback) showToast('GPS no disponible', 'Este navegador no soporta geolocalización');
        return;
    }

    const onErrorFallback = (err) => {
        console.warn('GPS alta precisión falló, intentando ubicación por red/Wi-Fi:', err.message);
        if (err.code === 1) {
            if (showFeedback) showToast('Permiso denegado', 'Activa el permiso de ubicación en tu navegador para ver tu posición real');
            return;
        }
        // Fallback rápido por Wi-Fi/red (ideal en PC/laptop)
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                applyRealPosition(pos, showFeedback);
                if (showFeedback) showToast('Ubicación actualizada', `GPS activo (±${Math.round(pos.coords.accuracy || 0)}m)`);
            },
            (err2) => {
                console.warn('Geolocalización no disponible:', err2.message);
                if (showFeedback) showToast('Sin señal GPS', 'No se pudo obtener la ubicación real del dispositivo');
            },
            { enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 }
        );
    };

    navigator.geolocation.getCurrentPosition(
        (pos) => {
            applyRealPosition(pos, showFeedback);
            if (showFeedback) showToast('Ubicación actualizada', `GPS real (±${Math.round(pos.coords.accuracy || 0)}m)`);
        },
        onErrorFallback,
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 10000 }
    );
}

function startLocationTracking() {
    if (!('geolocation' in navigator)) return;

    requestRealDeviceLocation(false);

    if (geoWatchId === null) {
        geoWatchId = navigator.geolocation.watchPosition(
            (pos) => applyRealPosition(pos, false),
            (err) => console.warn('watchPosition warning:', err.message),
            {
                enableHighAccuracy: false,
                maximumAge: 5000,
                timeout: 15000
            }
        );
    }

    setInterval(() => {
        if (state.connected && state.hasRealGps && state.location && (state.driver?.approvalStatus === 'approved' || state.driver?.status === 'approved')) {
            socket.emit('driver:location', {
                lat: state.location.lat,
                lng: state.location.lng,
                heading: state.heading || 0
            });
        }
    }, 6000);
}

// ============================================
// OFERTA ENTRANTE ESTILO UBER (15 SEGUNDOS + RUTA)
// ============================================
function addAvailableRide(ride) {
    if (state.availableRides.find(r => r.id === ride.id)) return;
    ride.receivedAt = Date.now();
    state.availableRides.unshift(ride);
    renderAvailableRides();
}

function clearOfferTimer() {
    if (offerTimerInterval) {
        clearInterval(offerTimerInterval);
        offerTimerInterval = null;
    }
}

function showRideOffer(ride) {
    if (!ride) return;
    state.activeOffer = ride;

    const offerCard = document.getElementById('rideOfferCard');
    const bottomSheet = document.getElementById('uberBottomSheet');
    const floatingControls = document.getElementById('uberFloatingControls');
    if (!offerCard) return;

    const pickupAddr = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || 'Punto de recogida');
    const dropoffAddr = typeof ride.destination === 'string' ? ride.destination : (ride.destination?.address || 'Destino');
    const fare = Number(ride.estimatedFare || ride.fare || ride.price || 12.00);
    const distKm = Number(ride.distanceKm || ride.distance || 0);
    const durMin = Number(ride.durationMin || ride.duration || 0);

    document.getElementById('offerFareAmount').textContent = `$${fare.toFixed(2)}`;
    document.getElementById('offerPassengerName').textContent = ride.customerName || 'Pasajero';
    document.getElementById('offerPassengerRating').textContent = Number(ride.customerRating || 4.95).toFixed(2);
    document.getElementById('offerPickupAddr').textContent = pickupAddr;
    document.getElementById('offerDropoffAddr').textContent = dropoffAddr;
    document.getElementById('offerPickupMeta').textContent = 'Recogida cercana';
    document.getElementById('offerDropoffMeta').textContent = (distKm > 0 || durMin > 0)
        ? `Viaje de ${durMin || Math.max(5, Math.round(distKm * 2.5))} min (${distKm ? distKm.toFixed(1) + ' km' : 'estimado'})`
        : 'Destino del viaje';

    // Dibujar ruta en el mapa (Conductor -> Recogida -> Destino)
    const origin = (state.location && state.location.lat !== 0) ? state.location : pickupAddr;
    if (origin !== pickupAddr) {
        drawRouteOnMap(origin, dropoffAddr, pickupAddr);
    } else {
        drawRouteOnMap(pickupAddr, dropoffAddr);
    }

    bottomSheet?.classList.add('hidden');
    floatingControls?.classList.add('hidden');
    offerCard.classList.remove('hidden');
    if (typeof lucide !== 'undefined') lucide.createIcons();

    // Cuenta regresiva visual de 15 segundos
    clearOfferTimer();
    const totalMs = 15000;
    const startMs = Date.now();
    const timerFill = document.getElementById('offerTimerFill');
    const countdownText = document.getElementById('offerCountdownText');

    offerTimerInterval = setInterval(() => {
        const elapsed = Date.now() - startMs;
        const remaining = Math.max(0, totalMs - elapsed);
        const pct = (remaining / totalMs) * 100;
        if (timerFill) timerFill.style.width = `${pct}%`;
        if (countdownText) countdownText.textContent = `${Math.ceil(remaining / 1000)}s`;

        if (remaining <= 0) {
            clearOfferTimer();
            const expiredId = state.activeOffer?.id;
            state.availableRides = state.availableRides.filter(r => r.id !== expiredId);
            dismissRideOffer();
            if (state.availableRides.length > 0 && state.available) {
                showRideOffer(state.availableRides[0]);
            }
        }
    }, 150);
}

function dismissRideOffer() {
    clearOfferTimer();
    state.activeOffer = null;
    clearMapRoute();

    document.getElementById('rideOfferCard')?.classList.add('hidden');
    if (!state.currentRide) {
        document.getElementById('uberBottomSheet')?.classList.remove('hidden');
        document.getElementById('uberFloatingControls')?.classList.remove('hidden');
    }
}

function renderAvailableRides() {
    if (!elements.availableRides) return;
    if (!state.available || state.availableRides.length === 0) {
        elements.availableRides.classList.add('hidden');
        elements.availableRides.innerHTML = '';
        return;
    }

    elements.availableRides.classList.remove('hidden');
    elements.availableRides.innerHTML = state.availableRides.map(ride => {
        const pickup = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || 'Origen');
        const fare = Number(ride.estimatedFare || ride.fare || 12).toFixed(2);
        return `
            <div class="uber-queue-item" data-open-offer="${ride.id}">
                <div>
                    <strong>${escapeHtml(pickup)}</strong>
                    <span>${escapeHtml(ride.customerName || 'Pasajero')} • Ver oferta</span>
                </div>
                <strong style="color:#16a34a;">$${fare}</strong>
            </div>
        `;
    }).join('');

    elements.availableRides.querySelectorAll('[data-open-offer]').forEach(el => {
        el.addEventListener('click', () => {
            const ride = state.availableRides.find(r => r.id === el.dataset.openOffer);
            if (ride) showRideOffer(ride);
        });
    });
}

// ============================================
// VIAJE ACTIVO ESTILO UBER (RECOGIDA -> ESPERA -> EN VIAJE -> COBRO)
// ============================================
function clearWaitingTimer() {
    if (waitingTimerInterval) {
        clearInterval(waitingTimerInterval);
        waitingTimerInterval = null;
    }
    arrivedAtTimestamp = null;
}

function startWaitingTimer() {
    clearWaitingTimer();
    arrivedAtTimestamp = Date.now();
    waitingTimerInterval = setInterval(() => {
        const el = document.getElementById('tripWaitTimerVal');
        if (!el || !arrivedAtTimestamp) return;
        const sec = Math.floor((Date.now() - arrivedAtTimestamp) / 1000);
        const m = String(Math.floor(sec / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        el.textContent = `${m}:${s}`;
    }, 1000);
}

function renderCurrentRide() {
    const navBanner = document.getElementById('uberNavBanner');
    const topBar = document.getElementById('uberTopBar');
    const bottomSheet = document.getElementById('uberBottomSheet');
    const floatingControls = document.getElementById('uberFloatingControls');

    if (!state.currentRide) {
        elements.currentRideSection?.classList.add('hidden');
        navBanner?.classList.add('hidden');
        topBar?.classList.remove('hidden');
        bottomSheet?.classList.remove('hidden');
        floatingControls?.classList.remove('hidden');
        clearWaitingTimer();
        clearMapRoute();
        return;
    }

    const ride = state.currentRide;
    const status = (ride.status || 'accepted').toLowerCase();
    const isArrived = status === 'arrived_at_pickup' || status === 'waiting_for_passenger';
    const isInProgress = status === 'in_progress' || status === 'picked_up';
    const pickupAddr = typeof ride.pickup === 'string' ? ride.pickup : (ride.pickup?.address || 'Punto de recogida');
    const dropoffAddr = typeof ride.destination === 'string' ? ride.destination : (ride.destination?.address || 'Destino');
    const fare = Number(ride.estimatedFare || ride.fare || 10);

    // Ocultar controles inactivos y mostrar banner de navegación superior
    topBar?.classList.add('hidden');
    bottomSheet?.classList.add('hidden');
    floatingControls?.classList.add('hidden');
    document.getElementById('rideOfferCard')?.classList.add('hidden');
    navBanner?.classList.remove('hidden');
    elements.currentRideSection?.classList.remove('hidden');

    const navStepEl = document.getElementById('navBannerStep');
    const navAddrEl = document.getElementById('navBannerAddr');
    const navGoBtn = document.getElementById('btnExternalNav');
    const targetAddr = isInProgress ? dropoffAddr : pickupAddr;

    if (navStepEl) navStepEl.textContent = isInProgress ? 'En viaje hacia destino' : (isArrived ? 'Esperando al pasajero' : 'Dirígete a recoger');
    if (navAddrEl) navAddrEl.textContent = targetAddr;
    if (navGoBtn) navGoBtn.href = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(targetAddr)}&travelmode=driving`;

    // Dibujar ruta en el mapa
    const driverOrigin = (state.location && state.location.lat !== 0) ? state.location : pickupAddr;
    if (isInProgress) {
        drawRouteOnMap(driverOrigin, dropoffAddr);
    } else {
        drawRouteOnMap(driverOrigin, pickupAddr);
    }

    // Botón principal según etapa
    let ctaHtml = '';
    if (!isArrived && !isInProgress) {
        ctaHtml = `<button type="button" class="trip-primary-cta arrived" id="btnTripArrived"><i data-lucide="map-pin"></i> Llegué al punto de recogida</button>`;
    } else if (isArrived && !isInProgress) {
        ctaHtml = `<button type="button" class="trip-primary-cta start" id="btnTripStart"><i data-lucide="play"></i> Iniciar Viaje</button>`;
    } else {
        ctaHtml = `<button type="button" class="trip-primary-cta complete" id="btnTripComplete"><i data-lucide="flag"></i> Finalizar Viaje</button>`;
    }

    elements.currentRideCard.innerHTML = `
        <div class="active-trip-header">
            <div class="active-trip-passenger">
                <div class="trip-pax-avatar">${escapeHtml(getInitials(ride.customerName || 'P'))}</div>
                <div class="trip-pax-info">
                    <strong>${escapeHtml(ride.customerName || 'Pasajero')}</strong>
                    <span>Tarifa est. $${fare.toFixed(2)} • ${escapeHtml(ride.customerPhone || 'Sin teléfono')}</span>
                </div>
            </div>
            <div class="active-trip-quick-btns">
                ${ride.customerPhone ? `<a href="tel:${escapeHtml(ride.customerPhone)}" class="trip-icon-action call" title="Llamar pasajero"><i data-lucide="phone"></i></a>` : ''}
                <button type="button" class="trip-icon-action cancel" id="btnTripCancel" title="Cancelar viaje"><i data-lucide="x"></i></button>
            </div>
        </div>

        <div class="trip-stage-bar">
            <div class="trip-stage-pill ${!isArrived && !isInProgress ? 'active' : 'done'}">1. En camino</div>
            <div class="trip-stage-pill ${isArrived ? 'active' : (isInProgress ? 'done' : '')}">2. En recogida</div>
            <div class="trip-stage-pill ${isInProgress ? 'active' : ''}">3. En viaje</div>
        </div>

        ${isArrived ? `
            <div class="trip-wait-banner">
                <span>⏱️ Tiempo de espera en recogida</span>
                <strong id="tripWaitTimerVal">00:00</strong>
            </div>
        ` : ''}

        <div class="offer-route-timeline" style="padding:8px 0; margin-bottom:12px;">
            <div class="timeline-row">
                <div class="timeline-marker pickup-dot"></div>
                <div class="timeline-content">
                    <strong>Recogida</strong>
                    <span>${escapeHtml(pickupAddr)}</span>
                </div>
            </div>
            <div class="timeline-connector" style="height:12px;"></div>
            <div class="timeline-row">
                <div class="timeline-marker dropoff-square"></div>
                <div class="timeline-content">
                    <strong>Destino</strong>
                    <span>${escapeHtml(dropoffAddr)}</span>
                </div>
            </div>
        </div>

        ${ctaHtml}
    `;

    // Wire botones del viaje activo
    document.getElementById('btnTripArrived')?.addEventListener('click', () => {
        socket.emit('ride:arrived_at_pickup', { rideId: ride.id });
        state.currentRide.status = 'arrived_at_pickup';
        renderCurrentRide();
        startWaitingTimer();
        showToast('En punto de recogida', 'Se notificó al pasajero que llegaste');
    });

    document.getElementById('btnTripStart')?.addEventListener('click', () => {
        clearWaitingTimer();
        socket.emit('ride:picked_up', { rideId: ride.id });
        socket.emit('ride:start', ride.id);
        state.currentRide.status = 'in_progress';
        renderCurrentRide();
        showToast('Viaje iniciado', 'Dirígete al destino del pasajero');
    });

    document.getElementById('btnTripComplete')?.addEventListener('click', () => {
        const fareInput = document.getElementById('inputCompleteFare');
        if (fareInput) fareInput.value = fare.toFixed(2);
        document.getElementById('completeTripModal')?.classList.remove('hidden');
        if (typeof lucide !== 'undefined') lucide.createIcons();
    });

    document.getElementById('btnTripCancel')?.addEventListener('click', () => {
        const reason = prompt('Motivo de cancelación:', 'Pasajero no se presentó');
        if (reason !== null) {
            socket.emit('ride:cancel', {
                rideId: ride.id,
                reason: reason.trim() || 'Cancelado por el conductor',
                cancelledBy: 'driver'
            });
            clearWaitingTimer();
            clearMapRoute();
            state.currentRide = null;
            renderCurrentRide();
            showToast('Viaje cancelado', 'Has vuelto a estar disponible');
        }
    });

    if (typeof lucide !== 'undefined') lucide.createIcons();
}

function updateStats() {
    const earningsStr = state.stats.todayEarnings.toFixed(2);
    if (elements.todayRides) elements.todayRides.textContent = state.stats.todayRides;
    if (elements.todayEarnings) elements.todayEarnings.textContent = `$${earningsStr}`;

    const pillVal = document.getElementById('pillEarningsValue');
    if (pillVal) pillVal.textContent = earningsStr;

    const drawerTodayEarn = document.getElementById('drawerTodayEarnings');
    const drawerTodayRides = document.getElementById('drawerTodayRides');
    if (drawerTodayEarn) drawerTodayEarn.textContent = `$${earningsStr}`;
    if (drawerTodayRides) drawerTodayRides.textContent = `${state.stats.todayRides} viajes completados hoy`;
}

function updateConnectionStatus() {
    const dot = elements.statusIndicator?.querySelector('.status-dot');
    if (state.connected) {
        if (elements.statusText) elements.statusText.textContent = 'Conectado';
        dot?.classList.add('connected');
    } else {
        if (elements.statusText) elements.statusText.textContent = 'Desconectado';
        dot?.classList.remove('connected');
    }

    const popDot = document.getElementById('popoverConnDot');
    const popText = document.getElementById('popoverConnText');
    if (popDot) popDot.classList.toggle('connected', state.connected);
    if (popText) popText.textContent = state.connected ? 'Conectado a TaxiPro Central' : 'Reconectando con servidor...';
}

function showToast(title, message) {
    if (!elements.toast) return;
    const toastTitle = elements.toast.querySelector('.toast-title');
    const toastMessage = elements.toast.querySelector('.toast-message');
    if (toastTitle) toastTitle.textContent = title;
    if (toastMessage) toastMessage.textContent = message;
    elements.toast.classList.remove('hidden');
    if (typeof lucide !== 'undefined') lucide.createIcons();
    setTimeout(() => elements.toast.classList.add('hidden'), 4000);
}

function playNotificationSound() {
    if (!state.soundEnabled) return;
    elements.rideNotification?.play().catch(() => {});
}
function playAcceptedSound() {
    if (!state.soundEnabled) return;
    elements.rideAccepted?.play().catch(() => {});
}
function vibratePhone() { if ('vibrate' in navigator) navigator.vibrate([200, 100, 200]); }
function getInitials(name) { return name ? name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) : 'D'; }
function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text || ''; return div.innerHTML; }

init();
