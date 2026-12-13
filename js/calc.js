import { DEFAULT_RATES } from './model.js';

export function roundMan(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 10000) / 10000;
}

export function krwToMan(krw) {
  const num = Number(krw);
  if (!Number.isFinite(num)) return 0;
  return roundMan(num / 10000);
}

export function manToKrw(man) {
  const num = Number(man);
  if (!Number.isFinite(num)) return 0;
  return Math.round(roundMan(num) * 10000);
}

export function formatMan(val) {
  const n = roundMan(val);
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(4)));
}

export function formatKrw(krw) {
  const n = Math.round(Number(krw) || 0);
  return `₩${n.toLocaleString('en-US')}`;
}

export function roundCny(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function resolveCarCurrency(dayRecord, trip) {
  if (dayRecord?.carCurrency === 'CNY' || dayRecord?.carCurrency === 'KRW') {
    return dayRecord.carCurrency;
  }
  return trip?.carCurrency === 'CNY' ? 'CNY' : 'KRW';
}

export function formatRmb(val) {
  if (val === null || val === undefined || val === '') return '';
  const num = Number(val);
  if (!Number.isFinite(num)) return '';
  const n = Math.round((num + Number.EPSILON) * 100) / 100;
  if (Number.isInteger(n)) return `¥${n.toLocaleString('en-US')}`;
  return `¥${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const match = timeStr.trim().replace(/：/g, ':').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function formatTimeRangeInput(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.replace(/：/g, ':').replace(/[～~—–到至]/g, '-');
  // Preserve explicit single-digit hour format like "9:30-17:30" or "9:30"
  if (/^\s*\d:\d{0,2}(\s*-\s*\d{0,2}:?\d{0,2})?\s*$/.test(cleaned)) {
    return cleaned.replace(/\s+/g, '');
  }
  // Handle "1445-2115" or pure digits "14452115"
  const digits = cleaned.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}:${digits.slice(2)}`;
  if (digits.length <= 6) return `${digits.slice(0, 2)}:${digits.slice(2, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 2)}:${digits.slice(2, 4)}-${digits.slice(4, 6)}:${digits.slice(6)}`;
}

export function parseTimeRange(raw) {
  if (!raw || typeof raw !== 'string') return { startTime: '', endTime: '' };
  const pre = raw.trim().replace(/：/g, ':').replace(/[～~—–到至]/g, '-');
  const normalized = /^\d{4}\s*[- ]?\s*\d{4}$/.test(pre) ? formatTimeRangeInput(pre) : pre;
  const match = normalized.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) {
    const single = normalized.match(/^(\d{1,2}):(\d{2})$/);
    if (single) {
      const sh = Number(single[1]);
      const sm = Number(single[2]);
      if (sh >= 0 && sh <= 23 && sm >= 0 && sm <= 59) {
        return { startTime: `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')}`, endTime: '' };
      }
    }
    return { startTime: normalized, endTime: '' };
  }
  const sh = Number(match[1]);
  const sm = Number(match[2]);
  const eh = Number(match[3]);
  const em = Number(match[4]);
  if (sh > 23 || sm > 59 || eh > 23 || em > 59) {
    return { startTime: normalized, endTime: '' };
  }
  return {
    startTime: `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')}`,
    endTime: `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`,
  };
}

export function calcDurationHours(startTime, endTime) {
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);
  if (start === null || end === null) return null;
  let diff = end - start;
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}

export function suggestOvertimeFee(startTime, endTime, rates = DEFAULT_RATES) {
  const hours = calcDurationHours(startTime, endTime);
  if (hours === null) return null;
  const baseHours = Number.isFinite(Number(rates?.baseHours)) ? Number(rates.baseHours) : DEFAULT_RATES.baseHours;
  const perHour = Number.isFinite(Number(rates?.overtimePerHour))
    ? Number(rates.overtimePerHour)
    : DEFAULT_RATES.overtimePerHour;
  if (hours <= baseHours) {
    return { hours, overtimeHours: 0, suggestedFee: 0 };
  }
  const overtimeHours = Math.ceil(hours - baseHours);
  return {
    hours,
    overtimeHours,
    suggestedFee: roundMan(overtimeHours * perHour),
  };
}

