/**
 * TaxiPro - Motor Central de Reportes, Estadísticas y Exportación (Fase 5)
 * Proporciona filtrado autoritativo de viajes por fecha/estado/conductor/cliente,
 * agregaciones financieras y operativas, y exportación a CSV, Excel y PDF.
 */

const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

/**
 * Normaliza valores numéricos a exactamente 2 decimales sin errores de coma flotante.
 */
function round2(val) {
  const num = typeof val === 'number' ? val : parseFloat(val);
  if (isNaN(num) || !isFinite(num)) return 0.00;
  return Number((Math.round((num + Number.EPSILON) * 100) / 100).toFixed(2));
}

/**
 * Parsea montos monetarios que pueden venir como números o strings con formato (ej. "$22.50").
 */
function parseMoney(val) {
  if (val === null || val === undefined) return 0.00;
  if (typeof val === 'number') {
    return (isNaN(val) || !isFinite(val)) ? 0.00 : round2(val);
  }
  if (typeof val === 'string') {
    const cleaned = parseFloat(val.replace(/[^0-9.-]/g, ''));
    return (isNaN(cleaned) || !isFinite(cleaned)) ? 0.00 : round2(cleaned);
  }
  return 0.00;
}

/**
 * Parsea fechas de forma segura retornando un Date válido o null.
 */
function parseDateSafe(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = new Date(`${trimmed}T00:00:00`);
      return isNaN(d.getTime()) ? null : d;
    }
  }
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Calcula los límites de rango de fecha para presets y rangos personalizados.
 * Garantiza que la fecha final sea 100% INCLUSIVA (hasta 23:59:59.999).
 */
function getDateRange(preset = 'today', customStart = null, customEnd = null) {
  const now = new Date();

  // Helper para crear fecha al inicio del día (00:00:00.000)
  const startOfDay = (d) => {
    const res = new Date(d);
    res.setHours(0, 0, 0, 0);
    return res;
  };

  // Helper para crear fecha al final del día (23:59:59.999) - INCLUSIVO
  const endOfDay = (d) => {
    const res = new Date(d);
    res.setHours(23, 59, 59, 999);
    return res;
  };

  let start = null;
  let end = null;
  let label = '';

  switch (preset) {
    case 'today': {
      start = startOfDay(now);
      end = endOfDay(now);
      label = 'Hoy';
      break;
    }
    case 'yesterday': {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      start = startOfDay(y);
      end = endOfDay(y);
      label = 'Ayer';
      break;
    }
    case 'this_week': {
      // Semana de lunes a domingo
      const current = new Date(now);
      const day = current.getDay(); // 0 es domingo
      const diffToMonday = (day === 0 ? -6 : 1) - day;
      const monday = new Date(current);
      monday.setDate(current.getDate() + diffToMonday);
      start = startOfDay(monday);
      end = endOfDay(now);
      label = 'Esta Semana';
      break;
    }
    case 'last_week': {
      const current = new Date(now);
      const day = current.getDay();
      const diffToMonday = (day === 0 ? -6 : 1) - day;
      const prevMonday = new Date(current);
      prevMonday.setDate(current.getDate() + diffToMonday - 7);
      const prevSunday = new Date(prevMonday);
      prevSunday.setDate(prevMonday.getDate() + 6);
      start = startOfDay(prevMonday);
      end = endOfDay(prevSunday);
      label = 'Semana Anterior';
      break;
    }
    case 'this_month': {
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      end = endOfDay(now);
      label = 'Este Mes';
      break;
    }
    case 'last_month': {
      start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
      label = 'Mes Anterior';
      break;
    }
    case 'custom': {
      if (customStart) {
        const s = parseDateSafe(customStart);
        if (s) {
          // Si el string no incluye hora, empezar a las 00:00:00
          if (typeof customStart === 'string' && customStart.length <= 10) {
            start = startOfDay(s);
          } else {
            start = s;
          }
        }
      }
      if (customEnd) {
        const e = parseDateSafe(customEnd);
        if (e) {
          // Si es fecha plana (YYYY-MM-DD), fijar fin de día (23:59:59.999) para que sea INCLUSIVO
          if (typeof customEnd === 'string' && customEnd.length <= 10) {
            end = endOfDay(e);
          } else {
            end = e;
          }
        }
      }
      label = 'Rango Personalizado';
      break;
    }
    case 'all':
    default: {
      start = null;
      end = null;
      label = 'Histórico Completo';
      break;
    }
  }

  return {
    start,
    end,
    startDate: start,
    endDate: end,
    label,
    preset
  };
}

/**
 * Obtiene la fecha efectiva de un viaje para filtrado y reportes.
 * Prioriza completedAt para viajes completados; createdAt como fallback.
 */
function getRideEffectiveDate(ride) {
  if (!ride) return null;
  if (ride.status === 'completed' && ride.completedAt) {
    return parseDateSafe(ride.completedAt) || parseDateSafe(ride.createdAt);
  }
  return parseDateSafe(ride.createdAt) || parseDateSafe(ride.completedAt);
}

/**
 * Filtra una colección de viajes aplicando filtros de fecha, estado, conductor, método de pago y búsqueda.
 */
