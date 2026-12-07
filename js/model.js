export const VEHICLE_PRESETS = Object.freeze([
  Object.freeze({ id: 'carnival', name: '起亚 Carnival', shortName: 'Carnival', airport: 9, charter: 30, baseHours: 8, overtimePerHour: 4 }),
  Object.freeze({ id: 'staria', name: '现代 Staria', shortName: 'Staria', airport: 12, charter: 35, baseHours: 8, overtimePerHour: 5 }),
  Object.freeze({ id: 'alphard', name: '丰田 埃尔法', shortName: '埃尔法', airport: 25, charter: 60, baseHours: 8, overtimePerHour: 8 }),
  Object.freeze({ id: 'lm500h', name: '雷克萨斯 LM500h', shortName: 'LM500h', airport: 30, charter: 80, baseHours: 8, overtimePerHour: 10 }),
]);

export function getVehiclePreset(id) {
  return VEHICLE_PRESETS.find((v) => v.id === id) || VEHICLE_PRESETS[0];
}

export const DEFAULT_RATES = Object.freeze({
  airport: 9,
  charter: 30,
  baseHours: 8,
  overtimePerHour: 4,
});

export const EXPENSE_CATEGORIES = Object.freeze([
  '中餐',
  '晚餐',
  '外卖',
  '餐饮',
  '购物/衣服',
  '美容/预约',
  '药店',
  '便利店',
  '酒店/退房',
  '打车',
  '现金垫付',
  '其他',
]);

export const PAYMENT_METHODS = Object.freeze(['刷卡', '现金', '转账']);

export function generateId(prefix = 'id') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function createTrip({
  id = generateId('trip'),
  title = '',
  clientName = '',
  defaultDriver = '',
  vehicleType = 'carnival',
  rates = {},
  prepaid = null,
  rmbAmount = null,
  footnote = '',
  status = 'active',
  createdAt = new Date().toISOString(),
  updatedAt = new Date().toISOString(),
} = {}) {
  const preset = getVehiclePreset(vehicleType);
  return {
    id,
    title: String(title || '').trim(),
    clientName: String(clientName || '').trim(),
    defaultDriver: String(defaultDriver || '').trim(),
    vehicleType: preset.id,
    rates: {
      airport: Number.isFinite(Number(rates?.airport)) ? Number(rates.airport) : preset.airport,
      charter: Number.isFinite(Number(rates?.charter)) ? Number(rates.charter) : preset.charter,
      baseHours: Number.isFinite(Number(rates?.baseHours)) ? Number(rates.baseHours) : preset.baseHours,
      overtimePerHour: Number.isFinite(Number(rates?.overtimePerHour))
        ? Number(rates.overtimePerHour)
        : preset.overtimePerHour,
    },
    prepaid: prepaid === null || prepaid === '' || prepaid === undefined ? null : Number(prepaid),
    rmbAmount:
      rmbAmount === null || rmbAmount === '' || rmbAmount === undefined || !Number.isFinite(Number(rmbAmount))
        ? null
        : Number(rmbAmount),
    footnote: String(footnote || '').trim(),
    status: status === 'settled' ? 'settled' : 'active',
    createdAt,
    updatedAt,
  };
}

export function createDayRecord({
  id = generateId('day'),
  tripId,
  date = todayIsoDate(),
  vehicleType = '',
  startTime = '',
  endTime = '',
  airport = null,
  charter = null,
  overtime = null,
  overtimeHours = null,
  parkingItems = [],
  driver = '',
  note = '',
  createdAt = new Date().toISOString(),
} = {}) {
  return {
    id,
    tripId,
    date: String(date || todayIsoDate()).trim(),
    vehicleType: String(vehicleType || '').trim(),
    startTime: String(startTime || '').trim(),
    endTime: String(endTime || '').trim(),
    airport: airport === null || airport === '' || airport === undefined ? null : Number(airport),
    charter: charter === null || charter === '' || charter === undefined ? null : Number(charter),
    overtime: overtime === null || overtime === '' || overtime === undefined ? null : Number(overtime),
    overtimeHours:
      overtimeHours === null || overtimeHours === '' || overtimeHours === undefined ? null : Number(overtimeHours),
    parkingItems: Array.isArray(parkingItems)
      ? parkingItems.map((p) => ({
          id: p.id || generateId('park'),
          amount: Number(p.amount) || 0,
          method: p.method || '现金',
          note: String(p.note || '').trim(),
          receiptId: p.receiptId || null,
        }))
      : [],
    driver: String(driver || '').trim(),
    note: String(note || '').trim(),
    createdAt,
  };
}

export function createExpense({
  id = generateId('exp'),
  tripId,
  dayRecordId = null,
  date = todayIsoDate(),
  amount = null,
  category = '餐饮',
  item = '',
  paymentMethod = '刷卡',
  note = '',
  receiptId = null,
  isPending = false,
  createdAt = new Date().toISOString(),
} = {}) {
  const numericAmount =
    amount === null || amount === '' || amount === undefined ? null : Number(amount);
  const pendingFlag = Boolean(isPending) || numericAmount === null || !Number.isFinite(numericAmount);
  return {
    id,
    tripId,
    dayRecordId: dayRecordId || null,
    date: String(date || todayIsoDate()).trim(),
    amount: pendingFlag ? null : numericAmount,
    category: String(category || '其他').trim(),
    item: String(item || '').trim(),
    paymentMethod: String(paymentMethod || '刷卡').trim(),
    note: String(note || '').trim(),
    receiptId: receiptId || null,
    isPending: pendingFlag,
    createdAt,
  };
}

export function createReceipt({
  id = generateId('rcpt'),
  tripId,
  date = todayIsoDate(),
  title = '',
  blob = null,
  thumbDataUrl = '',
  width = 0,
  height = 0,
  createdAt = new Date().toISOString(),
} = {}) {
  return {
    id,
    tripId,
    date: String(date || todayIsoDate()).trim(),
    title: String(title || '').trim(),
    blob,
    thumbDataUrl,
    width,
    height,
    createdAt,
  };
}
