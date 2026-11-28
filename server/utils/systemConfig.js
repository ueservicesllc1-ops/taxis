/**
 * TaxiPro - Gestor Centralizado de Configuración Administrativa (Fase 4)
 * Administra y persiste los parámetros económicos y operativos del sistema en system_config.json.
 */

const path = require('path');
const fs = require('fs');

const CONFIG_FILE = path.join(__dirname, '../data/system_config.json');

const DEFAULT_SYSTEM_CONFIG = {
  fare: {
    baseFare: 3.00,
    pricePerKm: 1.40,
    pricePerMinute: 0.30,
    minimumFare: 8.00
  },
  waiting: {
    freeWaitingMinutes: 5,
    waitingPricePerMinute: 0.30
  },
  commission: {
    commissionRate: 35.00
  },
  tolls: [
    { id: 'toll_1', name: 'NJ Turnpike', amount: 5.50, active: true },
    { id: 'toll_2', name: 'Lincoln Tunnel', amount: 4.00, active: true },
    { id: 'toll_3', name: 'George Washington Bridge', amount: 6.00, active: true }
  ],
  operation: {
    offerTimeoutSeconds: 15,
    defaultLeadTimeMinutes: 15
  },
  updatedAt: new Date().toISOString(),
  updatedBy: 'system',
  version: 1
};

let currentConfig = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_CONFIG));

function round2(val) {
  const num = typeof val === 'number' ? val : parseFloat(val);
  if (isNaN(num)) return 0.00;
  return Number((Math.round((num + Number.EPSILON) * 100) / 100).toFixed(2));
}

function loadConfigFromDisk() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf8');
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === 'object') {
        currentConfig = {
          fare: { ...DEFAULT_SYSTEM_CONFIG.fare, ...(parsed.fare || {}) },
          waiting: { ...DEFAULT_SYSTEM_CONFIG.waiting, ...(parsed.waiting || {}) },
          commission: { ...DEFAULT_SYSTEM_CONFIG.commission, ...(parsed.commission || {}) },
          tolls: Array.isArray(parsed.tolls) ? parsed.tolls : DEFAULT_SYSTEM_CONFIG.tolls,
          operation: { ...DEFAULT_SYSTEM_CONFIG.operation, ...(parsed.operation || {}) },
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          updatedBy: parsed.updatedBy || 'system',
          version: typeof parsed.version === 'number' ? parsed.version : 1
        };
      }
    } else {
      saveConfigToDisk();
    }
  } catch (err) {
    currentConfig = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_CONFIG));
  }
}

function saveConfigToDisk() {
  try {
    const dir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(currentConfig, null, 2));
  } catch (err) {
    // Silencioso
  }
}

// Cargar inicialmente
loadConfigFromDisk();

function getConfig() {
  return JSON.parse(JSON.stringify(currentConfig));
}

function validateFareParams(fare) {
  if (!fare || typeof fare !== 'object') throw new Error('Parámetros de tarifa inválidos');
  const fields = ['baseFare', 'pricePerKm', 'pricePerMinute', 'minimumFare'];
  const validated = {};
  for (const f of fields) {
    if (fare[f] === undefined || fare[f] === null || fare[f] === '') {
      throw new Error(`El campo ${f} es requerido en tarifas`);
    }
    const val = Number(fare[f]);
    if (isNaN(val) || !isFinite(val) || val < 0) {
      throw new Error(`El campo ${f} debe ser un número válido mayor o igual a 0`);
    }
    validated[f] = round2(val);
  }
  return validated;
}

function validateWaitingParams(waiting) {
  if (!waiting || typeof waiting !== 'object') throw new Error('Parámetros de espera inválidos');
  if (waiting.freeWaitingMinutes === undefined || waiting.freeWaitingMinutes === null) {
    throw new Error('freeWaitingMinutes es requerido');
  }
  if (waiting.waitingPricePerMinute === undefined || waiting.waitingPricePerMinute === null) {
    throw new Error('waitingPricePerMinute es requerido');
  }
  const freeMins = Number(waiting.freeWaitingMinutes);
  const priceMin = Number(waiting.waitingPricePerMinute);
  if (isNaN(freeMins) || !isFinite(freeMins) || freeMins < 0) {
    throw new Error('Los minutos gratis de espera deben ser un número mayor o igual a 0');
  }
  if (isNaN(priceMin) || !isFinite(priceMin) || priceMin < 0) {
    throw new Error('El precio por minuto de espera debe ser un número mayor o igual a 0');
  }
  return {
    freeWaitingMinutes: Math.round(freeMins),
    waitingPricePerMinute: round2(priceMin)
  };
}

function validateCommissionParams(commission) {
  if (!commission || typeof commission !== 'object') throw new Error('Parámetros de comisión inválidos');
  if (commission.commissionRate === undefined || commission.commissionRate === null || commission.commissionRate === '') {
    throw new Error('commissionRate es requerido');
  }
  const rate = Number(commission.commissionRate);
  if (isNaN(rate) || !isFinite(rate) || rate < 0 || rate > 100) {
    throw new Error('El porcentaje de comisión debe ser un número entre 0 y 100');
  }
  return {
    commissionRate: round2(rate)
  };
}