function filterRides(allRides = [], options = {}) {
  if (!Array.isArray(allRides)) return [];
  const {
    preset = null,
    startDate = null,
    endDate = null,
    status = 'all',
    driverId = null,
    paymentMethod = 'all',
    search = ''
  } = options;

  let rangeStart = null;
  let rangeEnd = null;

  if (startDate || endDate) {
    rangeStart = startDate instanceof Date ? startDate : parseDateSafe(startDate);
    rangeEnd = endDate instanceof Date ? endDate : parseDateSafe(endDate);
  } else if (preset) {
    const range = getDateRange(preset, startDate, endDate);
    rangeStart = range.start;
    rangeEnd = range.end;
  }

  const q = (search || '').toLowerCase().trim();

  return allRides.filter(ride => {
    if (!ride || typeof ride !== 'object') return false;

    // 1. Filtro de fecha (solo si se especificó rango o preset)
    if (rangeStart || rangeEnd) {
      const rideDate = getRideEffectiveDate(ride);
      if (rangeStart && (!rideDate || rideDate < rangeStart)) {
        return false;
      }
      if (rangeEnd && (!rideDate || rideDate > rangeEnd)) {
        return false;
      }
    }

    // 2. Filtro de estado
    if (status && status !== 'all') {
      const rStatus = String(ride.status || '').toLowerCase();
      if (status === 'in_progress') {
        const inProgressStatuses = ['assigned', 'arrived', 'in_progress', 'pending', 'scheduled'];
        if (!inProgressStatuses.includes(rStatus)) return false;
      } else if (rStatus !== status.toLowerCase()) {
        return false;
      }
    }

    // 3. Filtro de conductor
    if (driverId && driverId !== 'all') {
      const dId = String(driverId);
      const matchesDriver =
        ride.driverId === dId ||
        ride.assignedDriverId === dId ||
        ride.driverSnapshot?.id === dId ||
        ride.assignedDriver?.id === dId ||
        (ride.driver && (ride.driver.id === dId || ride.driver.driverId === dId));
      if (!matchesDriver) return false;
    }

    // 4. Filtro de método de pago
    if (paymentMethod && paymentMethod !== 'all') {
      const pm = String(ride.paymentMethod || 'cash').toLowerCase();
      if (pm !== paymentMethod.toLowerCase()) return false;
    }

    // 5. Búsqueda por texto multi-criterio
    if (q) {
      const idStr = String(ride.id || '').toLowerCase();
      const clientName = String(ride.customerName || ride.customer?.name || '').toLowerCase();
      const clientPhone = String(ride.customerPhone || ride.customer?.phone || '').toLowerCase();
      const driverName = String(ride.driverSnapshot?.name || ride.assignedDriver?.name || ride.driverName || ride.driver?.name || '').toLowerCase();
      const pickup = String(typeof ride.pickup === 'string' ? ride.pickup : ride.pickup?.address || '').toLowerCase();
      const dest = String(typeof ride.destination === 'string' ? ride.destination : ride.destination?.address || '').toLowerCase();

      const matches =
        idStr.includes(q) ||
        clientName.includes(q) ||
        clientPhone.includes(q) ||
        driverName.includes(q) ||
        pickup.includes(q) ||
        dest.includes(q);

      if (!matches) return false;
    }

    return true;
  });
}

/**
 * Calcula el resumen ejecutivo / dashboard de una lista de viajes filtrados.
 */
function computeSummary(rides = [], dateRange = null) {
  let totalRides = 0;
  let completedRides = 0;
  let cancelledRides = 0;
  let inProgressRides = 0;

  let grossFares = 0.00;
  let platformFeeTotal = 0.00;
  let driverEarningsTotal = 0.00;
  let tollsTotal = 0.00;
  let waitingChargesTotal = 0.00;
  let totalWaitingMinutes = 0;
  let totalDistanceKm = 0.00;
  let totalDurationMinutes = 0.00;

  let baseFareSum = 0.00;
  let distanceTimeFareSum = 0.00;

  const inProgressStatuses = ['assigned', 'arrived', 'in_progress', 'pending', 'scheduled'];

  for (const r of rides) {
    if (!r || typeof r !== 'object') continue;
    totalRides++;

    const status = String(r.status || '').toLowerCase();

    if (status === 'completed') {
      completedRides++;

      // Tarifa autoritativa histórica del viaje
      const fare = parseMoney(r.fare !== undefined ? r.fare : (r.calculatedFare || 0));
      grossFares = round2(grossFares + fare);

      // Comisión y Ganancia histórica
      let fee = 0;
      let earn = 0;
      if (r.platformFee !== undefined && r.platformFee !== null) {
        fee = parseMoney(r.platformFee);
      } else if (r.driverSnapshot?.platformFee !== undefined) {
        fee = parseMoney(r.driverSnapshot.platformFee);
      }

      if (r.driverEarnings !== undefined && r.driverEarnings !== null) {
        earn = parseMoney(r.driverEarnings);
      } else if (r.driverSnapshot?.driverEarnings !== undefined) {
        earn = parseMoney(r.driverSnapshot.driverEarnings);
      }

      platformFeeTotal = round2(platformFeeTotal + fee);
      driverEarningsTotal = round2(driverEarningsTotal + earn);

      // Peajes históricos (Fases 3 & 4)
      const toll = parseMoney(
        r.tolls !== undefined ? r.tolls :
        (r.tollCharge !== undefined ? r.tollCharge :
        (r.tollsAmount !== undefined ? r.tollsAmount :
        (r.fareBreakdown?.tollsAmount || r.driverSnapshot?.tolls || r.driverSnapshot?.tollCharge || 0)))
      );
      tollsTotal = round2(tollsTotal + toll);

      // Espera histórica (Fases 3 & 4)
      const wait = parseMoney(
        r.waitingTimeFare !== undefined ? r.waitingTimeFare :
        (r.waitingCharge !== undefined ? r.waitingCharge :
        (r.fareBreakdown?.waitingTimeFare || r.driverSnapshot?.waitingTimeFare || r.driverSnapshot?.waitingCharge || 0))
      );
      waitingChargesTotal = round2(waitingChargesTotal + wait);

      const waitMins = Number(r.waitingMinutes || r.driverSnapshot?.waitingMinutes || 0);
      totalWaitingMinutes += Math.max(0, waitMins);

      // Desglose de base y recorrido
      const base = parseMoney(r.fareBreakdown?.baseFare || 3.00);
      baseFareSum = round2(baseFareSum + base);
      const distTime = round2(Math.max(0, fare - base - wait - toll));
      distanceTimeFareSum = round2(distanceTimeFareSum + distTime);

      // Distancia y tiempo
      const dist = typeof r.distance === 'number' ? r.distance : parseFloat(String(r.distance || 0).replace(/[^0-9.]/g, '')) || 0;
      const dur = typeof r.duration === 'number' ? r.duration : parseFloat(String(r.duration || 0).replace(/[^0-9.]/g, '')) || 0;
      totalDistanceKm = round2(totalDistanceKm + Math.max(0, dist));
      totalDurationMinutes = round2(totalDurationMinutes + Math.max(0, dur));

    } else if (status === 'cancelled') {
      cancelledRides++;
    } else if (inProgressStatuses.includes(status)) {
      inProgressRides++;
    }
  }

  const averageTicket = completedRides > 0 ? round2(grossFares / completedRides) : 0.00;
  const platformMargin = grossFares > 0 ? round2((platformFeeTotal / grossFares) * 100) : 0.00;

  // Top conductores y clientes para el dashboard
  const topDrivers = computeDriverStats(rides).slice(0, 5);
  const topClients = computeClientStats(rides).slice(0, 5);

  return {
    totalRides,
    completedRides,
    cancelledRides,
    inProgressRides,
    grossFares,
    grossRevenue: grossFares,
    platformFeeTotal,
    platformFee: platformFeeTotal,
    driverEarningsTotal,
    driverEarnings: driverEarningsTotal,
    tollsTotal,
    tollsRevenue: tollsTotal,
    waitingChargesTotal,
    waitingTimeRevenue: waitingChargesTotal,
    totalWaitingMinutes,
    totalDistanceKm,
    totalDurationMinutes,
    averageTicket,
    platformMargin,
    fareComponents: {
      baseFare: baseFareSum,
      distanceTimeFare: distanceTimeFareSum,
      waitingTimeFare: waitingChargesTotal,
      tollsAmount: tollsTotal
    },
    topDrivers,
    topClients,
    dateRange
  };
}