export function resolveOvertimeHours(dayRecord, rates = DEFAULT_RATES) {
  const explicit = dayRecord?.overtimeHours;
  if (explicit !== null && explicit !== undefined && explicit !== '' && Number.isFinite(Number(explicit)) && Number(explicit) > 0) {
    return roundMan(explicit);
  }
  const fee = Number(dayRecord?.overtime);
  if (!Number.isFinite(fee) || fee <= 0) return null;
  const perHour =
    Number.isFinite(Number(rates?.overtimePerHour)) && Number(rates.overtimePerHour) > 0
      ? Number(rates.overtimePerHour)
      : DEFAULT_RATES.overtimePerHour;
  const derived = Math.round((fee / perHour) * 100) / 100;
  return derived > 0 ? derived : null;
}

export function formatOvertimeHours(hours) {
  const num = Number(hours);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `${formatMan(num)}h`;
}

export function sumParking(parkingItems) {
  if (!Array.isArray(parkingItems) || parkingItems.length === 0) return 0;
  let total = 0;
  for (const item of parkingItems) {
    const amt = Number(item?.amount);
    if (Number.isFinite(amt) && amt > 0) {
      total = roundMan(total + amt);
    }
  }
  return total;
}

export function isActiveExpense(exp) {
  return Boolean(exp) && !exp.isPending && exp.amount !== null && Number.isFinite(Number(exp.amount));
}

export function buildDayExpenseSummary(expenses) {
  if (!Array.isArray(expenses) || expenses.length === 0) return '';
  const groups = new Map();
  for (const exp of expenses) {
    if (!isActiveExpense(exp)) continue;
    const currency = exp.currency === 'CNY' ? 'CNY' : 'KRW';
    const key = (exp.category || exp.item || '其他').trim();
    const mapKey = `${currency}:${key}`;
    const cur = groups.get(mapKey) || { key, currency, amount: 0, count: 0 };
    cur.amount = currency === 'CNY' ? roundCny(cur.amount + Number(exp.amount)) : roundMan(cur.amount + Number(exp.amount));
    cur.count += 1;
    groups.set(mapKey, cur);
  }
  if (groups.size === 0) return '';
  const sorted = [...groups.values()].sort((a, b) => {
    if (a.currency !== b.currency) return a.currency === 'KRW' ? -1 : 1;
    return b.amount - a.amount;
  });
  return sorted
    .map((g) => {
      const amtText = g.currency === 'CNY' ? formatRmb(g.amount) : formatMan(g.amount);
      return g.count > 1 ? `${g.key}(${g.count}笔) ${amtText}` : `${g.key} ${amtText}`;
    })
    .join(' · ');
}

