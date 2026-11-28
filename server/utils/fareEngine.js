/**
 * TaxiPro - Motor Central de Tarifas (Fase 1 + Fase 3)
 * Fuente única autoritativa para el cálculo y cotización de tarifas en backend.
 * Incluye: tarifa base, kilometraje, tiempo de viaje, tiempo de espera y peajes.
 */

const DEFAULT_FARE_CONFIG = {
  baseFare: 3.00,
  pricePerKm: 1.40,
  pricePerMinute: 0.30,
  minimumFare: 8.00,
  freeWaitingMinutes: 5,        // 5 minutos de cortesía inicial
  waitingPricePerMinute: 0.30   // $0.30 por minuto posterior
};

const systemConfig = require('./systemConfig');

/**
 * Normaliza un valor numérico a exactamente 2 decimales sin errores de coma flotante.
 * @param {number|string} val 
 * @returns {number}
 */
function round2(val) {
  const num = typeof val === 'number' ? val : parseFloat(val);
  if (isNaN(num)) return 0.00;
  return Number((Math.round((num + Number.EPSILON) * 100) / 100).toFixed(2));
}

/**
 * Retorna la configuración activa de tarifas y tiempos de espera.
 */
function getFareConfig() {
  try {
    const active = systemConfig.getConfig();
    return {
      ...(active.fare || DEFAULT_FARE_CONFIG),
      ...(active.waiting || DEFAULT_FARE_CONFIG)
    };
  } catch (e) {
    return { ...DEFAULT_FARE_CONFIG };
  }
}

/**
 * Valida y calcula peajes de forma estricta.
 * @param {Array|number|null|undefined} tollsInput 
 * @returns {{ tolls: Array, tollCount: number, tollCharge: number }}
 * @throws {Error} si algún peaje es inválido, negativo, NaN o infinito
 */
function validateAndCalculateTolls(tollsInput) {
  if (tollsInput === null || tollsInput === undefined) {
    return { tolls: [], tollCount: 0, tollCharge: 0.00 };
  }

  // Si se envió un número único como peaje directo
  if (typeof tollsInput === 'number' || (typeof tollsInput === 'string' && tollsInput.trim() !== '' && !isNaN(Number(tollsInput)))) {
    const amount = Number(tollsInput);
    if (isNaN(amount) || !isFinite(amount) || amount < 0) {
      throw new Error(`Monto de peaje inválido. Debe ser un número mayor o igual a 0. Recibido: ${tollsInput}`);
    }
    const rounded = round2(amount);
    return {
      tolls: [{ amount: rounded, description: 'Peaje' }],
      tollCount: 1,
      tollCharge: rounded
    };
  }

  if (!Array.isArray(tollsInput)) {
    throw new Error('El campo tolls debe ser un arreglo de peajes o un monto numérico válido');
  }

  let totalTolls = 0.00;
  const validatedTolls = [];

  for (let i = 0; i < tollsInput.length; i++) {
    const item = tollsInput[i];
    let amount;
    let description = `Peaje ${i + 1}`;

    if (item === null || item === undefined) {
      throw new Error(`Peaje en posición ${i} es nulo o indefinido`);
    }

    if (typeof item === 'number') {
      amount = item;
    } else if (typeof item === 'object') {
      if (item.amount === undefined || item.amount === null) {
        throw new Error(`El peaje en posición ${i} requiere una propiedad "amount"`);
      }
      amount = typeof item.amount === 'number' ? item.amount : Number(item.amount);
      if (item.description && typeof item.description === 'string') {
        description = item.description.trim();
      }
    } else if (typeof item === 'string' && item.trim() !== '' && !isNaN(Number(item))) {
      amount = Number(item);
    } else {
      throw new Error(`Formato de peaje no válido en la posición ${i}`);
    }

    if (isNaN(amount) || !isFinite(amount) || amount < 0) {
      throw new Error(`Monto de peaje inválido en posición ${i}. Debe ser un número finito mayor o igual a 0. Recibido: ${amount}`);
    }

    const roundedAmount = round2(amount);
    totalTolls = round2(totalTolls + roundedAmount);
    validatedTolls.push({
      amount: roundedAmount,
      description
    });
  }

  return {
    tolls: validatedTolls,
    tollCount: validatedTolls.length,
    tollCharge: totalTolls
  };
}