/**
 * Reporte financiero estructurado para lectura ejecutiva.
 */
function computeFinancial(rides = [], dateRange = null) {
  const summary = computeSummary(rides, dateRange);

  // Desglose cronológico (por día)
  const timelineMap = new Map();
  for (const r of rides) {
    if (!r || r.status !== 'completed') continue;
    const d = getRideEffectiveDate(r);
    const dayKey = d ? d.toISOString().slice(0, 10) : 'Sin Fecha';

    if (!timelineMap.has(dayKey)) {
      timelineMap.set(dayKey, {
        date: dayKey,
        ridesCount: 0,
        grossRevenue: 0.00,
        platformFee: 0.00,
        driverEarnings: 0.00
      });
    }

    const t = timelineMap.get(dayKey);
    t.ridesCount++;
    const fare = parseMoney(r.fare !== undefined ? r.fare : (r.calculatedFare || 0));
    const fee = parseMoney(r.platformFee !== undefined ? r.platformFee : (r.driverSnapshot?.platformFee || 0));
    const earn = parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : (r.driverSnapshot?.driverEarnings || 0));

    t.grossRevenue = round2(t.grossRevenue + fare);
    t.platformFee = round2(t.platformFee + fee);
    t.driverEarnings = round2(t.driverEarnings + earn);
  }

  const timeline = Array.from(timelineMap.values()).sort((a, b) => b.date.localeCompare(a.date));

  return {
    grossRevenue: summary.grossRevenue,
    platformFee: summary.platformFee,
    driverEarnings: summary.driverEarnings,
    waitingTimeRevenue: summary.waitingTimeRevenue,
    tollsRevenue: summary.tollsRevenue,
    effectiveCommissionRate: summary.platformMargin,
    sales: {
      grossFares: summary.grossFares,
      waitingCharges: summary.waitingChargesTotal,
      tollCharges: summary.tollsTotal,
      totalSales: summary.grossFares
    },
    platform: {
      totalCommission: summary.platformFeeTotal,
      name: 'TaxiPro'
    },
    drivers: {
      totalEarnings: summary.driverEarningsTotal
    },
    metrics: {
      totalTrips: summary.totalRides,
      completedTrips: summary.completedRides,
      cancelledTrips: summary.cancelledRides,
      averageTicket: summary.averageTicket,
      completionRate: summary.totalRides > 0 ? round2((summary.completedRides / summary.totalRides) * 100) : 0
    },
    timeline,
    dateRange
  };
}

/**
 * Rendimiento por conductor respetando el snapshot histórico si existe.
 */