export function calcTripTotals(trip, dayRecords = [], expenses = []) {
  const sortedDays = [...dayRecords].sort((a, b) => {
    const dc = String(a.date).localeCompare(String(b.date));
    if (dc !== 0) return dc;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });

  const dayMap = {};
  const dayDateById = {};
  const firstDayByDate = {};
  for (const d of sortedDays) {
    const carCurrency = resolveCarCurrency(d, trip);
    const isCnyCar = carCurrency === 'CNY';
    const rawAirport = Number.isFinite(Number(d.airport)) ? Number(d.airport) : 0;
    const rawCharter = Number.isFinite(Number(d.charter)) ? Number(d.charter) : 0;
    const rawOvertime = Number.isFinite(Number(d.overtime)) ? Number(d.overtime) : 0;

    const airport = isCnyCar ? 0 : roundMan(rawAirport);
    const charter = isCnyCar ? 0 : roundMan(rawCharter);
    const overtime = isCnyCar ? 0 : roundMan(rawOvertime);
    const airportCny = isCnyCar ? roundCny(rawAirport) : 0;
    const charterCny = isCnyCar ? roundCny(rawCharter) : 0;
    const overtimeCny = isCnyCar ? roundCny(rawOvertime) : 0;

    const parking = sumParking(d.parkingItems);
    const car = roundMan(airport + charter + overtime + parking);
    const carCny = roundCny(airportCny + charterCny + overtimeCny);
    dayMap[d.id] = {
      carCurrency,
      airport,
      charter,
      overtime,
      airportCny,
      charterCny,
      overtimeCny,
      parking,
      car,
      carCny,
      reimburse: 0,
      reimburseCny: 0,
      total: car,
      totalCny: carCny,
      expenses: [],
    };
    dayDateById[d.id] = d.date;
    if (!firstDayByDate[d.date]) {
      firstDayByDate[d.date] = d.id;
    }
  }

  let pendingCount = 0;
  let unattachedReimburse = 0;
  let unattachedReimburseCny = 0;
  for (const exp of expenses) {
    if (!isActiveExpense(exp)) {
      if (exp?.isPending) pendingCount += 1;
      continue;
    }
    const isCnyExp = exp.currency === 'CNY';
    const amt = isCnyExp ? roundCny(exp.amount) : roundMan(exp.amount);
    const matchesOwnDate = exp.dayRecordId && dayMap[exp.dayRecordId] && (!exp.date || dayDateById[exp.dayRecordId] === exp.date);
    const targetDayId =
      (matchesOwnDate ? exp.dayRecordId : null) ||
      (exp.date && firstDayByDate[exp.date] ? firstDayByDate[exp.date] : null);
    if (targetDayId) {
      dayMap[targetDayId].expenses.push(exp);
      if (isCnyExp) {
        dayMap[targetDayId].reimburseCny = roundCny(dayMap[targetDayId].reimburseCny + amt);
        dayMap[targetDayId].totalCny = roundCny(dayMap[targetDayId].carCny + dayMap[targetDayId].reimburseCny);
      } else {
        dayMap[targetDayId].reimburse = roundMan(dayMap[targetDayId].reimburse + amt);
        dayMap[targetDayId].total = roundMan(dayMap[targetDayId].car + dayMap[targetDayId].reimburse);
      }
    } else if (isCnyExp) {
      unattachedReimburseCny = roundCny(unattachedReimburseCny + amt);
    } else {
      unattachedReimburse = roundMan(unattachedReimburse + amt);
    }
  }

  let carTotal = 0;
  let reimburseTotal = unattachedReimburse;
  let carTotalCny = 0;
  let reimburseTotalCny = unattachedReimburseCny;
  for (const d of sortedDays) {
    carTotal = roundMan(carTotal + dayMap[d.id].car);
    reimburseTotal = roundMan(reimburseTotal + dayMap[d.id].reimburse);
    carTotalCny = roundCny(carTotalCny + dayMap[d.id].carCny);
    reimburseTotalCny = roundCny(reimburseTotalCny + dayMap[d.id].reimburseCny);
  }
  const grandTotal = roundMan(carTotal + reimburseTotal);
  const krwTotal = manToKrw(grandTotal);
  const grandTotalCny = roundCny(carTotalCny + reimburseTotalCny);

  const hasPrepaid = trip?.prepaid !== null && trip?.prepaid !== undefined && Number.isFinite(Number(trip.prepaid));
  const prepaid = hasPrepaid ? roundMan(trip.prepaid) : null;
  const change = hasPrepaid ? roundMan(prepaid - grandTotal) : null;

  const hasPrepaidCny =
    trip?.prepaidCny !== null && trip?.prepaidCny !== undefined && trip?.prepaidCny !== '' && Number.isFinite(Number(trip.prepaidCny));
  const prepaidCny = hasPrepaidCny ? roundCny(trip.prepaidCny) : null;
  const changeCny = hasPrepaidCny ? roundCny(prepaidCny - grandTotalCny) : null;

  const hasRmb =
    trip?.rmbAmount !== null &&
    trip?.rmbAmount !== undefined &&
    trip?.rmbAmount !== '' &&
    Number.isFinite(Number(trip.rmbAmount)) &&
    Number(trip.rmbAmount) >= 0;
  const rmbAmount = hasRmb ? Math.round((Number(trip.rmbAmount) + Number.EPSILON) * 100) / 100 : null;

  const hasCny = grandTotalCny > 0 || hasPrepaidCny;
  const hasKrw = grandTotal > 0 || hasPrepaid;

  return {
    carTotal,
    reimburseTotal,
    grandTotal,
    krwTotal,
    prepaid,
    change,
    carTotalCny,
    reimburseTotalCny,
    grandTotalCny,
    prepaidCny,
    changeCny,
    hasCny,
    hasKrw,
    rmbAmount,
    pendingCount,
    dayMap,
  };
}
