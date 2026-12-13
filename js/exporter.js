import { DEFAULT_RATES, getVehiclePreset, getVehicleRates } from './model.js';
import {
  buildDayExpenseSummary,
  calcTripTotals,
  formatMan,
  formatRmb,
  isActiveExpense,
  resolveCarCurrency,
  resolveOvertimeHours,
  roundCny,
  roundMan,
  sumParking,
} from './calc.js';

const SHORT_CATEGORY_MAP = {
  '购物/衣服': '衣服',
  '酒店/退房': '退房',
  '美容/预约': '美容',
  '现金垫付': '现金',
};

function formatCompactExcelSummary(expenses, dayNote, extraPrefix = '') {
  const parts = [];
  if (extraPrefix) parts.push(extraPrefix);
  if (Array.isArray(expenses) && expenses.length > 0) {
    const groups = new Map();
    for (const exp of expenses) {
      if (!isActiveExpense(exp)) continue;
      const currency = exp.currency === 'CNY' ? 'CNY' : 'KRW';
      const rawKey = (exp.category || exp.item || '其他').trim();
      const key = SHORT_CATEGORY_MAP[rawKey] || rawKey;
      const mapKey = `${currency}:${key}`;
      const cur = groups.get(mapKey) || { key, currency, amount: 0, count: 0 };
      cur.amount = currency === 'CNY' ? roundCny(cur.amount + Number(exp.amount)) : roundMan(cur.amount + Number(exp.amount));
      cur.count += 1;
      groups.set(mapKey, cur);
    }
    const sorted = [...groups.values()].sort((a, b) => {
      if (a.currency !== b.currency) return a.currency === 'KRW' ? -1 : 1;
      return b.amount - a.amount;
    });
    for (const g of sorted) {
      const amtText = g.currency === 'CNY' ? formatRmb(g.amount) : formatMan(g.amount);
      parts.push(g.count > 1 ? `${g.key}(${g.count}笔) ${amtText}` : `${g.key} ${amtText}`);
    }
  }

  // Wrap lines cleanly at ~22 chars so Excel auto-expands row height without clipping
  const lines = [];
  let curLine = '';
  for (const part of parts) {
    if (!curLine) {
      curLine = part;
    } else if (curLine.length + 3 + part.length <= 24) {
      curLine = `${curLine} · ${part}`;
    } else {
      lines.push(curLine);
      curLine = part;
    }
  }
  if (curLine) lines.push(curLine);
  if (dayNote) {
    lines.push(lines.length > 0 ? `注：${dayNote}` : dayNote);
  }
  return lines.join('\n');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function buildBillExport(trip, dayRecords = [], expenses = [], receipts = []) {
  const rates = { ...DEFAULT_RATES, ...(trip?.rates || {}) };
  const sortedDays = [...dayRecords].sort((a, b) => {
    const dc = String(a.date).localeCompare(String(b.date));
    if (dc !== 0) return dc;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });

  const receiptById = new Map(receipts.map((r) => [r.id, r]));
  const assignedReceiptCode = new Map(); // internal receipt.id -> 'P01'
  const receiptMetaAgg = new Map(); // 'P01' -> { id, date, titles: [], amount, receipt }

  function registerReceipt(internalId, date, fallbackTitle, amount) {
    if (!internalId || !receiptById.has(internalId)) return null;
    let code = assignedReceiptCode.get(internalId);
    if (!code) {
      code = `P${pad2(assignedReceiptCode.size + 1)}`;
      assignedReceiptCode.set(internalId, code);
      const rc = receiptById.get(internalId);
      receiptMetaAgg.set(code, {
        id: code,
        date: rc.date || date || '',
        titles: rc.title ? [rc.title] : [],
        amount: 0,
        receipt: rc,
      });
    }
    const agg = receiptMetaAgg.get(code);
    if (fallbackTitle && !agg.titles.includes(fallbackTitle)) {
      agg.titles.push(fallbackTitle);
    }
    if (Number.isFinite(Number(amount))) {
      agg.amount = roundMan(agg.amount + Number(amount));
    }
    return code;
  }

  const totals = calcTripTotals(trip, sortedDays, expenses);
  const activeExpenses = expenses.filter(isActiveExpense);
  const pendingCount = totals.pendingCount;

  // Assign expenses to day rows (or create virtual day rows for orphan expense dates)
  const dayDateById = new Map(sortedDays.map((d) => [d.id, d.date]));
  const firstDayByDate = new Map();
  for (const d of sortedDays) {
    if (!firstDayByDate.has(d.date)) firstDayByDate.set(d.date, d.id);
  }

  const rowExpensesMap = new Map(sortedDays.map((d) => [d.id, []]));
  const orphanByDate = new Map();

  for (const exp of activeExpenses) {
    const matchesOwnDate =
      exp.dayRecordId &&
      dayDateById.has(exp.dayRecordId) &&
      (!exp.date || dayDateById.get(exp.dayRecordId) === exp.date);
    const targetId =
      (matchesOwnDate ? exp.dayRecordId : null) ||
      (exp.date && firstDayByDate.has(exp.date) ? firstDayByDate.get(exp.date) : null);
    if (targetId) {
      rowExpensesMap.get(targetId).push(exp);
    } else {
      const dateKey = exp.date || sortedDays[0]?.date || new Date().toISOString().slice(0, 10);
      if (!orphanByDate.has(dateKey)) orphanByDate.set(dateKey, []);
      orphanByDate.get(dateKey).push(exp);
    }
  }

  // Register parking receipts first or in chronological order alongside expenses
  const allRows = [];
  for (const d of sortedDays) {
    const rowExps = rowExpensesMap.get(d.id) || [];
    const reimb = roundMan(rowExps.filter((e) => e.currency !== 'CNY').reduce((s, e) => s + Number(e.amount), 0));
    const reimbCny = roundCny(rowExps.filter((e) => e.currency === 'CNY').reduce((s, e) => s + Number(e.amount), 0));
    const parkingTotal = sumParking(d.parkingItems);
    const carCurrency = resolveCarCurrency(d, trip);
    const isCnyCar = carCurrency === 'CNY';

    for (const p of d.parkingItems || []) {
      if (p.receiptId) {
        registerReceipt(p.receiptId, d.date, p.note || '停车费', Number(p.amount) || 0);
      }
    }

    const airportCny = isCnyCar && d.airport !== null && d.airport !== undefined ? roundCny(d.airport) : null;
    const charterCny = isCnyCar && d.charter !== null && d.charter !== undefined ? roundCny(d.charter) : null;
    const overtimeCny = isCnyCar && d.overtime !== null && d.overtime !== undefined ? roundCny(d.overtime) : null;
    const carCnyTotal = roundCny((airportCny || 0) + (charterCny || 0) + (overtimeCny || 0));
    const cnyCarPrefix = carCnyTotal > 0 ? `车费${formatRmb(carCnyTotal)}` : '';

    const summary = formatCompactExcelSummary(rowExps, d.note, cnyCarPrefix);

    const timeRange = d.startTime && d.endTime ? `${d.startTime}-${d.endTime}` : d.startTime || d.endTime || '';
    const tripCurrency = trip?.carCurrency === 'CNY' ? 'CNY' : 'KRW';
    const rowRates =
      d.vehicleType && d.vehicleType !== trip?.vehicleType
        ? getVehicleRates(d.vehicleType, carCurrency)
        : carCurrency !== tripCurrency
          ? getVehicleRates(d.vehicleType || trip?.vehicleType, carCurrency)
          : rates;
    const overtimeHours = resolveOvertimeHours(d, rowRates);
    const row = {
      date: d.date,
      carCurrency,
      airport: !isCnyCar && d.airport !== null && d.airport !== undefined ? roundMan(d.airport) : null,
      charter: !isCnyCar && d.charter !== null && d.charter !== undefined ? roundMan(d.charter) : null,
      airportCny,
      charterCny,
      overtimeHours: overtimeHours || null,
      overtime: !isCnyCar && d.overtime !== null && d.overtime !== undefined ? roundMan(d.overtime) : null,
      overtimeCny,
      time: timeRange || null,
      parking: parkingTotal > 0 ? parkingTotal : null,
      summary: summary || null,
      reimburse: reimb > 0 ? reimb : null,
      reimburseCny: reimbCny > 0 ? reimbCny : null,
      driver: d.driver || trip?.defaultDriver || null,
    };
    allRows.push(row);
  }

  for (const [dateKey, exps] of [...orphanByDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const reimb = roundMan(exps.filter((e) => e.currency !== 'CNY').reduce((s, e) => s + Number(e.amount), 0));
    const reimbCny = roundCny(exps.filter((e) => e.currency === 'CNY').reduce((s, e) => s + Number(e.amount), 0));
    allRows.push({
      date: dateKey,
      carCurrency: trip?.carCurrency === 'CNY' ? 'CNY' : 'KRW',
      airport: null,
      charter: null,
      airportCny: null,
      charterCny: null,
      overtimeHours: null,
      overtime: null,
      overtimeCny: null,
      time: null,
      parking: null,
      summary: buildDayExpenseSummary(exps) || null,
      reimburse: reimb > 0 ? reimb : null,
      reimburseCny: reimbCny > 0 ? reimbCny : null,
      driver: trip?.defaultDriver || null,
    });
  }

  allRows.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  if (allRows.length === 0) {
    const fallbackDate = expenses[0]?.date || new Date().toISOString().slice(0, 10);
    allRows.push({
      date: fallbackDate,
      airport: null,
      charter: null,
      overtimeHours: null,
      overtime: null,
      time: null,
      parking: null,
      summary: null,
      reimburse: null,
      driver: trip?.defaultDriver || null,
    });
  }

  const sortedActiveExpenses = [...activeExpenses].sort((a, b) => {
    const dc = String(a.date).localeCompare(String(b.date));
    if (dc !== 0) return dc;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });

  const exportedExpenses = sortedActiveExpenses.map((e) => {
    const isCny = e.currency === 'CNY';
    const rcCode = registerReceipt(e.receiptId, e.date, e.item || e.category, isCny ? 0 : e.amount);
    const noteParts = [];
    if (e.paymentMethod && e.paymentMethod !== '刷卡') noteParts.push(e.paymentMethod);
    if (e.note) noteParts.push(e.note);
    return {
      date: e.date,
      category: e.category || '其他',
      item: e.item || e.category || '代付消费',
      amount: isCny ? roundCny(e.amount) : roundMan(e.amount),
      currency: isCny ? 'CNY' : 'KRW',
      note: noteParts.join(' · ') || null,
      receiptId: rcCode || null,
    };
  });

  const exportedReceipts = [];
  const receiptFiles = [];
  for (const [code, agg] of receiptMetaAgg.entries()) {
    const filename = `receipts/${code}.jpg`;
    exportedReceipts.push({
      id: code,
      date: agg.date,
      title: agg.titles.slice(0, 3).join(' / ') || '消费凭证',
      amount: agg.amount > 0 ? agg.amount : null,
      imagePath: filename,
    });
    receiptFiles.push({
      id: code,
      filename,
      receipt: agg.receipt,
    });
  }

  const title = (trip?.title || '行程账单').trim();
  const safeSheetName =
    title
      .replace(/[:\\/?*[\]']/g, '.')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 31) || '账单';
  const preset = trip?.vehicleType ? getVehiclePreset(trip.vehicleType) : null;
  const vehiclePrefix = preset ? `车型：${preset.name} | ` : '';
  const isCnyTrip = trip?.carCurrency === 'CNY';
  const subtitle = isCnyTrip
    ? `${vehiclePrefix}接送机 ${formatRmb(rates.airport)}/次 · 包车 ${formatRmb(rates.charter)}/天（含${rates.baseHours}小时） · 超时 ${formatRmb(rates.overtimePerHour)}/小时 | 车费人民币 · 现场费用万韩元`
    : `${vehiclePrefix}接送机 ${formatMan(rates.airport)}万/次 · 包车 ${formatMan(rates.charter)}万/天（含${rates.baseHours}小时，5小时以上按1天算） · 超时 ${formatMan(rates.overtimePerHour)}万/小时 | 单位：万韩元`;

  const warnings = [];
  if (pendingCount > 0) {
    warnings.push(`注意：尚有 ${pendingCount} 笔“待补填金额”的凭证草稿未计入本账单，请核对后补齐。`);
  }

  const footnoteParts = [];
  if (trip?.footnote) footnoteParts.push(trip.footnote);
  const hasReimburse = exportedExpenses.length > 0;
  const hasPrepaid = totals.prepaid !== null;
  if (hasPrepaid && !hasReimburse) {
    const changeLabel = totals.change >= 0 ? `应找零 ${formatMan(totals.change)}万` : `尚需补付 ${formatMan(Math.abs(totals.change))}万`;
    footnoteParts.push(`结算说明：已预付 ${formatMan(totals.prepaid)}万，应收 ${formatMan(totals.grandTotal)}万，${changeLabel}。`);
  }
  if ((!hasPrepaid || !hasReimburse) && warnings.length > 0) {
    footnoteParts.push(warnings.join(' '));
  }

  const billJson = {
    title,
    subtitle,
    sheetName: safeSheetName,
    rows: allRows,
    expenses: exportedExpenses,
    receipts: exportedReceipts,
    rmbAmount: totals.rmbAmount,
    carCurrency: isCnyTrip ? 'CNY' : 'KRW',
    cnyTotals: totals.hasCny
      ? {
          carTotalCny: totals.carTotalCny,
          reimburseTotalCny: totals.reimburseTotalCny,
          grandTotalCny: totals.grandTotalCny,
          prepaidCny: totals.prepaidCny,
          changeCny: totals.changeCny,
        }
      : null,
    settlement:
      hasPrepaid || warnings.length > 0
        ? {
            prepaid: hasPrepaid ? totals.prepaid : null,
            warning: warnings.join(' ') || null,
          }
        : null,
    footnote: footnoteParts.join('  ') || null,
  };

  return {
    billJson,
    receiptFiles,
    pendingCount,
    warnings,
  };
}

export function buildBackupJson(trip, dayRecords = [], expenses = [], receiptsMeta = []) {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      trip,
      dayRecords,
      expenses,
      receiptsMeta: receiptsMeta.map((r) => ({
        id: r.id,
        tripId: r.tripId,
        date: r.date,
        title: r.title,
        width: r.width || 0,
        height: r.height || 0,
        createdAt: r.createdAt || null,
        dataUrl: r.dataUrl || null,
        thumbDataUrl: r.thumbDataUrl || '',
      })),
    },
    null,
    2
  );
}

export function parseBackupJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.trip || !parsed.trip.id) {
    throw new Error('备份文件缺少有效的行程数据（trip）');
  }
  return {
    trip: parsed.trip,
    dayRecords: Array.isArray(parsed.dayRecords) ? parsed.dayRecords : [],
    expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
    receiptsMeta: Array.isArray(parsed.receiptsMeta) ? parsed.receiptsMeta : [],
  };
}