function computeDriverStats(rides = [], driversMap = new Map()) {
  const driverMap = new Map();

  for (const r of rides) {
    if (!r || typeof r !== 'object') continue;
    // Identificador autoritativo histórico
    const snap = r.driverSnapshot || {};
    const dId = snap.id || r.driverId || r.assignedDriverId || r.assignedDriver?.id || (r.driver?.name ? `drv_${r.driver.name}` : null);
    if (!dId) continue;

    if (!driverMap.has(dId)) {
      const driverInfo = (driversMap instanceof Map) ? (driversMap.get(dId) || Array.from(driversMap.values()).find(d => d.id === dId || d.driverId === dId)) : null;
      driverMap.set(dId, {
        driverId: dId,
        name: snap.name || r.driverName || r.assignedDriver?.name || r.driver?.name || driverInfo?.name || 'Conductor',
        phone: snap.phone || r.driverPhone || r.driver?.phone || driverInfo?.phone || '',
        vehicle: snap.vehicle || r.assignedDriver?.vehicle || r.driver?.vehicle || driverInfo?.vehicle?.model || 'N/A',
        plate: snap.plate || r.driver?.plate || driverInfo?.vehicle?.plate || 'N/A',
        totalTrips: 0,
        completedTrips: 0,
        cancelledTrips: 0,
        totalFares: 0.00,
        totalCommission: 0.00,
        totalEarnings: 0.00,
        totalDistance: 0.00,
        totalDuration: 0.00,
        totalTolls: 0.00,
        totalWaitingCharge: 0.00,
        totalWaitingMinutes: 0
      });
    }

    const item = driverMap.get(dId);
    item.totalTrips++;

    const status = String(r.status || '').toLowerCase();
    if (status === 'completed') {
      item.completedTrips++;

      const fare = parseMoney(r.fare !== undefined ? r.fare : (r.calculatedFare || 0));
      const fee = parseMoney(r.platformFee !== undefined ? r.platformFee : (snap.platformFee || 0));
      const earn = parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : (snap.driverEarnings || 0));
      const toll = parseMoney(
        r.tolls !== undefined ? r.tolls :
        (r.tollCharge !== undefined ? r.tollCharge :
        (r.tollsAmount !== undefined ? r.tollsAmount : (snap.tolls || snap.tollCharge || 0)))
      );
      const wait = parseMoney(
        r.waitingTimeFare !== undefined ? r.waitingTimeFare :
        (r.waitingCharge !== undefined ? r.waitingCharge : (snap.waitingTimeFare || snap.waitingCharge || 0))
      );
      const waitMins = Number(r.waitingMinutes || snap.waitingMinutes || 0);

      const dist = typeof r.distance === 'number' ? r.distance : parseFloat(String(r.distance || 0).replace(/[^0-9.]/g, '')) || 0;
      const dur = typeof r.duration === 'number' ? r.duration : parseFloat(String(r.duration || 0).replace(/[^0-9.]/g, '')) || 0;

      item.totalFares = round2(item.totalFares + fare);
      item.totalCommission = round2(item.totalCommission + fee);
      item.totalEarnings = round2(item.totalEarnings + earn);
      item.totalTolls = round2(item.totalTolls + toll);
      item.totalWaitingCharge = round2(item.totalWaitingCharge + wait);
      item.totalWaitingMinutes += Math.max(0, waitMins);
      item.totalDistance = round2(item.totalDistance + Math.max(0, dist));
      item.totalDuration = round2(item.totalDuration + Math.max(0, dur));
    } else if (status === 'cancelled') {
      item.cancelledTrips++;
    }
  }

  // Ordenar por facturación descendente y mapear alias compatibles
  return Array.from(driverMap.values()).map(d => ({
    ...d,
    driverName: d.name,
    totalRides: d.totalTrips,
    completedRides: d.completedTrips,
    cancelledRides: d.cancelledTrips,
    grossRevenue: d.totalFares,
    platformFee: d.totalCommission,
    driverEarnings: d.totalEarnings,
    tollsRevenue: d.totalTolls,
    waitingRevenue: d.totalWaitingCharge,
    waitingMinutes: d.totalWaitingMinutes
  })).sort((a, b) => b.totalFares - a.totalFares);
}

/**
 * Reporte de clientes reutilizando el historial y directorio de clientes.
 */
function computeClientStats(rides = [], clientsMap = new Map()) {
  const clientStatsMap = new Map();

  for (const r of rides) {
    if (!r || typeof r !== 'object') continue;
    const phone = String(r.customerPhone || r.customer?.phone || '').trim();
    const name = String(r.customerName || r.customer?.name || 'Cliente').trim();
    const key = phone || name;
    if (!key) continue;

    if (!clientStatsMap.has(key)) {
      const existingClient = (clientsMap instanceof Map) ? (clientsMap.get(key) || Array.from(clientsMap.values()).find(c => c.phone === phone || c.name === name)) : null;
      clientStatsMap.set(key, {
        clientId: existingClient?.id || `client_${phone.replace(/\D/g, '') || 'guest'}`,
        customerName: name,
        customerPhone: phone || 'Sin tel',
        totalTrips: 0,
        completedTrips: 0,
        cancelledTrips: 0,
        totalSpent: 0.00,
        lastRideAt: null
      });
    }

    const item = clientStatsMap.get(key);
    item.totalTrips++;

    const rDate = getRideEffectiveDate(r);
    if (rDate && (!item.lastRideAt || rDate > new Date(item.lastRideAt))) {
      item.lastRideAt = rDate.toISOString();
    }

    const status = String(r.status || '').toLowerCase();
    if (status === 'completed') {
      item.completedTrips++;
      const fare = parseMoney(r.fare !== undefined ? r.fare : (r.calculatedFare || 0));
      item.totalSpent = round2(item.totalSpent + fare);
    } else if (status === 'cancelled') {
      item.cancelledTrips++;
    }
  }

  // Ordenar por total gastado descendente y proveer alias
  return Array.from(clientStatsMap.values()).map(c => ({
    ...c,
    clientName: c.customerName,
    phone: c.customerPhone,
    totalRides: c.totalTrips,
    completedRides: c.completedTrips,
    cancelledRides: c.cancelledTrips,
    averageTicket: c.completedTrips > 0 ? round2(c.totalSpent / c.completedTrips) : 0.00,
    lastRideDate: c.lastRideAt
  })).sort((a, b) => b.totalSpent - a.totalSpent);
}

/**
 * Desglose por método de pago.
 */