/**
 * Calcula el desglose autoritativo de tarifa incluyendo tiempo de espera y peajes.
 * 
 * Fórmula:
 * subtotal = baseFare + distanceCharge + durationCharge + waitingCharge + tollCharge
 * finalFare = MAX(minimumFare, subtotal)
 * 
 * @param {Object} options
 * @param {number|string} [options.distanceKm] - Distancia en kilómetros
 * @param {number|string} [options.durationMinutes] - Duración en minutos
 * @param {number|string} [options.waitingMinutes] - Minutos totales de espera
 * @param {number} [options.freeWaitingMinutes] - Minutos de cortesía (default: 5)
 * @param {number} [options.waitingPricePerMinute] - Precio por min de espera (default: 0.30)
 * @param {Array|number} [options.tolls] - Arreglo de peajes o toll único
 * @param {number} [options.baseFare] - Tarifa base opcional (default 3.00)
 * @param {number} [options.pricePerKm] - Precio por km opcional (default 1.40)
 * @param {number} [options.pricePerMinute] - Precio por minuto opcional (default 0.30)
 * @param {number} [options.minimumFare] - Tarifa mínima oficial (default 8.00)
 * @returns {Object} Desglose completo y tarifa final autoritativa
 */
function calculateFare(options = {}) {
  const activeCfg = getFareConfig();
  const baseFare = round2(options.baseFare !== undefined ? options.baseFare : activeCfg.baseFare);
  const pricePerKm = round2(options.pricePerKm !== undefined ? options.pricePerKm : activeCfg.pricePerKm);
  const pricePerMinute = round2(options.pricePerMinute !== undefined ? options.pricePerMinute : activeCfg.pricePerMinute);
  const minimumFare = round2(options.minimumFare !== undefined ? options.minimumFare : activeCfg.minimumFare);

  const rawDist = options.distanceKm !== undefined ? options.distanceKm : (options.distance !== undefined ? options.distance : 0);
  const rawDur = options.durationMinutes !== undefined ? options.durationMinutes : (options.duration !== undefined ? options.duration : 0);

  const parsedDist = typeof rawDist === 'number' ? rawDist : parseFloat(String(rawDist).replace(/[^0-9.]/g, '')) || 0;
  const parsedDur = typeof rawDur === 'number' ? rawDur : parseFloat(String(rawDur).replace(/[^0-9.]/g, '')) || 0;

  const distanceKm = round2(Math.max(0, parsedDist));
  const durationMinutes = round2(Math.max(0, parsedDur));

  const distanceCharge = round2(distanceKm * pricePerKm);
  const durationCharge = round2(durationMinutes * pricePerMinute);

  // 1. TIEMPO DE ESPERA (FASE 3)
  const rawWaiting = options.waitingMinutes !== undefined ? options.waitingMinutes : 0;
  const parsedWaiting = typeof rawWaiting === 'number' ? rawWaiting : (parseFloat(String(rawWaiting).replace(/[^0-9.]/g, '')) || 0);
  const waitingMinutes = round2(Math.max(0, isNaN(parsedWaiting) ? 0 : parsedWaiting));

  const freeWaitingMinutes = options.freeWaitingMinutes !== undefined ? Number(options.freeWaitingMinutes) : activeCfg.freeWaitingMinutes;
  const waitingPricePerMinute = round2(options.waitingPricePerMinute !== undefined ? options.waitingPricePerMinute : activeCfg.waitingPricePerMinute);

  const chargedWaitingMinutes = round2(Math.max(0, waitingMinutes - freeWaitingMinutes));
  const waitingCharge = round2(chargedWaitingMinutes * waitingPricePerMinute);

  // 2. PEAJES (FASE 3)
  const tollData = validateAndCalculateTolls(options.tolls !== undefined ? options.tolls : (options.tollCharge !== undefined ? options.tollCharge : []));
  const tolls = tollData.tolls;
  const tollCount = tollData.tollCount;
  const tollCharge = tollData.tollCharge;

  // 3. SUBTOTAL Y TARIFA FINAL
  const subtotal = round2(baseFare + distanceCharge + durationCharge + waitingCharge + tollCharge);
  const finalFare = round2(Math.max(minimumFare, subtotal));
  const minimumApplied = (finalFare === minimumFare && subtotal < minimumFare);
  const calculatedFare = finalFare;

  return {
    baseFare,
    distanceKm,
    distanceCharge,
    durationMinutes,
    durationCharge,
    minimumFare,

    waitingMinutes,
    freeWaitingMinutes,
    chargedWaitingMinutes,
    waitingPricePerMinute,
    waitingCharge,

    tolls,
    tollCount,
    tollCharge,

    subtotal,
    minimumApplied,
    calculatedFare,
    finalFare
  };
}

module.exports = {
  DEFAULT_FARE_CONFIG,
  round2,
  getFareConfig,
  validateAndCalculateTolls,
  calculateFare
};
