/**
 * TaxiPro - Motor Central de Comisión de Plataforma y Ganancias del Conductor (Fase 2)
 * Fuente única autoritativa en backend para el cálculo de comisiones.
 */

const path = require('path');
const fs = require('fs');
const { round2 } = require('./fareEngine');

const CONFIG_FILE = path.join(__dirname, '../data/system_config.json');

const DEFAULT_COMMISSION_CONFIG = {
  commissionRate: 35.00 // Representa 35% de comisión oficial de TaxiPro
};

let currentConfig = { ...DEFAULT_COMMISSION_CONFIG };

/**
 * Carga la configuración persistida si existe en disco.
 */
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf8');
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed.commissionRate === 'number' && parsed.commissionRate >= 0 && parsed.commissionRate <= 100) {
        currentConfig.commissionRate = round2(parsed.commissionRate);
      }
    }
  } catch (e) {
    // Fallback a DEFAULT_COMMISSION_CONFIG
  }
}
loadConfig();

const systemConfig = require('./systemConfig');

/**
 * Retorna una copia de la configuración actual de comisiones.
 * @returns {{ commissionRate: number }}
 */
function getCommissionConfig() {
  try {
    const active = systemConfig.getConfig();
    if (active && active.commission && typeof active.commission.commissionRate === 'number') {
      return { commissionRate: active.commission.commissionRate };
    }
  } catch (e) {}
  return { ...currentConfig };
}

/**
 * Valida de forma estricta un valor de porcentaje de comisión.
 * Debe ser un número finito entre 0 y 100.
 * @param {number|string} rate
 * @returns {number}
 * @throws {Error} si el valor no es válido o está fuera del rango [0, 100]
 */
function validateCommissionRate(rate) {
  if (rate === null || rate === undefined) {
    throw new Error('El porcentaje de comisión es requerido y no puede ser nulo');
  }
  if (typeof rate === 'string' && rate.trim() === '') {
    throw new Error('El porcentaje de comisión no puede estar vacío');
  }
  const num = typeof rate === 'number' ? rate : Number(rate);
  if (isNaN(num) || !isFinite(num)) {
    throw new Error('El porcentaje de comisión debe ser un número válido y finito');
  }
  if (num < 0 || num > 100) {
    throw new Error(`El porcentaje de comisión debe estar entre 0 y 100. Recibido: ${num}`);
  }
  return round2(num);
}

/**
 * Actualiza la configuración de comisiones en memoria y en disco.
 * @param {Object} newConfig
 * @param {number} [newConfig.commissionRate]
 * @returns {{ commissionRate: number }}
 */
function setCommissionConfig(newConfig = {}) {
  if (newConfig.commissionRate !== undefined) {
    const validatedRate = validateCommissionRate(newConfig.commissionRate);
    currentConfig.commissionRate = validatedRate;
    try {
      systemConfig.updateConfig({ commission: { commissionRate: validatedRate } });
    } catch (e) {
      // Fallback local
      const dir = path.dirname(CONFIG_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(currentConfig, null, 2));
    }
  }
  return getCommissionConfig();
}

/**
 * Calcula de forma autoritativa la comisión de la plataforma y la ganancia neta del conductor.
 * 
 * Fórmula:
 * platformFee = fare * (commissionRate / 100)
 * driverEarnings = fare - platformFee
 * 
 * @param {Object} options
 * @param {number|string} options.fare - Tarifa total autorizada del viaje
 * @param {number|string} [options.commissionRate] - Porcentaje opcional (0 a 100). Default: configuración actual (35%)
 * @returns {{
 *   fare: number,
 *   commissionRate: number,
 *   platformFee: number,
 *   driverEarnings: number
 * }}
 */
function calculateCommission(options = {}) {
  const rawFare = options.fare !== undefined ? options.fare : (options.finalFare !== undefined ? options.finalFare : 0);
  const fare = round2(Math.max(0, typeof rawFare === 'number' ? rawFare : parseFloat(rawFare) || 0));

  let commissionRate;
  if (options.commissionRate !== undefined && options.commissionRate !== null) {
    commissionRate = validateCommissionRate(options.commissionRate);
  } else {
    commissionRate = getCommissionConfig().commissionRate;
  }

  const platformFee = round2(fare * (commissionRate / 100));
  const driverEarnings = round2(fare - platformFee);

  return {
    fare,
    commissionRate,
    platformFee,
    driverEarnings
  };
}

module.exports = {
  DEFAULT_COMMISSION_CONFIG,
  getCommissionConfig,
  setCommissionConfig,
  validateCommissionRate,
  calculateCommission
};