function computePaymentStats(rides = []) {
  const paymentMap = new Map();
  let totalCompletedFares = 0.00;

  for (const r of rides) {
    if (!r || typeof r !== 'object') continue;
    const status = String(r.status || '').toLowerCase();
    if (status !== 'completed') continue;

    const method = String(r.paymentMethod || 'cash').toLowerCase();
    const fare = parseMoney(r.fare !== undefined ? r.fare : (r.calculatedFare || 0));
    const fee = parseMoney(r.platformFee !== undefined ? r.platformFee : (r.driverSnapshot?.platformFee || 0));
    const earn = parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : (r.driverSnapshot?.driverEarnings || 0));

    totalCompletedFares = round2(totalCompletedFares + fare);

    if (!paymentMap.has(method)) {
      paymentMap.set(method, {
        method,
        label: method === 'card' ? 'Tarjeta' : (method === 'transfer' ? 'Transferencia' : (method === 'wallet' ? 'Billetera' : 'Efectivo')),
        count: 0,
        tripCount: 0,
        totalFare: 0.00,
        totalAmount: 0.00,
        platformFee: 0.00,
        driverEarnings: 0.00,
        percentage: 0.00,
        percentOfTotal: 0.00
      });
    }

    const item = paymentMap.get(method);
    item.count++;
    item.tripCount++;
    item.totalFare = round2(item.totalFare + fare);
    item.totalAmount = item.totalFare;
    item.platformFee = round2(item.platformFee + fee);
    item.driverEarnings = round2(item.driverEarnings + earn);
  }

  const results = Array.from(paymentMap.values());
  const byMethod = {};
  results.forEach(item => {
    item.percentage = totalCompletedFares > 0 ? round2((item.totalFare / totalCompletedFares) * 100) : 0.00;
    item.percentOfTotal = item.percentage;
    byMethod[item.method] = item;
  });

  return {
    byMethod,
    methods: results.sort((a, b) => b.totalFare - a.totalFare)
  };
}

/**
 * Paginador para la tabla de viajes.
 */
function paginateRides(rides = [], page = 1, limit = 20) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(200, parseInt(limit, 10) || 20));
  const totalCount = rides.length;
  const totalPages = Math.ceil(totalCount / limitNum) || 1;
  const startIndex = (pageNum - 1) * limitNum;
  const paginated = rides.slice(startIndex, startIndex + limitNum);

  return {
    rides: paginated,
    page: pageNum,
    limit: limitNum,
    total: totalCount,
    totalCount,
    totalPages,
    hasMore: pageNum < totalPages
  };
}

// ============================================
// GENERADORES DE EXPORTACIÓN
// ============================================

/**
 * Exporta datos a CSV seguro (RFC 4180 con BOM UTF-8 para Excel en español).
 */