function validateOperationParams(operation) {
  if (!operation || typeof operation !== 'object') return currentConfig.operation;
  const validated = { ...currentConfig.operation };
  if (operation.offerTimeoutSeconds !== undefined) {
    const s = Number(operation.offerTimeoutSeconds);
    if (!isNaN(s) && isFinite(s) && s >= 5 && s <= 120) {
      validated.offerTimeoutSeconds = Math.round(s);
    }
  }
  if (operation.defaultLeadTimeMinutes !== undefined) {
    const l = Number(operation.defaultLeadTimeMinutes);
    if (!isNaN(l) && isFinite(l) && l >= 5 && l <= 180) {
      validated.defaultLeadTimeMinutes = Math.round(l);
    }
  }
  return validated;
}

function updateConfig(newSections = {}, actorName = 'admin') {
  const previousState = getConfig();
  const newState = getConfig();

  if (newSections.fare) {
    newState.fare = validateFareParams(newSections.fare);
  }
  if (newSections.waiting) {
    newState.waiting = validateWaitingParams(newSections.waiting);
  }
  if (newSections.commission) {
    newState.commission = validateCommissionParams(newSections.commission);
  }
  if (newSections.operation) {
    newState.operation = validateOperationParams(newSections.operation);
  }

  newState.version = (previousState.version || 1) + 1;
  newState.updatedAt = new Date().toISOString();
  newState.updatedBy = actorName;

  currentConfig = newState;
  saveConfigToDisk();

  return {
    previousState,
    newState: getConfig()
  };
}

function resetToDefaults(actorName = 'admin') {
  const previousState = getConfig();
  const resetConfig = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_CONFIG));
  resetConfig.version = (previousState.version || 1) + 1;
  resetConfig.updatedAt = new Date().toISOString();
  resetConfig.updatedBy = actorName;

  currentConfig = resetConfig;
  saveConfigToDisk();

  return {
    previousState,
    newState: getConfig()
  };
}

// ----------------- Gestión de Peajes -----------------
function getTolls() {
  return [...currentConfig.tolls];
}

function createToll(tollData, actorName = 'admin') {
  if (!tollData || !tollData.name || typeof tollData.name !== 'string' || !tollData.name.trim()) {
    throw new Error('El nombre del peaje es requerido');
  }
  const amount = Number(tollData.amount);
  if (isNaN(amount) || !isFinite(amount) || amount < 0) {
    throw new Error('El monto del peaje debe ser un número mayor o igual a 0');
  }

  const previousState = getTolls();
  const newToll = {
    id: `toll_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name: tollData.name.trim(),
    amount: round2(amount),
    active: tollData.active !== undefined ? Boolean(tollData.active) : true
  };

  currentConfig.tolls.push(newToll);
  currentConfig.version = (currentConfig.version || 1) + 1;
  currentConfig.updatedAt = new Date().toISOString();
  currentConfig.updatedBy = actorName;
  saveConfigToDisk();

  return {
    newToll,
    previousState,
    newState: getTolls()
  };
}

function updateToll(id, updates = {}, actorName = 'admin') {
  const index = currentConfig.tolls.findIndex(t => t.id === id);
  if (index === -1) throw new Error('Peaje no encontrado');

  const previousToll = { ...currentConfig.tolls[index] };
  if (updates.name !== undefined) {
    if (typeof updates.name !== 'string' || !updates.name.trim()) {
      throw new Error('El nombre del peaje no puede estar vacío');
    }
    currentConfig.tolls[index].name = updates.name.trim();
  }
  if (updates.amount !== undefined) {
    const amount = Number(updates.amount);
    if (isNaN(amount) || !isFinite(amount) || amount < 0) {
      throw new Error('El monto del peaje debe ser un número mayor o igual a 0');
    }
    currentConfig.tolls[index].amount = round2(amount);
  }
  if (updates.active !== undefined) {
    currentConfig.tolls[index].active = Boolean(updates.active);
  }

  currentConfig.version = (currentConfig.version || 1) + 1;
  currentConfig.updatedAt = new Date().toISOString();
  currentConfig.updatedBy = actorName;
  saveConfigToDisk();

  return {
    previousToll,
    updatedToll: { ...currentConfig.tolls[index] }
  };
}

function deleteToll(id, actorName = 'admin') {
  const index = currentConfig.tolls.findIndex(t => t.id === id);
  if (index === -1) throw new Error('Peaje no encontrado');

  const deletedToll = currentConfig.tolls.splice(index, 1)[0];
  currentConfig.version = (currentConfig.version || 1) + 1;
  currentConfig.updatedAt = new Date().toISOString();
  currentConfig.updatedBy = actorName;
  saveConfigToDisk();

  return { deletedToll };
}

module.exports = {
  DEFAULT_SYSTEM_CONFIG,
  loadConfigFromDisk,
  getConfig,
  updateConfig,
  resetToDefaults,
  getTolls,
  createToll,
  updateToll,
  deleteToll,
  validateFareParams,
  validateWaitingParams,
  validateCommissionParams
};