function exportToCsv(typeOrRides, data) {
  const BOM = '\uFEFF';
  let csv = BOM;

  let type = 'rides';
  let rides = [];

  if (Array.isArray(typeOrRides)) {
    type = 'rides';
    rides = typeOrRides;
  } else {
    type = typeOrRides || 'rides';
    rides = data || [];
  }

  const escapeCsv = (val) => {
    if (val === null || val === undefined) return '""';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  if (type === 'rides') {
    const headers = [
      'ID Carrera', 'Ride ID', 'Fecha Creación', 'Fecha Finalización', 'Cliente', 'Teléfono',
      'Conductor', 'Vehículo', 'Placa', 'Origen', 'Destino',
      'Distancia (km)', 'Duración (min)', 'Espera (min)', 'Cargo Espera ($)',
      'Peajes ($)', 'Tarifa Total ($)', 'Comisión TaxiPro ($)',
      'Ganancia Conductor ($)', 'Método Pago', 'Estado'
    ];
    csv += headers.map(escapeCsv).join(',') + '\n';

    (rides || []).forEach(r => {
      if (!r) return;
      const effDate = getRideEffectiveDate(r);
      const dateStr = effDate ? effDate.toISOString().split('T')[0] : '';
      const timeStr = effDate ? effDate.toTimeString().split(' ')[0] : '';
      const driverName = r.driverSnapshot?.name || r.driverName || r.assignedDriver?.name || r.driver?.name || 'N/A';
      const vehicle = r.driverSnapshot?.vehicle || r.assignedDriver?.vehicle || r.driver?.vehicle || 'N/A';
      const plate = r.driverSnapshot?.plate || r.driver?.plate || 'N/A';

      const fare = parseMoney(r.fare !== undefined ? r.fare : r.calculatedFare);
      const fee = parseMoney(r.platformFee !== undefined ? r.platformFee : r.driverSnapshot?.platformFee);
      const earn = parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : r.driverSnapshot?.driverEarnings);
      const waitMins = r.waitingMinutes || r.driverSnapshot?.waitingMinutes || 0;
      const waitCharge = parseMoney(r.waitingTimeFare !== undefined ? r.waitingTimeFare : (r.waitingCharge !== undefined ? r.waitingCharge : r.driverSnapshot?.waitingCharge));
      const tollCharge = parseMoney(r.tolls !== undefined ? r.tolls : (r.tollCharge !== undefined ? r.tollCharge : r.driverSnapshot?.tollCharge));

      const row = [
        r.id || '',
        dateStr,
        timeStr,
        r.customerName || 'Cliente',
        r.customerPhone || '',
        driverName,
        vehicle,
        plate,
        r.pickup?.address || '',
        r.destination?.address || '',
        r.distance || 0,
        r.duration || 0,
        waitMins,
        waitCharge.toFixed(2),
        tollCharge.toFixed(2),
        fare.toFixed(2),
        fee.toFixed(2),
        earn.toFixed(2),
        r.paymentMethod || 'cash',
        r.status || ''
      ];
      csv += row.map(escapeCsv).join(',') + '\n';
    });
  } else if (type === 'drivers') {
    const headers = [
      'ID Conductor', 'Nombre Conductor', 'Vehículo', 'Placa',
      'Total Viajes', 'Viajes Completados', 'Viajes Cancelados',
      'Facturación Total ($)', 'Comisión TaxiPro ($)', 'Ganancias Conductor ($)',
      'Peajes ($)', 'Espera ($)', 'Distancia Total (km)', 'Tiempo Total (min)'
    ];
    csv += headers.map(escapeCsv).join(',') + '\n';

    (data || []).forEach(d => {
      const row = [
        d.driverId,
        d.name,
        d.vehicle,
        d.plate,
        d.totalTrips,
        d.completedTrips,
        d.cancelledTrips,
        d.totalFares.toFixed(2),
        d.totalCommission.toFixed(2),
        d.totalEarnings.toFixed(2),
        d.totalTolls.toFixed(2),
        d.totalWaitingCharge.toFixed(2),
        d.totalDistance.toFixed(2),
        d.totalDuration.toFixed(2)
      ];
      csv += row.map(escapeCsv).join(',') + '\n';
    });
  } else if (type === 'financial') {
    csv += ['Concepto', 'Valor'].map(escapeCsv).join(',') + '\n';
    csv += ['Período', data.dateRange?.label || 'General'].map(escapeCsv).join(',') + '\n';
    csv += ['Ventas Brutas ($)', (data.sales?.grossFares || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
    csv += ['Cobros por Tiempo de Espera ($)', (data.sales?.waitingCharges || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
    csv += ['Total Peajes ($)', (data.sales?.tollCharges || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
    csv += ['Total Comisión TaxiPro ($)', (data.platform?.totalCommission || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
    csv += ['Total Ganancias Conductores ($)', (data.drivers?.totalEarnings || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
    csv += ['Viajes Completados', data.metrics?.completedTrips || 0].map(escapeCsv).join(',') + '\n';
    csv += ['Viajes Cancelados', data.metrics?.cancelledTrips || 0].map(escapeCsv).join(',') + '\n';
    csv += ['Ticket Promedio ($)', (data.metrics?.averageTicket || 0).toFixed(2)].map(escapeCsv).join(',') + '\n';
  }

  return csv;
}

/**
 * Exporta libro de trabajo Excel estructurado con 5 hojas:
 * 1. Resumen Ejecutivo
 * 2. Viajes
 * 3. Conductores
 * 4. Clientes
 * 5. Métodos de Pago
 */
async function exportToExcel({ summary, financial, rides, drivers, clients, payments, dateRange }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TaxiPro Central';
  workbook.created = new Date();

  const headerFill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' }
  };
  const headerFont = {
    name: 'Arial',
    color: { argb: 'FFFFFFFF' },
    bold: true,
    size: 11
  };

  // ----------------------------------------------------
  // HOJA 1: RESUMEN EJECUTIVO Y FINANCIERO
  // ----------------------------------------------------
  const sheetSummary = workbook.addWorksheet('Resumen Ejecutivo');
  sheetSummary.columns = [
    { header: 'Métrica / Concepto', key: 'metric', width: 35 },
    { header: 'Valor', key: 'val', width: 25 }
  ];
  sheetSummary.getRow(1).fill = headerFill;
  sheetSummary.getRow(1).font = headerFont;

  sheetSummary.addRows([
    { metric: 'Período del Reporte', val: dateRange?.label || 'General' },
    { metric: 'Fecha de Generación', val: new Date().toLocaleString() },
    { metric: '---', val: '---' },
    { metric: 'Total Viajes Registrados', val: summary?.totalRides || 0 },
    { metric: 'Viajes Completados', val: summary?.completedRides || 0 },
    { metric: 'Viajes Cancelados', val: summary?.cancelledRides || 0 },
    { metric: 'Viajes en Curso / Pendientes', val: summary?.inProgressRides || 0 },
    { metric: '---', val: '---' },
    { metric: 'Ventas Brutas ($)', val: `$${(summary?.grossFares || 0).toFixed(2)}` },
    { metric: 'Comisión Oficial TaxiPro ($)', val: `$${(summary?.platformFeeTotal || 0).toFixed(2)}` },
    { metric: 'Ganancias Netas Conductores ($)', val: `$${(summary?.driverEarningsTotal || 0).toFixed(2)}` },
    { metric: 'Ticket Promedio ($)', val: `$${(summary?.averageTicket || 0).toFixed(2)}` },
    { metric: 'Total Cobrado por Espera ($)', val: `$${(summary?.waitingChargesTotal || 0).toFixed(2)}` },
    { metric: 'Total Peajes Cobrados ($)', val: `$${(summary?.tollsTotal || 0).toFixed(2)}` },
    { metric: 'Distancia Total Recorrida (km)', val: `${(summary?.totalDistanceKm || 0).toFixed(2)} km` },
    { metric: 'Tiempo Total de Viajes (min)', val: `${(summary?.totalDurationMinutes || 0).toFixed(0)} min` }
  ]);

  // ----------------------------------------------------
  // HOJA 2: VIAJES
  // ----------------------------------------------------
  const sheetRides = workbook.addWorksheet('Viajes');
  sheetRides.columns = [
    { header: 'Ride ID', key: 'id', width: 32 },
    { header: 'Fecha', key: 'date', width: 12 },
    { header: 'Hora', key: 'time', width: 10 },
    { header: 'Cliente', key: 'customerName', width: 22 },
    { header: 'Teléfono', key: 'customerPhone', width: 15 },
    { header: 'Conductor', key: 'driverName', width: 22 },
    { header: 'Vehículo', key: 'vehicle', width: 25 },
    { header: 'Origen', key: 'pickup', width: 30 },
    { header: 'Destino', key: 'destination', width: 30 },
    { header: 'Distancia (km)', key: 'distance', width: 14 },
    { header: 'Duración (min)', key: 'duration', width: 14 },
    { header: 'Espera (min)', key: 'waitingMinutes', width: 12 },
    { header: 'Cargo Espera ($)', key: 'waitingCharge', width: 16 },
    { header: 'Peajes ($)', key: 'tollCharge', width: 12 },
    { header: 'Tarifa Total ($)', key: 'fare', width: 15 },
    { header: 'Comisión TaxiPro ($)', key: 'platformFee', width: 18 },
    { header: 'Ganancia Conductor ($)', key: 'driverEarnings', width: 20 },
    { header: 'Método Pago', key: 'paymentMethod', width: 14 },
    { header: 'Estado', key: 'status', width: 14 }
  ];
  sheetRides.getRow(1).fill = headerFill;
  sheetRides.getRow(1).font = headerFont;

  (rides || []).forEach(r => {
    const effDate = getRideEffectiveDate(r);
    sheetRides.addRow({
      id: r.id || '',
      date: effDate ? effDate.toISOString().split('T')[0] : '',
      time: effDate ? effDate.toTimeString().split(' ')[0] : '',
      customerName: r.customerName || 'Cliente',
      customerPhone: r.customerPhone || '',
      driverName: r.driverSnapshot?.name || r.assignedDriver?.name || r.driver?.name || 'N/A',
      vehicle: r.driverSnapshot?.vehicle || r.assignedDriver?.vehicle || r.driver?.vehicle || 'N/A',
      pickup: r.pickup?.address || '',
      destination: r.destination?.address || '',
      distance: r.distance || 0,
      duration: r.duration || 0,
      waitingMinutes: r.waitingMinutes || r.driverSnapshot?.waitingMinutes || 0,
      waitingCharge: parseMoney(r.waitingCharge !== undefined ? r.waitingCharge : r.driverSnapshot?.waitingCharge),
      tollCharge: parseMoney(r.tollCharge !== undefined ? r.tollCharge : r.driverSnapshot?.tollCharge),
      fare: parseMoney(r.fare),
      platformFee: parseMoney(r.platformFee !== undefined ? r.platformFee : r.driverSnapshot?.platformFee),
      driverEarnings: parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : r.driverSnapshot?.driverEarnings),
      paymentMethod: r.paymentMethod || 'cash',
      status: r.status || ''
    });
  });

  // ----------------------------------------------------
  // HOJA 3: CONDUCTORES
  // ----------------------------------------------------
  const sheetDrivers = workbook.addWorksheet('Conductores');
  sheetDrivers.columns = [
    { header: 'ID Conductor', key: 'driverId', width: 28 },
    { header: 'Nombre Conductor', key: 'name', width: 24 },
    { header: 'Vehículo', key: 'vehicle', width: 25 },
    { header: 'Placa', key: 'plate', width: 14 },
    { header: 'Viajes Totales', key: 'totalTrips', width: 14 },
    { header: 'Viajes Completados', key: 'completedTrips', width: 18 },
    { header: 'Viajes Cancelados', key: 'cancelledTrips', width: 16 },
    { header: 'Facturación ($)', key: 'totalFares', width: 16 },
    { header: 'Comisión TaxiPro ($)', key: 'totalCommission', width: 18 },
    { header: 'Ganancia Conductor ($)', key: 'totalEarnings', width: 20 },
    { header: 'Peajes ($)', key: 'totalTolls', width: 14 },
    { header: 'Espera ($)', key: 'totalWaitingCharge', width: 14 }
  ];
  sheetDrivers.getRow(1).fill = headerFill;
  sheetDrivers.getRow(1).font = headerFont;

  (drivers || []).forEach(d => {
    sheetDrivers.addRow(d);
  });

  // ----------------------------------------------------
  // HOJA 4: CLIENTES
  // ----------------------------------------------------
  const sheetClients = workbook.addWorksheet('Clientes');
  sheetClients.columns = [
    { header: 'ID Cliente', key: 'clientId', width: 25 },
    { header: 'Nombre Cliente', key: 'customerName', width: 24 },
    { header: 'Teléfono', key: 'customerPhone', width: 16 },
    { header: 'Viajes Totales', key: 'totalTrips', width: 14 },
    { header: 'Completados', key: 'completedTrips', width: 14 },
    { header: 'Cancelados', key: 'cancelledTrips', width: 14 },
    { header: 'Total Gastado ($)', key: 'totalSpent', width: 16 },
    { header: 'Último Viaje', key: 'lastRideAt', width: 22 }
  ];
  sheetClients.getRow(1).fill = headerFill;
  sheetClients.getRow(1).font = headerFont;

  (clients || []).forEach(c => {
    sheetClients.addRow(c);
  });

  // ----------------------------------------------------
  // HOJA 5: MÉTODOS DE PAGO
  // ----------------------------------------------------
  const sheetPayments = workbook.addWorksheet('Métodos de Pago');
  sheetPayments.columns = [
    { header: 'Método de Pago', key: 'label', width: 20 },
    { header: 'Cantidad de Viajes', key: 'tripCount', width: 18 },
    { header: 'Monto Total ($)', key: 'totalAmount', width: 18 },
    { header: 'Participación (%)', key: 'percentage', width: 16 }
  ];
  sheetPayments.getRow(1).fill = headerFill;
  sheetPayments.getRow(1).font = headerFont;

  (payments || []).forEach(p => {
    sheetPayments.addRow({
      label: p.label,
      tripCount: p.tripCount,
      totalAmount: p.totalAmount,
      percentage: `${p.percentage.toFixed(2)}%`
    });
  });

  return await workbook.xlsx.writeBuffer();
}

/**
 * Exporta reporte en PDF oficial descargable utilizando PDFKit.
 */
function exportToPdf({ summary, financial, rides = [], dateRange }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const buffers = [];

      doc.on('data', chunk => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', err => reject(err));

      // Encabezado Corporativo
      doc.rect(40, 40, 515, 60).fill('#0f172a');
      doc.fillColor('#f8fafc').fontSize(18).font('Helvetica-Bold').text('TAXIPRO DISPATCH PLATFORM', 55, 52);
      doc.fontSize(10).font('Helvetica').fillColor('#94a3b8').text('Informe Ejecutivo y Financiero de Operaciones', 55, 74);
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#38bdf8').text(`PERÍODO: ${dateRange?.label || 'General'}`, 400, 55, { align: 'right' });
      doc.fontSize(8).font('Helvetica').fillColor('#94a3b8').text(`Generado: ${new Date().toLocaleDateString()}`, 400, 72, { align: 'right' });

      doc.moveDown(3);

      // Resumen Ejecutivo (Cards Financieras)
      doc.fillColor('#0f172a').fontSize(13).font('Helvetica-Bold').text('RESUMEN FINANCIERO Y OPERATIVO', 40, 115);
      doc.rect(40, 130, 515, 1).fill('#cbd5e1');

      // Grid de tarjetas
      const drawCard = (x, y, w, h, title, val, color) => {
        doc.rect(x, y, w, h).fill('#f8fafc').stroke('#e2e8f0');
        doc.fillColor('#64748b').fontSize(8).font('Helvetica-Bold').text(title.toUpperCase(), x + 10, y + 8);
        doc.fillColor(color).fontSize(14).font('Helvetica-Bold').text(val, x + 10, y + 22);
      };

      const yTop = 140;
      drawCard(40, yTop, 120, 45, 'Ventas Brutas', `$${(summary?.grossFares || 0).toFixed(2)}`, '#10b981');
      drawCard(170, yTop, 120, 45, 'Comisión TaxiPro', `$${(summary?.platformFeeTotal || 0).toFixed(2)}`, '#2563eb');
      drawCard(300, yTop, 120, 45, 'Ganancia Conductor', `$${(summary?.driverEarningsTotal || 0).toFixed(2)}`, '#0f172a');
      drawCard(430, yTop, 125, 45, 'Ticket Promedio', `$${(summary?.averageTicket || 0).toFixed(2)}`, '#8b5cf6');

      const yMid = 195;
      drawCard(40, yMid, 120, 45, 'Total Viajes', String(summary?.totalRides || 0), '#0f172a');
      drawCard(170, yMid, 120, 45, 'Completados', String(summary?.completedRides || 0), '#10b981');
      drawCard(300, yMid, 120, 45, 'Cancelados', String(summary?.cancelledRides || 0), '#ef4444');
      drawCard(430, yMid, 125, 45, 'Total Peajes', `$${(summary?.tollsTotal || 0).toFixed(2)}`, '#f59e0b');

      doc.moveDown(7);

      // Tabla de Muestra de Viajes
      doc.fillColor('#0f172a').fontSize(12).font('Helvetica-Bold').text('DETALLE DE VIAJES RECIENTES', 40, 260);
      doc.rect(40, 275, 515, 1).fill('#cbd5e1');

      let tableY = 285;
      // Header de tabla
      doc.rect(40, tableY, 515, 18).fill('#1e293b');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('ID', 45, tableY + 5);
      doc.text('Fecha', 110, tableY + 5);
      doc.text('Cliente', 170, tableY + 5);
      doc.text('Conductor', 250, tableY + 5);
      doc.text('Tarifa', 345, tableY + 5);
      doc.text('Comisión', 400, tableY + 5);
      doc.text('Ganancia', 455, tableY + 5);
      doc.text('Estado', 510, tableY + 5);

      tableY += 20;

      const sampleRides = (rides || []).slice(0, 18);
      sampleRides.forEach((r, idx) => {
        const effDate = getRideEffectiveDate(r);
        const dateStr = effDate ? effDate.toISOString().split('T')[0] : '';
        const driverName = (r.driverSnapshot?.name || r.assignedDriver?.name || r.driver?.name || 'N/A').slice(0, 16);
        const clientName = (r.customerName || 'Cliente').slice(0, 15);
        const fare = parseMoney(r.fare).toFixed(2);
        const fee = parseMoney(r.platformFee !== undefined ? r.platformFee : r.driverSnapshot?.platformFee).toFixed(2);
        const earn = parseMoney(r.driverEarnings !== undefined ? r.driverEarnings : r.driverSnapshot?.driverEarnings).toFixed(2);

        if (idx % 2 === 1) {
          doc.rect(40, tableY, 515, 16).fill('#f1f5f9');
        }

        doc.fillColor('#334155').fontSize(7.5).font('Helvetica');
        doc.text(String(r.id || '').slice(0, 10), 45, tableY + 4);
        doc.text(dateStr, 110, tableY + 4);
        doc.text(clientName, 170, tableY + 4);
        doc.text(driverName, 250, tableY + 4);
        doc.text(`$${fare}`, 345, tableY + 4);
        doc.text(`$${fee}`, 400, tableY + 4);
        doc.text(`$${earn}`, 455, tableY + 4);
        doc.text(String(r.status || '').slice(0, 8), 510, tableY + 4);

        tableY += 16;
      });

      // Pie de página
      doc.fontSize(7).fillColor('#94a3b8').text('TaxiPro Central Dispatch — Documento Confidencial y Autorizado.', 40, 780, { align: 'center' });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  round2,
  parseMoney,
  parseDateSafe,
  getDateRange,
  getRideEffectiveDate,
  filterRides,
  computeSummary,
  computeFinancial,
  computeDriverStats,
  computeClientStats,
  computePaymentStats,
  paginateRides,
  exportToCsv,
  exportToExcel,
  exportToPdf
};
