import {
  DEFAULT_RATES,
  EXPENSE_CATEGORIES,
  PAYMENT_METHODS,
  VEHICLE_PRESETS,
  createDayRecord,
  createExpense,
  createReceipt,
  createTrip,
  getVehiclePreset,
  getVehicleRates,
  todayIsoDate,
} from './model.js';
import {
  calcTripTotals,
  formatKrw,
  formatMan,
  formatOvertimeHours,
  formatRmb,
  formatTimeRangeInput,
  krwToMan,
  manToKrw,
  parseTimeRange,
  resolveCarCurrency,
  resolveOvertimeHours,
  roundCny,
  roundMan,
  suggestOvertimeFee,
  sumParking,
} from './calc.js';
import { buildBackupJson, buildBillExport, parseBackupJson } from './exporter.js';
import { createZipBlob } from './zip.js';
import {
  deleteDayRecord,
  deleteExpense,
  deleteTripCascade,
  getTripBundle,
  importTripBundle,
  listTrips,
  saveDayRecord,
  saveExpense,
  saveReceipt,
  saveTrip,
} from './db.js';
import { compressReceiptImage } from './image.js';
import {
  renderAllDaysToBlobs,
  renderBillPagesToBlobs,
  renderSingleDayToBlobs,
} from './png-renderer.js';

const state = {
  view: 'trips', // 'trips' | 'trip'
  trips: [],
  filterStatus: 'all', // 'all' | 'active' | 'settled'
  currentTripId: null,
  bundle: null, // { trip, dayRecords, expenses, receipts }
};

const topBar = document.getElementById('topBar');
const mainContent = document.getElementById('mainContent');
const bottomBar = document.getElementById('bottomBar');
const modalBackdrop = document.getElementById('modalBackdrop');
const modalSheet = document.getElementById('modalSheet');
const placeholderFileInput = document.getElementById('placeholderFileInput');
const backupImportInput = document.getElementById('backupImportInput');
const toastEl = document.getElementById('toast');

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const DEAN_SIGNATURE_HTML = `
  <div class="brand-signoff" aria-hidden="true">
    <svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M18 48 C22 24, 28 12, 30 10 C28 24, 25 40, 26 48 M12 24 C28 14, 52 14, 54 28 C56 41, 35 49, 20 45" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M56 38 C64 38, 72 33, 70 29 C67 25, 58 29, 58 37 C58 43, 66 45, 74 39 C80 34, 86 28, 92 29 C96 30, 96 39, 90 42 C84 44, 78 39, 82 33 C85 28, 93 29, 95 36 C96 42, 102 42, 106 35 C109 30, 113 28, 114 35 C115 41, 118 32, 124 30 C129 29, 131 37, 134 40 C138 42, 146 37, 152 32" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="158" cy="39" r="2" fill="currentColor"/>
    </svg>
  </div>
`;

function openModal(html) {
  modalSheet.innerHTML = html;
  modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  modalBackdrop.classList.add('hidden');
  modalSheet.innerHTML = '';
}

modalBackdrop.addEventListener('click', (e) => {
  if (e.target === modalBackdrop) closeModal();
});

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const parts = String(dataUrl || '').split(',');
  if (parts.length < 2) return null;
  const mimeMatch = parts[0].match(/data:([^;]+);base64/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const binStr = atob(parts[1]);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function refreshTrips() {
  state.trips = await listTrips();
  render();
}

async function openTrip(tripId) {
  state.currentTripId = tripId;
  state.bundle = await getTripBundle(tripId);
  if (!state.bundle.trip) {
    state.view = 'trips';
    await refreshTrips();
    return;
  }
  state.view = 'trip';
  render();
}

async function reloadCurrentTrip() {
  if (!state.currentTripId) return;
  state.bundle = await getTripBundle(state.currentTripId);
  render();
}

// ============================================================================
// RENDERERS
// ============================================================================

function render() {
  if (state.view === 'trips') {
    renderTripsView();
  } else {
    renderTripDetailView();
  }
}

function renderTripsView() {
  topBar.innerHTML = `
    <div style="min-width: 0;">
      <h1>韩国行程代付记账</h1>
    </div>
  `;

  bottomBar.innerHTML = `
    <div class="bottom-home-grid">
      <button type="button" class="bottom-home-btn" data-action="import-backup">导入备份</button>
      <button type="button" class="bottom-home-btn primary" data-action="new-trip">＋ 新行程</button>
    </div>
  `;

  const filtered = state.trips.filter((t) =>
    state.filterStatus === 'all' ? true : t.status === state.filterStatus
  );

  const filterBar = `
    <div class="pill-group" style="margin-bottom: 12px;">
      <button class="pill ${state.filterStatus === 'all' ? 'active' : ''}" data-filter="all">全部 (${state.trips.length})</button>
      <button class="pill ${state.filterStatus === 'active' ? 'active' : ''}" data-filter="active">进行中</button>
      <button class="pill ${state.filterStatus === 'settled' ? 'active' : ''}" data-filter="settled">已结清</button>
    </div>
  `;

  if (filtered.length === 0) {
    mainContent.innerHTML = `
      ${filterBar}
      <div class="card empty-state">
        <div class="empty-icon">🧾</div>
        <div class="empty-title">还没有行程账本</div>
        <button class="btn btn-primary" id="btnEmptyNewTrip">＋ 新建行程</button>
      </div>
      ${DEAN_SIGNATURE_HTML}
    `;
    document.getElementById('btnEmptyNewTrip').onclick = () => openTripModal();
  } else {
    mainContent.innerHTML = `
      ${filterBar}
      ${filtered
        .map(
          (t) => `
        <div class="card trip-card" data-open-trip="${escapeHtml(t.id)}">
          <div class="trip-card-head">
            <div class="trip-title">${escapeHtml(t.title || '未命名行程')}</div>
            <span class="badge ${t.status === 'settled' ? 'settled' : ''}">${t.status === 'settled' ? '已结清' : '进行中'}</span>
          </div>
          <div class="trip-meta">
            ${t.clientName ? `<span>客户：${escapeHtml(t.clientName)}</span>` : ''}
            ${t.defaultDriver ? `<span>默认司机：${escapeHtml(t.defaultDriver)}</span>` : ''}
            ${t.carCurrency === 'CNY' ? `<span>车费：人民币</span>` : ''}
            ${t.prepaid !== null && t.prepaid !== undefined ? `<span>韩元预付：${formatMan(t.prepaid)}万</span>` : ''}
            ${t.prepaidCny !== null && t.prepaidCny !== undefined ? `<span>人民币预付：${formatRmb(t.prepaidCny)}</span>` : ''}
            ${t.rmbAmount !== null && t.rmbAmount !== undefined && Number.isFinite(Number(t.rmbAmount)) ? `<span class="trip-rmb-tag">实收：${formatRmb(t.rmbAmount)}</span>` : ''}
          </div>
        </div>
      `
        )
        .join('')}
      ${DEAN_SIGNATURE_HTML}
    `;
  }

  mainContent.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.onclick = () => {
      state.filterStatus = btn.dataset.filter;
      render();
    };
  });
  mainContent.querySelectorAll('[data-open-trip]').forEach((el) => {
    el.onclick = () => openTrip(el.dataset.openTrip);
  });
}

function renderTripDetailView() {
  const { trip, dayRecords, expenses, receipts } = state.bundle;
  const totals = calcTripTotals(trip, dayRecords, expenses);
  const receiptMap = new Map(receipts.map((r) => [r.id, r]));

  const topSubParts = [];
  if (trip.clientName) topSubParts.push(`客户 ${escapeHtml(trip.clientName)}`);
  if (totals.hasCny) {
    topSubParts.push(`人民币 ${formatRmb(totals.grandTotalCny)}`);
    if (totals.grandTotal > 0) topSubParts.push(`韩元 ${formatKrw(totals.krwTotal)}`);
  } else {
    topSubParts.push(formatKrw(totals.krwTotal));
  }
  if (totals.rmbAmount !== null) topSubParts.push(`实收 ${formatRmb(totals.rmbAmount)}`);

  topBar.innerHTML = `
    <div style="min-width: 0;">
      <h1>${escapeHtml(trip.title || '行程账单')}</h1>
      <div class="top-bar-sub">${topSubParts.join(' · ')}</div>
    </div>
  `;

  bottomBar.innerHTML = `
    <div class="bottom-sub-row">
      <button type="button" class="bottom-sub-btn" data-action="back-trips">← 返回行程列表</button>
      <button type="button" class="bottom-sub-btn" data-action="trip-settings">⚙ 行程设置</button>
    </div>
    <div class="bottom-main-grid">
      <button type="button" class="action-btn primary" data-action="open-expense">
        <span class="action-icon">＋</span>
        <span>记代付</span>
      </button>
      <button type="button" class="action-btn" data-action="quick-placeholder">
        <span class="action-icon">📷</span>
        <span>先传图</span>
      </button>
      <button type="button" class="action-btn" data-action="open-day">
        <span class="action-icon">🚗</span>
        <span>用车/停车</span>
      </button>
      <button type="button" class="action-btn accent" data-action="open-export">
        <span class="action-icon">📤</span>
        <span>导出账单</span>
      </button>
    </div>
  `;

  const kpiBoxes = totals.hasCny
    ? [
        { label: '人民币合计（车费等）', value: formatRmb(totals.grandTotalCny), cls: '', highlight: true },
        { label: '韩元合计（停车/代付）', value: `${formatMan(totals.grandTotal)}万`, cls: '', highlight: false },
        totals.prepaidCny !== null
          ? {
              label: totals.changeCny >= 0 ? '人民币应找零' : '人民币尚需补付',
              value: formatRmb(Math.abs(totals.changeCny)),
              cls: totals.changeCny >= 0 ? 'green' : 'red',
              highlight: false,
            }
          : { label: '折合韩元金额', value: formatKrw(totals.krwTotal), cls: '', highlight: false },
        totals.prepaid !== null
          ? {
              label: totals.change >= 0 ? '韩元应找零（万）' : '韩元尚需补付（万）',
              value: formatMan(Math.abs(totals.change)),
              cls: totals.change >= 0 ? 'green' : 'red',
              highlight: false,
            }
          : { label: '韩元代付合计（万）', value: formatMan(totals.reimburseTotal), cls: '', highlight: false },
      ]
    : [
        { label: '用车合计（万）', value: formatMan(totals.carTotal), cls: '', highlight: false },
        { label: '代付合计（万）', value: formatMan(totals.reimburseTotal), cls: '', highlight: false },
        { label: '应收总计（万）', value: formatMan(totals.grandTotal), cls: '', highlight: true },
        totals.prepaid !== null
          ? {
              label: totals.change >= 0 ? '预付后应找零（万）' : '尚需补付（万）',
              value: formatMan(Math.abs(totals.change)),
              cls: totals.change >= 0 ? 'green' : 'red',
              highlight: false,
            }
          : {
              label: '折合韩元总额',
              value: formatKrw(totals.krwTotal),
              cls: '',
              highlight: false,
            },
      ];

  const pendingItems = expenses.filter((e) => e.isPending);
  const pendingHtml =
    pendingItems.length > 0
      ? `
      <div class="pending-banner">
        <span>⚠️ 有 ${pendingItems.length} 笔截图待补填金额</span>
        <button class="mini-btn" id="btnFillFirstPending">立刻补填</button>
      </div>
    `
      : '';

  // Group dayRecords and orphan expenses by date
  const dateSet = new Set();
  dayRecords.forEach((d) => dateSet.add(d.date));
  expenses.forEach((e) => dateSet.add(e.date));
  const sortedDates = [...dateSet].sort((a, b) => a.localeCompare(b));

  const dayListHtml =
    sortedDates.length === 0
      ? `
      <div class="card empty-state">
        <div class="empty-icon">🚗</div>
        <div class="empty-title">行程还是空的</div>
      </div>
    `
      : sortedDates
          .map((dateStr) => {
            const rowsForDate = dayRecords
              .filter((d) => d.date === dateStr)
              .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
            const firstRowId = rowsForDate[0]?.id || null;
            const validRowIds = new Set(rowsForDate.map((r) => r.id));

            const rowsHtml = rowsForDate
              .map((d) => {
                const stat = totals.dayMap[d.id] || { car: 0, reimburse: 0, total: 0 };
                const rowExps = expenses.filter(
                  (e) =>
                    e.date === dateStr &&
                    (e.dayRecordId === d.id ||
                      (d.id === firstRowId && (!e.dayRecordId || !validRowIds.has(e.dayRecordId))))
                );
                const parkingSum = sumParking(d.parkingItems);
                const cashPark = sumParking((d.parkingItems || []).filter((p) => p.method === '现金'));

                const rowVehicle = getVehiclePreset(d.vehicleType || trip.vehicleType);
                const rowCarCurrency = resolveCarCurrency(d, trip);
                const isCnyCar = rowCarCurrency === 'CNY';
                const rowRates =
                  d.vehicleType && d.vehicleType !== trip.vehicleType
                    ? getVehicleRates(d.vehicleType, rowCarCurrency)
                    : rowCarCurrency !== (trip.carCurrency === 'CNY' ? 'CNY' : 'KRW')
                      ? getVehicleRates(rowVehicle.id, rowCarCurrency)
                      : trip.rates || DEFAULT_RATES;
                const otHrs = resolveOvertimeHours(d, rowRates);
                const fmtCarAmt = (v) => (isCnyCar ? formatRmb(v) : `${formatMan(v)}万`);

                const chips = [];
                if (d.startTime || d.endTime) chips.push(`时间 <strong>${escapeHtml(d.startTime || '?')}-${escapeHtml(d.endTime || '?')}</strong>`);
                if (d.airport) chips.push(`接送机 <strong>${fmtCarAmt(d.airport)}</strong>`);
                if (d.charter) chips.push(`包车 <strong>${fmtCarAmt(d.charter)}</strong>`);
                if (d.overtime) {
                  chips.push(
                    otHrs
                      ? `超时 <strong>${formatOvertimeHours(otHrs)} · ${fmtCarAmt(d.overtime)}</strong>`
                      : `超时 <strong>${fmtCarAmt(d.overtime)}</strong>`
                  );
                }
                if (parkingSum > 0) {
                  chips.push(`停车 <strong>${formatMan(parkingSum)}万</strong>`);
                }
                const subParts = [];
                if (stat.totalCny > 0) subParts.push(formatRmb(stat.totalCny));
                if (stat.total > 0 || subParts.length === 0) subParts.push(`${formatMan(stat.total)}万`);
                return `
                  <div class="card">
                    <div class="day-row-head">
                      <div>
                        <span class="badge">${escapeHtml(d.driver || trip.defaultDriver || '主车')}</span>
                        <span class="badge badge-subtle">${escapeHtml(rowVehicle.shortName)}</span>
                        <span class="day-subtotal">小计 <strong>${subParts.join(' + ')}</strong></span>
                      </div>
                      <div class="row-inline">
                        <button class="mini-btn" data-add-exp-day="${escapeHtml(d.id)}" data-add-exp-date="${escapeHtml(dateStr)}">＋代付</button>
                        <button class="mini-btn" data-edit-day="${escapeHtml(d.id)}">编辑用车</button>
                      </div>
                    </div>
                    ${chips.length > 0 ? `<div class="chips-row">${chips.map((c) => `<span class="fee-chip">${c}</span>`).join('')}</div>` : ''}
                    ${d.note ? `<div class="day-note">备注：${escapeHtml(d.note)}</div>` : ''}
                    ${renderExpenseItemsHtml(rowExps, receiptMap)}
                  </div>
                `;
              })
              .join('');

            const orphanExps = rowsForDate.length === 0 ? expenses.filter((e) => e.date === dateStr) : [];
            const orphanHtml =
              orphanExps.length > 0
                ? `<div class="card"><div class="day-row-head"><span class="badge">仅代付记录</span><button class="mini-btn" data-add-day-date="${escapeHtml(dateStr)}">＋补录用车</button></div>${renderExpenseItemsHtml(orphanExps, receiptMap)}</div>`
                : '';

            return `
              <div class="day-group-header">
                <div class="day-date-title">📅 ${escapeHtml(dateStr)}</div>
                <div class="row-inline" style="gap: 6px;">
                  <button class="mini-btn" data-export-day="${escapeHtml(dateStr)}">📸 存当日图</button>
                  <button class="mini-btn" data-add-day-date="${escapeHtml(dateStr)}">＋ 加一台车/司机</button>
                </div>
              </div>
              ${rowsHtml}
              ${orphanHtml}
            `;
          })
          .join('');

  mainContent.innerHTML = `
    <div class="kpi-grid">
      ${kpiBoxes
        .map(
          (k) => `
        <div class="kpi-box${k.highlight ? ' highlight' : ''}">
          <div class="kpi-label">${k.label}</div>
          <div class="kpi-value ${k.cls}${String(k.value).length > 9 ? ' compact' : ''}">${k.value}</div>
        </div>
      `
        )
        .join('')}
    </div>
    ${pendingHtml}
    ${dayListHtml}
    ${DEAN_SIGNATURE_HTML}
  `;

  if (pendingItems.length > 0) {
    document.getElementById('btnFillFirstPending').onclick = () => openExpenseModal(pendingItems[0]);
  }
  mainContent.querySelectorAll('[data-edit-day]').forEach((btn) => {
    btn.onclick = () => {
      const rec = dayRecords.find((d) => d.id === btn.dataset.editDay);
      if (rec) openDayModal(rec);
    };
  });
  mainContent.querySelectorAll('[data-add-day-date]').forEach((btn) => {
    btn.onclick = () => openDayModal(null, btn.dataset.addDayDate);
  });
  mainContent.querySelectorAll('[data-export-day]').forEach((btn) => {
    btn.onclick = async () => {
      const dateStr = btn.dataset.exportDay;
      const dayPending = expenses.filter((e) => e.date === dateStr && e.isPending).length;
      if (dayPending > 0 && !confirm(`${dateStr} 仍有 ${dayPending} 笔待补填截图。是否跳过它们继续生成当日对账图？`)) {
        return;
      }
      showToast(`正在生成 ${dateStr} 当日对账图…`);
      try {
        const pages = await renderSingleDayToBlobs(trip, dayRecords, expenses, receipts, dateStr, {
          includeReceipts: true,
        });
        openPngPreviewModal(pages, `${dateStr} 当日对账图`);
      } catch (err) {
        showToast(`生成失败：${err.message}`);
      }
    };
  });
  mainContent.querySelectorAll('[data-add-exp-day]').forEach((btn) => {
    btn.onclick = () => openExpenseModal(null, btn.dataset.addExpDate, btn.dataset.addExpDay);
  });
  mainContent.querySelectorAll('[data-edit-exp]').forEach((el) => {
    el.onclick = () => {
      const exp = expenses.find((e) => e.id === el.dataset.editExp);
      if (exp) openExpenseModal(exp);
    };
  });
}

function renderExpenseItemsHtml(exps, receiptMap) {
  if (!exps || exps.length === 0) return '';
  return `
    <div class="expense-list">
      ${exps
        .map((e) => {
          const rc = e.receiptId ? receiptMap.get(e.receiptId) : null;
          return `
            <div class="expense-item ${e.isPending ? 'pending' : ''}" data-edit-exp="${escapeHtml(e.id)}">
              ${rc?.thumbDataUrl ? `<img class="expense-thumb" src="${rc.thumbDataUrl}" alt="凭证" />` : ''}
              <div class="expense-info">
                <div class="expense-title">
                  ${e.isPending ? '<span class="badge warn" style="margin-right: 4px;">待补填</span>' : ''}
                  ${escapeHtml(e.item || e.category || '代付消费')}
                </div>
                <div class="expense-sub">
                  ${escapeHtml(e.category)} · ${escapeHtml(e.paymentMethod || '刷卡')}${e.note ? ` · ${escapeHtml(e.note)}` : ''}${rc ? ' · 📎已附截图' : ''}
                </div>
              </div>
              <div class="expense-amount">${e.isPending ? '待填' : e.currency === 'CNY' ? formatRmb(e.amount) : `${formatMan(e.amount)}万`}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

// ============================================================================
// MODALS: TRIP / DAY / EXPENSE / EXPORT
// ============================================================================

function openTripModal(existing = null) {
  const t = existing ? { ...existing, rates: { ...existing.rates } } : createTrip({ title: '' });
  let selectedVehicle = t.vehicleType || 'carnival';
  let selectedCurrency = t.carCurrency === 'CNY' ? 'CNY' : 'KRW';

  function renderTripForm() {
    const isCny = selectedCurrency === 'CNY';
    const unitLabel = isCny ? '¥' : '万';
    openModal(`
      <div class="modal-header">
        <h2>${existing ? '行程设置' : '新建行程账本'}</h2>
        <button class="mini-btn" id="btnCloseModal">关闭</button>
      </div>
      <div class="form-group">
        <label>行程标题 *</label>
        <input class="input" id="fTripTitle" value="${escapeHtml(t.title)}" />
      </div>
      <div class="form-group">
        <label>默认车费币种</label>
        <div class="pill-group">
          <button type="button" class="pill ${!isCny ? 'active' : ''}" data-trip-cur="KRW">韩元（万）</button>
          <button type="button" class="pill ${isCny ? 'active' : ''}" data-trip-cur="CNY">人民币（¥）</button>
        </div>
      </div>
      <div class="form-group">
        <label>默认使用车型</label>
        <div class="pill-group">
          ${VEHICLE_PRESETS.map((v) => {
            const vr = getVehicleRates(v.id, selectedCurrency);
            const tag = isCny ? `¥${vr.airport}/${vr.charter}/${vr.overtimePerHour}` : `${vr.airport}/${vr.charter}/${vr.overtimePerHour}万`;
            return `<button type="button" class="pill ${selectedVehicle === v.id ? 'active' : ''}" data-trip-veh="${v.id}">${escapeHtml(v.shortName)} (${tag})</button>`;
          }).join('')}
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>客户/对象名</label>
          <input class="input" id="fTripClient" value="${escapeHtml(t.clientName)}" />
        </div>
        <div class="form-group">
          <label>默认司机名</label>
          <input class="input" id="fTripDriver" value="${escapeHtml(t.defaultDriver)}" />
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>韩元预付（万）</label>
          <input class="input" type="number" step="any" id="fTripPrepaid" value="${t.prepaid ?? ''}" />
        </div>
        <div class="form-group">
          <label>人民币预付（¥）</label>
          <input class="input" type="number" step="any" id="fTripPrepaidCny" value="${t.prepaidCny ?? ''}" />
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>行程状态</label>
          <select class="select" id="fTripStatus">
            <option value="active" ${t.status === 'active' ? 'selected' : ''}>进行中</option>
            <option value="settled" ${t.status === 'settled' ? 'selected' : ''}>已结清</option>
          </select>
        </div>
        <div class="form-group">
          <label>基本工时（小时）</label>
          <input class="input" type="number" step="any" id="fRateHours" value="${t.rates.baseHours}" />
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>接送机默认（${unitLabel}）</label>
          <input class="input" type="number" step="any" id="fRateAirport" value="${t.rates.airport}" />
        </div>
        <div class="form-group">
          <label>包车默认（${unitLabel}/天）</label>
          <input class="input" type="number" step="any" id="fRateCharter" value="${t.rates.charter}" />
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>超时单价（${unitLabel}/小时）</label>
          <input class="input" type="number" step="any" id="fRateOvertime" value="${t.rates.overtimePerHour}" />
        </div>
        <div class="form-group">
          <label>最终人民币实收（¥）</label>
          <input class="input" type="number" step="any" inputmode="decimal" id="fTripRmb" value="${t.rmbAmount ?? ''}" />
        </div>
      </div>
      <div class="form-group">
        <label>账单底部备注</label>
        <input class="input" id="fTripFootnote" value="${escapeHtml(t.footnote)}" />
      </div>
      <div class="btn-row">
        ${existing ? '<button class="btn btn-danger" id="btnDeleteTrip" style="flex: 0 0 96px;">删除</button>' : ''}
        <button class="btn btn-primary" id="btnSaveTrip">保存行程</button>
      </div>
    `);

    const syncTripInputs = () => {
      t.title = document.getElementById('fTripTitle').value;
      t.clientName = document.getElementById('fTripClient').value;
      t.defaultDriver = document.getElementById('fTripDriver').value;
      const prepaidRaw = document.getElementById('fTripPrepaid').value.trim();
      t.prepaid = prepaidRaw === '' ? null : Number(prepaidRaw);
      const prepaidCnyRaw = document.getElementById('fTripPrepaidCny').value.trim();
      t.prepaidCny = prepaidCnyRaw === '' ? null : Number(prepaidCnyRaw);
      const rmbRaw = document.getElementById('fTripRmb').value.trim();
      t.rmbAmount = rmbRaw === '' ? null : Number(rmbRaw);
      t.status = document.getElementById('fTripStatus').value;
      t.footnote = document.getElementById('fTripFootnote').value;
      const fallbackRates = getVehicleRates(selectedVehicle, selectedCurrency);
      t.rates = {
        airport: Number(document.getElementById('fRateAirport').value) || fallbackRates.airport,
        charter: Number(document.getElementById('fRateCharter').value) || fallbackRates.charter,
        baseHours: Number(document.getElementById('fRateHours').value) || fallbackRates.baseHours,
        overtimePerHour: Number(document.getElementById('fRateOvertime').value) || fallbackRates.overtimePerHour,
      };
    };

    document.getElementById('btnCloseModal').onclick = closeModal;
    modalSheet.querySelectorAll('[data-trip-cur]').forEach((btn) => {
      btn.onclick = () => {
        syncTripInputs();
        selectedCurrency = btn.dataset.tripCur === 'CNY' ? 'CNY' : 'KRW';
        t.carCurrency = selectedCurrency;
        t.rates = getVehicleRates(selectedVehicle, selectedCurrency);
        renderTripForm();
      };
    });
    modalSheet.querySelectorAll('[data-trip-veh]').forEach((btn) => {
      btn.onclick = () => {
        syncTripInputs();
        selectedVehicle = btn.dataset.tripVeh;
        t.vehicleType = selectedVehicle;
        t.rates = getVehicleRates(selectedVehicle, selectedCurrency);
        renderTripForm();
      };
    });

    document.getElementById('btnSaveTrip').onclick = async () => {
      syncTripInputs();
      const title = t.title.trim();
      if (!title) {
        showToast('请先填写行程标题');
        return;
      }
      const updated = createTrip({
        ...t,
        title,
        vehicleType: selectedVehicle,
        carCurrency: selectedCurrency,
      });
      await saveTrip(updated);
      closeModal();
      showToast(existing ? '行程设置已更新' : '新行程已创建');
      if (existing && state.view === 'trip') {
        await reloadCurrentTrip();
      } else {
        await openTrip(updated.id);
      }
    };

    if (existing) {
      document.getElementById('btnDeleteTrip').onclick = async () => {
        if (!confirm(`确定删除行程「${existing.title}」及其全部记录和截图吗？此操作不可撤销。`)) return;
        await deleteTripCascade(existing.id);
        closeModal();
        state.view = 'trips';
        state.currentTripId = null;
        await refreshTrips();
        showToast('行程已删除');
      };
    }
  }

  renderTripForm();
}

function openDayModal(existing = null, defaultDate = null) {
  const { trip } = state.bundle;
  const defaultVeh = getVehiclePreset(trip.vehicleType || 'carnival');
  const defaultCur = trip.carCurrency === 'CNY' ? 'CNY' : 'KRW';
  const defaultRates = getVehicleRates(defaultVeh.id, defaultCur);
  const rec = existing
    ? { ...existing, parkingItems: (existing.parkingItems || []).map((p) => ({ ...p })) }
    : createDayRecord({
        tripId: trip.id,
        date: defaultDate || todayIsoDate(),
        vehicleType: defaultVeh.id,
        carCurrency: defaultCur,
        charter: defaultRates.charter,
        driver: defaultDate ? '' : trip.defaultDriver,
      });

  let parkingItems = rec.parkingItems;
  let timeRangeText = rec.startTime && rec.endTime ? `${rec.startTime}-${rec.endTime}` : rec.startTime || '';

  function getActiveCurrency() {
    return resolveCarCurrency(rec, trip);
  }

  function getActiveRates() {
    return getVehicleRates(rec.vehicleType || trip.vehicleType || 'carnival', getActiveCurrency());
  }

  function renderDayForm() {
    const activeVeh = getVehiclePreset(rec.vehicleType || trip.vehicleType || 'carnival');
    const activeCurrency = getActiveCurrency();
    const isCny = activeCurrency === 'CNY';
    const unitLabel = isCny ? '¥' : '万';
    const activeRates = getActiveRates();
    const apQuickVals = isCny ? [450, 600, 1200, 1500] : [9, 12, 25, 30];
    const chQuickVals = isCny ? [1500, 1800, 3000, 4000] : [30, 35, 60, 80];
    const fmtCarFee = (v) => (isCny ? formatRmb(v) : `${formatMan(v)}万`);
    const parsedTime = parseTimeRange(timeRangeText);
    const otHint = suggestOvertimeFee(parsedTime.startTime, parsedTime.endTime, activeRates);
    openModal(`
      <div class="modal-header">
        <h2>${existing ? '编辑用车与停车' : '记每日用车 / 加司机'}</h2>
        <button class="mini-btn" id="btnCloseModal">关闭</button>
      </div>
      <div class="form-group">
        <label>车费计价币种</label>
        <div class="pill-group">
          <button type="button" class="pill ${!isCny ? 'active' : ''}" data-day-cur="KRW">韩元（万）</button>
          <button type="button" class="pill ${isCny ? 'active' : ''}" data-day-cur="CNY">人民币（¥）</button>
        </div>
      </div>
      <div class="form-group">
        <label>使用车型（超时 ${isCny ? `¥${activeRates.overtimePerHour}` : `${activeRates.overtimePerHour}万`}/h）</label>
        <div class="pill-group">
          ${VEHICLE_PRESETS.map(
            (v) =>
              `<button type="button" class="pill ${activeVeh.id === v.id ? 'active' : ''}" data-day-veh="${v.id}">${escapeHtml(v.shortName)}</button>`
          ).join('')}
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>日期</label>
          <input class="input" type="date" id="fDayDate" value="${escapeHtml(rec.date)}" />
        </div>
        <div class="form-group">
          <label>司机</label>
          <input class="input" id="fDayDriver" value="${escapeHtml(rec.driver)}" />
        </div>
      </div>
      <div class="form-group">
        <label>用车时间</label>
        <div class="row-inline">
          <input class="input" id="fDayTimeRange" inputmode="numeric" value="${escapeHtml(timeRangeText)}" style="flex: 1;" />
          ${timeRangeText ? '<button type="button" class="mini-btn" id="btnClearTime" style="padding: 10px 10px;">清空</button>' : ''}
        </div>
      </div>
      <div id="otHintBox" class="ot-hint">
        ${
          otHint
            ? `已识别 ${parsedTime.startTime}-${parsedTime.endTime}（共 ${otHint.hours} 小时）${
                otHint.overtimeHours > 0
                  ? `，超出 ${otHint.overtimeHours} 小时（建议超时费 ${fmtCarFee(otHint.suggestedFee)}） <button type="button" class="mini-btn" id="btnApplyOt">一键填入</button>`
                  : otHint.hours > 5
                    ? '（超过5小时按1天/8小时包车计，未超时）'
                    : '（未超时；注：包车5小时以上按1天计）'
              }`
            : ''
        }
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>接送机（${unitLabel}）</label>
          <div class="pill-group" style="margin-bottom: 6px;">
            ${apQuickVals
              .map(
                (v) =>
                  `<button type="button" class="mini-btn ${activeRates.airport === v ? 'active' : ''}" data-quick-ap="${v}">${isCny ? `+¥${v}` : `+${v}万`}</button>`
              )
              .join('')}
          </div>
          <input class="input" type="number" step="any" id="fDayAirport" value="${rec.airport ?? ''}" />
        </div>
        <div class="form-group">
          <label>包车（${unitLabel}）</label>
          <div class="pill-group" style="margin-bottom: 6px;">
            ${chQuickVals
              .map(
                (v) =>
                  `<button type="button" class="mini-btn ${activeRates.charter === v ? 'active' : ''}" data-quick-ch="${v}">${isCny ? `+¥${v}` : `+${v}万`}</button>`
              )
              .join('')}
          </div>
          <input class="input" type="number" step="any" id="fDayCharter" value="${rec.charter ?? ''}" />
        </div>
      </div>
      <div class="row-2">
        <div class="form-group">
          <label>超时小时 (h)</label>
          <input class="input" type="number" step="any" inputmode="decimal" id="fDayOvertimeHours" value="${
            rec.overtimeHours !== null && rec.overtimeHours !== undefined
              ? rec.overtimeHours
              : rec.overtime
                ? resolveOvertimeHours(rec, activeRates) ?? ''
                : ''
          }" />
        </div>
        <div class="form-group">
          <label>超时费（${unitLabel}）</label>
          <input class="input" type="number" step="any" inputmode="decimal" id="fDayOvertime" value="${rec.overtime ?? ''}" />
        </div>
      </div>

      <div class="form-group">
        <label>停车费（万韩元，合计 ${formatMan(sumParking(parkingItems))} 万）</label>
        <div id="parkingList" class="parking-list">
          ${parkingItems
            .map(
              (p, i) => `
            <div class="row-inline parking-row">
              <span class="parking-row-text"><strong>${formatMan(p.amount)}万</strong> · ${escapeHtml(p.method)}${p.note ? ` (${escapeHtml(p.note)})` : ''}${p.receiptId ? ' 📎' : ''}</span>
              <button type="button" class="mini-btn danger" data-del-park="${i}">删</button>
            </div>
          `
            )
            .join('')}
        </div>
        <div class="row-inline">
          <input class="input" type="number" step="any" id="fNewParkAmt" style="flex: 1;" />
          <select class="select" id="fNewParkMethod" style="width: 86px;">
            <option value="现金">现金</option>
            <option value="刷卡">刷卡</option>
          </select>
          <button type="button" class="mini-btn" id="btnAddParking" style="padding: 10px 12px;">＋加停车</button>
        </div>
        <div style="margin-top: 6px;">
          <input type="file" id="fParkReceipt" accept="image/*" style="font-size: 12px;" />
        </div>
      </div>

      <div class="form-group">
        <label>当日备注</label>
        <input class="input" id="fDayNote" value="${escapeHtml(rec.note)}" />
      </div>

      <div class="btn-row">
        ${existing ? '<button class="btn btn-danger" id="btnDeleteDay" style="flex: 0 0 90px;">删除</button>' : ''}
        <button class="btn btn-primary" id="btnSaveDay">保存用车记录</button>
      </div>
    `);

    const syncDraftFromInputs = () => {
      rec.date = document.getElementById('fDayDate').value || todayIsoDate();
      rec.driver = document.getElementById('fDayDriver').value.trim();
      timeRangeText = document.getElementById('fDayTimeRange').value.trim();
      const pt = parseTimeRange(timeRangeText);
      rec.startTime = pt.startTime;
      rec.endTime = pt.endTime;
      const ap = document.getElementById('fDayAirport').value.trim();
      const ch = document.getElementById('fDayCharter').value.trim();
      const oth = document.getElementById('fDayOvertimeHours').value.trim();
      const ot = document.getElementById('fDayOvertime').value.trim();
      rec.airport = ap === '' ? null : Number(ap);
      rec.charter = ch === '' ? null : Number(ch);
      rec.overtimeHours = oth === '' ? null : Number(oth);
      rec.overtime = ot === '' ? null : Number(ot);
      rec.note = document.getElementById('fDayNote').value.trim();
    };

    document.getElementById('btnCloseModal').onclick = closeModal;
    modalSheet.querySelectorAll('[data-day-cur]').forEach((btn) => {
      btn.onclick = () => {
        syncDraftFromInputs();
        const nextCur = btn.dataset.dayCur === 'CNY' ? 'CNY' : 'KRW';
        if (nextCur === getActiveCurrency()) return;
        rec.carCurrency = nextCur;
        const nextRates = getVehicleRates(rec.vehicleType || trip.vehicleType || 'carnival', nextCur);
        if (rec.airport !== null && rec.airport !== undefined) rec.airport = nextRates.airport;
        if (rec.charter !== null && rec.charter !== undefined) rec.charter = nextRates.charter;
        if (rec.overtimeHours !== null && rec.overtimeHours !== undefined && rec.overtimeHours > 0) {
          rec.overtime = nextCur === 'CNY' ? roundCny(rec.overtimeHours * nextRates.overtimePerHour) : roundMan(rec.overtimeHours * nextRates.overtimePerHour);
        } else {
          rec.overtime = null;
        }
        renderDayForm();
      };
    });
    modalSheet.querySelectorAll('[data-day-veh]').forEach((btn) => {
      btn.onclick = () => {
        syncDraftFromInputs();
        rec.vehicleType = btn.dataset.dayVeh;
        const pRates = getVehicleRates(rec.vehicleType, getActiveCurrency());
        rec.charter = pRates.charter;
        renderDayForm();
      };
    });
    modalSheet.querySelectorAll('[data-quick-ap]').forEach((btn) => {
      btn.onclick = () => {
        syncDraftFromInputs();
        rec.airport = Number(btn.dataset.quickAp);
        renderDayForm();
      };
    });
    modalSheet.querySelectorAll('[data-quick-ch]').forEach((btn) => {
      btn.onclick = () => {
        syncDraftFromInputs();
        rec.charter = Number(btn.dataset.quickCh);
        renderDayForm();
      };
    });
    const otHoursInput = document.getElementById('fDayOvertimeHours');
    const otFeeInput = document.getElementById('fDayOvertime');
    otHoursInput.oninput = () => {
      const raw = otHoursInput.value.trim();
      if (raw === '') {
        rec.overtimeHours = null;
        rec.overtime = null;
        otFeeInput.value = '';
        return;
      }
      const hrs = Number(raw);
      if (Number.isFinite(hrs) && hrs > 0) {
        const fee = roundMan(hrs * activeRates.overtimePerHour);
        rec.overtimeHours = roundMan(hrs);
        rec.overtime = fee;
        otFeeInput.value = fee;
      }
    };
    otFeeInput.oninput = () => {
      const raw = otFeeInput.value.trim();
      if (raw === '') {
        rec.overtime = null;
        rec.overtimeHours = null;
        otHoursInput.value = '';
        return;
      }
      const fee = Number(raw);
      if (Number.isFinite(fee) && fee > 0) {
        const hrs = Math.round((fee / activeRates.overtimePerHour) * 100) / 100;
        rec.overtime = roundMan(fee);
        rec.overtimeHours = hrs;
        otHoursInput.value = hrs;
      }
    };

    const btnApplyOt = document.getElementById('btnApplyOt');
    if (btnApplyOt && otHint) {
      btnApplyOt.onclick = () => {
        syncDraftFromInputs();
        rec.overtimeHours = otHint.overtimeHours;
        rec.overtime = otHint.suggestedFee;
        renderDayForm();
      };
    }
    const btnClearTime = document.getElementById('btnClearTime');
    if (btnClearTime) {
      btnClearTime.onclick = () => {
        syncDraftFromInputs();
        timeRangeText = '';
        rec.startTime = '';
        rec.endTime = '';
        renderDayForm();
      };
    }
    const timeInput = document.getElementById('fDayTimeRange');
    timeInput.oninput = () => {
      const formatted = formatTimeRangeInput(timeInput.value);
      if (formatted !== timeInput.value) {
        timeInput.value = formatted;
      }
      timeRangeText = formatted;
      const pt = parseTimeRange(timeRangeText);
      rec.startTime = pt.startTime;
      rec.endTime = pt.endTime;
      const liveOt = suggestOvertimeFee(pt.startTime, pt.endTime, activeRates);
      const hintBox = document.getElementById('otHintBox');
      if (hintBox) {
        if (liveOt) {
          hintBox.innerHTML = `已识别 ${pt.startTime}-${pt.endTime}（共 ${liveOt.hours} 小时）${
            liveOt.overtimeHours > 0
              ? `，超出 ${liveOt.overtimeHours} 小时（建议超时费 ${fmtCarFee(liveOt.suggestedFee)}） <button type="button" class="mini-btn" id="btnApplyOt">一键填入</button>`
              : liveOt.hours > 5
                ? '（超过5小时按1天/8小时包车计，未超时）'
                : '（未超时；注：包车5小时以上按1天计）'
          }`;
          const applyBtn = document.getElementById('btnApplyOt');
          if (applyBtn) {
            applyBtn.onclick = () => {
              syncDraftFromInputs();
              rec.overtimeHours = liveOt.overtimeHours;
              rec.overtime = liveOt.suggestedFee;
              renderDayForm();
            };
          }
        } else {
          hintBox.textContent = timeRangeText ? '继续输入数字，如 14452115 自动变 14:45-21:15' : '';
        }
      }
    };
    timeInput.onchange = () => {
      syncDraftFromInputs();
      if (rec.startTime && rec.endTime) {
        timeRangeText = `${rec.startTime}-${rec.endTime}`;
      }
      renderDayForm();
    };
    document.getElementById('btnAddParking').onclick = async (ev) => {
      const btn = ev.currentTarget;
      syncDraftFromInputs();
      const amt = Number(document.getElementById('fNewParkAmt').value);
      if (!Number.isFinite(amt) || amt <= 0) {
        showToast('请输入有效停车费金额（万）');
        return;
      }
      const method = document.getElementById('fNewParkMethod').value;
      const fileInput = document.getElementById('fParkReceipt');
      btn.disabled = true;
      try {
        let receiptId = null;
        if (fileInput.files?.[0]) {
          const comp = await compressReceiptImage(fileInput.files[0]);
          const rc = createReceipt({
            tripId: trip.id,
            date: rec.date,
            title: `停车费(${method})`,
            ...comp,
          });
          await saveReceipt(rc);
          receiptId = rc.id;
        }
        parkingItems.push({ amount: roundMan(amt), method, note: '', receiptId });
        renderDayForm();
      } catch (err) {
        showToast(`添加停车费失败：${err.message || err}`);
        btn.disabled = false;
      }
    };
    modalSheet.querySelectorAll('[data-del-park]').forEach((btn) => {
      btn.onclick = () => {
        syncDraftFromInputs();
        parkingItems.splice(Number(btn.dataset.delPark), 1);
        renderDayForm();
      };
    });

    document.getElementById('btnSaveDay').onclick = async () => {
      const oldDate = existing?.date || null;
      syncDraftFromInputs();
      rec.parkingItems = parkingItems;
      await saveDayRecord(rec);
      if (existing && oldDate && oldDate !== rec.date) {
        const linkedExps = state.bundle.expenses.filter((e) => e.dayRecordId === rec.id);
        for (const le of linkedExps) {
          await saveExpense({ ...le, date: rec.date });
        }
      }
      closeModal();
      showToast('用车记录已保存');
      await reloadCurrentTrip();
    };

    if (existing) {
      document.getElementById('btnDeleteDay').onclick = async () => {
        if (!confirm('确定删除这条用车记录吗？（已记的代付消费不会删除）')) return;
        await deleteDayRecord(existing.id);
        closeModal();
        showToast('已删除用车记录');
        await reloadCurrentTrip();
      };
    }
  }

  renderDayForm();
}

function openExpenseModal(existing = null, defaultDate = null, defaultDayRecordId = null) {
  const { trip, dayRecords, receipts } = state.bundle;
  const exp = existing
    ? { ...existing }
    : createExpense({
        tripId: trip.id,
        date: defaultDate || todayIsoDate(),
        dayRecordId: defaultDayRecordId || null,
        category: '中餐',
        paymentMethod: '刷卡',
        isPending: false,
      });

  let unitMode = exp.currency === 'CNY' ? 'cny' : 'man'; // 'man' | 'krw' | 'cny'
  let selectedCategory = exp.category || '餐饮';
  let selectedMethod = exp.paymentMethod || '刷卡';
  let selectedReceiptId = exp.receiptId || null;
  let pendingFile = null;
  let savedStreak = 0;

  function renderExpenseForm(autoFocusAmount = false) {
    const { trip: curTrip, dayRecords: curDays, receipts: curReceipts } = state.bundle;
    const sameDayRows = curDays
      .filter((d) => d.date === exp.date)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const currentReceipt = selectedReceiptId ? curReceipts.find((r) => r.id === selectedReceiptId) : null;
    const recentReceipts = [...curReceipts]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 8);
    const displayAmount =
      exp.amount !== null && exp.amount !== undefined
        ? unitMode === 'krw'
          ? manToKrw(exp.amount)
          : exp.amount
        : '';
    const renderAmountHint = () => {
      if (exp.amount === null || exp.amount === undefined) return '留空保存为待补填草稿';
      if (unitMode === 'cny') return `人民币 ${formatRmb(exp.amount)}`;
      return `约 ${formatMan(exp.amount)} 万韩元（${formatKrw(manToKrw(exp.amount))}）`;
    };

    openModal(`
      <div class="modal-header">
        <h2>${existing ? (existing.isPending ? '补填截图金额' : '编辑代付消费') : `新增代付${savedStreak > 0 ? `（已连记 ${savedStreak} 笔）` : ''}`}</h2>
        <button class="mini-btn" id="btnCloseModal">关闭</button>
      </div>

      <div class="form-group">
        <label>金额</label>
        <div class="pill-group" style="margin-bottom: 8px;">
          <button type="button" class="pill ${unitMode === 'man' ? 'active' : ''}" data-exp-unit="man">万韩元</button>
          <button type="button" class="pill ${unitMode === 'krw' ? 'active' : ''}" data-exp-unit="krw">韩元 원</button>
          <button type="button" class="pill ${unitMode === 'cny' ? 'active' : ''}" data-exp-unit="cny">人民币 ¥</button>
        </div>
        <input class="input amount-input" type="number" step="any" inputmode="decimal" id="fExpAmount" value="${displayAmount}" />
        <div id="amountHint" class="amount-hint">
          ${renderAmountHint()}
        </div>
      </div>

      <div class="form-group">
        <label>分类</label>
        <div class="pill-group">
          ${EXPENSE_CATEGORIES.map(
            (cat) => `<button type="button" class="pill ${selectedCategory === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
          ).join('')}
        </div>
      </div>

      <div class="row-2">
        <div class="form-group">
          <label>项目 / 商户名</label>
          <input class="input" id="fExpItem" value="${escapeHtml(exp.item)}" />
        </div>
        <div class="form-group">
          <label>日期</label>
          <input class="input" type="date" id="fExpDate" value="${escapeHtml(exp.date)}" />
        </div>
      </div>

      ${
        sameDayRows.length > 1
          ? `
        <div class="form-group">
          <label>归属司机 / 车次</label>
          <select class="select" id="fExpDayRow">
            ${sameDayRows
              .map(
                (r) =>
                  `<option value="${escapeHtml(r.id)}" ${exp.dayRecordId === r.id ? 'selected' : ''}>${escapeHtml(r.driver || trip.defaultDriver || '主车')} ${escapeHtml(r.startTime ? `(${r.startTime}-${r.endTime || ''})` : '')}</option>`
              )
              .join('')}
          </select>
        </div>
      `
          : ''
      }

      <div class="row-2">
        <div class="form-group">
          <label>支付方式</label>
          <div class="pill-group">
            ${PAYMENT_METHODS.map(
              (m) => `<button type="button" class="pill ${selectedMethod === m ? 'active' : ''}" data-method="${escapeHtml(m)}">${escapeHtml(m)}</button>`
            ).join('')}
          </div>
        </div>
        <div class="form-group">
          <label>备注</label>
          <input class="input" id="fExpNote" value="${escapeHtml(exp.note)}" />
        </div>
      </div>

      <details class="form-group receipt-details" ${(pendingFile || currentReceipt) ? 'open' : ''}>
        <summary class="receipt-summary">
          📎 附刷卡记录截图（选填${pendingFile ? ` · 已选 ${escapeHtml(pendingFile.name)}` : currentReceipt ? ' · 已关联 1 张' : '，不传可直接保存'}）
        </summary>
        <div style="margin-top: 10px;">
          ${pendingFile ? `<div class="badge" style="margin-bottom: 6px;">已选新图：${escapeHtml(pendingFile.name)}</div>` : ''}
          ${!pendingFile && currentReceipt?.thumbDataUrl ? `<img class="receipt-preview-thumb" src="${currentReceipt.thumbDataUrl}" />` : ''}
          <input type="file" id="fExpFile" accept="image/*" style="font-size: 13px;" />
          ${
            recentReceipts.length > 0
              ? `
            <div class="receipt-picker-hint">或点击关联本行程最近截图（一图多笔）：</div>
            <div class="receipt-picker-grid">
              ${recentReceipts
                .map(
                  (r) => `
                <div class="receipt-pick-item ${!pendingFile && selectedReceiptId === r.id ? 'selected' : ''}" data-pick-rc="${escapeHtml(r.id)}">
                  <img src="${r.thumbDataUrl}" alt="截图" />
                  <div class="receipt-pick-label">${escapeHtml(r.title || r.date.slice(5))}</div>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }
        </div>
      </details>

      <div class="btn-row">
        ${
          existing
            ? '<button class="btn btn-danger" id="btnDeleteExp" style="flex: 0 0 90px;">删除</button><button class="btn btn-primary" id="btnSaveExp">保存修改</button>'
            : '<button class="btn btn-secondary" id="btnSaveExp" style="flex: 0 0 116px;">保存并关闭</button><button class="btn btn-primary" id="btnSaveAndNext">保存并记下一笔</button>'
        }
      </div>
    `);

    const readInputs = () => {
      const raw = document.getElementById('fExpAmount').value.trim();
      if (raw === '') {
        exp.amount = null;
      } else {
        const num = Number(raw);
        exp.amount = Number.isFinite(num)
          ? unitMode === 'cny'
            ? roundCny(num)
            : unitMode === 'man'
              ? roundMan(num)
              : krwToMan(num)
          : null;
      }
      exp.currency = unitMode === 'cny' ? 'CNY' : 'KRW';
      exp.item = document.getElementById('fExpItem').value.trim();
      exp.date = document.getElementById('fExpDate').value || todayIsoDate();
      exp.note = document.getElementById('fExpNote').value.trim();
      const sel = document.getElementById('fExpDayRow');
      if (sel) exp.dayRecordId = sel.value;
    };

    document.getElementById('btnCloseModal').onclick = closeModal;
    modalSheet.querySelectorAll('[data-exp-unit]').forEach((btn) => {
      btn.onclick = () => {
        readInputs();
        const nextUnit = btn.dataset.expUnit;
        if (nextUnit === unitMode) return;
        const crossingCurrency = (unitMode === 'cny') !== (nextUnit === 'cny');
        if (crossingCurrency) {
          exp.amount = null;
        }
        unitMode = nextUnit;
        exp.currency = unitMode === 'cny' ? 'CNY' : 'KRW';
        renderExpenseForm();
      };
    });
    document.getElementById('fExpAmount').oninput = () => {
      readInputs();
      const hint = document.getElementById('amountHint');
      hint.textContent = renderAmountHint();
    };
    document.getElementById('fExpDate').onchange = () => {
      readInputs();
      const matchingRow = dayRecords.find((d) => d.id === exp.dayRecordId && d.date === exp.date);
      if (!matchingRow) exp.dayRecordId = null;
      renderExpenseForm();
    };
    modalSheet.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.onclick = () => {
        readInputs();
        selectedCategory = btn.dataset.cat;
        renderExpenseForm();
      };
    });
    modalSheet.querySelectorAll('[data-method]').forEach((btn) => {
      btn.onclick = () => {
        readInputs();
        selectedMethod = btn.dataset.method;
        renderExpenseForm();
      };
    });
    modalSheet.querySelectorAll('[data-pick-rc]').forEach((el) => {
      el.onclick = () => {
        readInputs();
        pendingFile = null;
        selectedReceiptId = selectedReceiptId === el.dataset.pickRc ? null : el.dataset.pickRc;
        renderExpenseForm();
      };
    });
    document.getElementById('fExpFile').onchange = (ev) => {
      pendingFile = ev.target.files?.[0] || null;
      if (pendingFile) {
        readInputs();
        renderExpenseForm();
      }
    };

    const doSaveExpense = async (keepOpen, btn) => {
      readInputs();
      btn.disabled = true;
      try {
        if (pendingFile) {
          const comp = await compressReceiptImage(pendingFile);
          const rc = createReceipt({
            tripId: curTrip.id,
            date: exp.date,
            title: exp.item || selectedCategory,
            ...comp,
          });
          await saveReceipt(rc);
          selectedReceiptId = rc.id;
        }
        const matchingRow = state.bundle.dayRecords.find((d) => d.id === exp.dayRecordId && d.date === exp.date);
        const next = createExpense({
          ...exp,
          tripId: curTrip.id,
          dayRecordId: matchingRow ? matchingRow.id : null,
          currency: unitMode === 'cny' ? 'CNY' : 'KRW',
          category: selectedCategory,
          paymentMethod: selectedMethod,
          receiptId: selectedReceiptId,
          isPending: exp.amount === null,
        });
        await saveExpense(next);
        state.bundle = await getTripBundle(state.currentTripId);
        render();

        if (keepOpen) {
          savedStreak += 1;
          const keepDate = next.date;
          const keepDayRecordId = next.dayRecordId;
          Object.assign(
            exp,
            createExpense({
              tripId: curTrip.id,
              date: keepDate,
              dayRecordId: keepDayRecordId,
              currency: unitMode === 'cny' ? 'CNY' : 'KRW',
              category: selectedCategory,
              paymentMethod: selectedMethod,
              isPending: false,
            })
          );
          exp.amount = null;
          selectedReceiptId = null;
          pendingFile = null;
          showToast(`已保存第 ${savedStreak} 笔，请继续记下一笔`);
          renderExpenseForm(true);
        } else {
          closeModal();
          showToast(next.isPending ? '已保存为待补填草稿' : '代付记录已保存');
        }
      } catch (err) {
        showToast(`保存失败：${err.message || err}`);
        btn.disabled = false;
      }
    };

    document.getElementById('btnSaveExp').onclick = (ev) => doSaveExpense(false, ev.currentTarget);
    const btnSaveAndNext = document.getElementById('btnSaveAndNext');
    if (btnSaveAndNext) {
      btnSaveAndNext.onclick = (ev) => doSaveExpense(true, ev.currentTarget);
    }

    if (autoFocusAmount) {
      const amtInput = document.getElementById('fExpAmount');
      if (amtInput) amtInput.focus();
    }

    if (existing) {
      document.getElementById('btnDeleteExp').onclick = async () => {
        if (!confirm('确定删除这笔代付记录吗？')) return;
        await deleteExpense(existing.id);
        closeModal();
        showToast('已删除代付记录');
        await reloadCurrentTrip();
      };
    }
  }

  renderExpenseForm();
}

function openExportModal() {
  const { trip, dayRecords, expenses, receipts } = state.bundle;
  const totals = calcTripTotals(trip, dayRecords, expenses);

  openModal(`
    <div class="modal-header">
      <h2>导出给对方的账单 / 备份</h2>
      <button class="mini-btn" id="btnCloseModal">关闭</button>
    </div>
    ${
      totals.pendingCount > 0
        ? `<div class="pending-banner" style="margin-bottom: 14px;">⚠️ 当前有 ${totals.pendingCount} 笔“待补填金额”草稿。导出账单时会自动跳过它们（绝不按 0 元计入），建议先补齐后再发给对方。</div>`
        : ''
    }
    <div class="rmb-bar">
      <label class="rmb-bar-label" for="fExportRmb">最终人民币金额（选填）</label>
      <div class="rmb-bar-input-wrap">
        <span class="rmb-prefix">¥</span>
        <input class="input rmb-input" type="number" step="any" inputmode="decimal" id="fExportRmb" value="${totals.rmbAmount ?? ''}" />
      </div>
    </div>
    <div style="font-size: 12px; color: var(--muted); margin: -6px 4px 12px;">提示：填好后会自动显示在「整单合并 / 整单分页」长图及电脑 Excel 中。</div>
    <div class="card export-card">
      <div class="export-card-title">1. 手机直接出对账长图（PNG）</div>
      <div class="export-options">
        <label class="row-inline export-option">
          <input type="radio" name="pngExportMode" value="by-day" checked />
          <span><strong>按天出图</strong>（每天 1 张：当日用车 + 明细 + 发票）</span>
        </label>
        <label class="row-inline export-option">
          <input type="radio" name="pngExportMode" value="merged" />
          <span>整单合并一张长图（全行程 + 全部凭证）</span>
        </label>
        <label class="row-inline export-option">
          <input type="radio" name="pngExportMode" value="paged" />
          <span>整单与凭证分页导出（总表 + 凭证附页）</span>
        </label>
      </div>
      ${
        receipts.length > 0
          ? `<label class="row-inline export-check-row">
              <input type="checkbox" id="chkIncludeReceipts" checked />
              <span>附带刷卡 / 发票凭证（共 ${receipts.length} 张）</span>
            </label>`
          : `<div class="export-card-desc">当前行程未上传刷卡截图，将直接生成简洁对账单。</div>
             <input type="checkbox" id="chkIncludeReceipts" class="hidden" />`
      }
      <button class="btn btn-primary" id="btnExportPng">生成对账长图预览</button>
    </div>

    <div class="card export-card">
      <div class="export-card-title">2. 导出电脑 Excel 数据包（.zip）</div>
      <div class="export-card-desc">
        内含标准 <code class="code-chip">bill.json</code> + 编号刷卡原图 + 完整备份；传回电脑拖到 <code class="code-chip">一键生成Excel账单.bat</code> 即可自动出三页 Excel。
      </div>
      <button class="btn btn-secondary" id="btnExportZip">下载电脑包 (.zip)</button>
    </div>

    <div class="card export-card">
      <div class="export-card-title">3. 仅导出完整备份（.json）</div>
      <div class="export-card-desc">无拦截，完整保留所有待补填草稿，用于换机或防清理浏览器缓存。</div>
      <button class="btn btn-secondary" id="btnExportBackup">下载备份 (.json)</button>
    </div>
  `);

  document.getElementById('btnCloseModal').onclick = closeModal;

  const exportRmbInput = document.getElementById('fExportRmb');
  async function commitExportRmb() {
    const raw = exportRmbInput.value.trim();
    let nextRmb = null;
    if (raw !== '') {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        showToast('请输入有效的人民币金额');
        exportRmbInput.value = state.bundle.trip.rmbAmount ?? '';
        return false;
      }
      nextRmb = Math.round((parsed + Number.EPSILON) * 100) / 100;
    }
    const prevRmb = state.bundle.trip.rmbAmount ?? null;
    if (nextRmb !== prevRmb) {
      const updated = createTrip({ ...state.bundle.trip, rmbAmount: nextRmb });
      await saveTrip(updated);
      state.bundle = await getTripBundle(state.currentTripId);
      render();
    }
    return true;
  }
  exportRmbInput.onchange = () => {
    commitExportRmb();
  };

  document.getElementById('btnExportPng').onclick = async () => {
    if (!(await commitExportRmb())) return;
    const { trip: curTrip, dayRecords: curDays, expenses: curExpenses, receipts: curReceipts } = state.bundle;
    const curTotals = calcTripTotals(curTrip, curDays, curExpenses);
    if (curTotals.pendingCount > 0 && !confirm(`仍有 ${curTotals.pendingCount} 笔待补填截图未填金额。是否跳过它们继续生成对账长图？`)) {
      return;
    }
    const includeReceipts = document.getElementById('chkIncludeReceipts').checked;
    const mode = document.querySelector('input[name="pngExportMode"]:checked')?.value || 'by-day';
    showToast('正在生成高清对账图…');
    try {
      let pages;
      if (mode === 'by-day') {
        pages = await renderAllDaysToBlobs(curTrip, curDays, curExpenses, curReceipts, { includeReceipts });
        openPngPreviewModal(pages, `按天对账图（共 ${pages.length} 张）`);
      } else {
        pages = await renderBillPagesToBlobs(curTrip, curDays, curExpenses, curReceipts, {
          includeReceipts,
          mergeReceipts: mode === 'merged',
        });
        openPngPreviewModal(pages);
      }
    } catch (err) {
      showToast(`生成失败：${err.message}`);
    }
  };

  document.getElementById('btnExportZip').onclick = async () => {
    if (!(await commitExportRmb())) return;
    const { trip: curTrip, dayRecords: curDays, expenses: curExpenses, receipts: curReceipts } = state.bundle;
    const curTotals = calcTripTotals(curTrip, curDays, curExpenses);
    if (curTotals.pendingCount > 0 && !confirm(`仍有 ${curTotals.pendingCount} 笔待补填截图。导出电脑包时 bill.json 会跳过它们并附警示，确认导出？`)) {
      return;
    }
    showToast('正在打包 .zip…');
    const exported = buildBillExport(curTrip, curDays, curExpenses, curReceipts);
    const entries = [
      { name: 'bill.json', data: JSON.stringify(exported.billJson, null, 2) },
      { name: 'trip_backup.json', data: buildBackupJson(curTrip, curDays, curExpenses, curReceipts) },
    ];
    for (const rf of exported.receiptFiles) {
      if (rf.receipt?.blob) {
        const buf = new Uint8Array(await rf.receipt.blob.arrayBuffer());
        entries.push({ name: rf.filename, data: buf });
      }
    }
    const zipBlob = createZipBlob(entries);
    const safeTitle = (curTrip.title || 'bill').replace(/[\\/:*?"<>|]/g, '_');
    triggerDownload(zipBlob, `${safeTitle}_bill_pack.zip`);
    showToast('电脑包 .zip 已开始下载');
  };

  document.getElementById('btnExportBackup').onclick = async () => {
    if (!(await commitExportRmb())) return;
    const { trip: curTrip, dayRecords: curDays, expenses: curExpenses, receipts: curReceipts } = state.bundle;
    showToast('正在打包完整备份（含刷卡原图）…');
    try {
      const receiptsWithData = [];
      for (const r of curReceipts) {
        const dataUrl = r.blob ? await blobToDataUrl(r.blob) : null;
        receiptsWithData.push({ ...r, dataUrl });
      }
      const text = buildBackupJson(curTrip, curDays, curExpenses, receiptsWithData);
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const safeTitle = (curTrip.title || 'trip').replace(/[\\/:*?"<>|]/g, '_');
      triggerDownload(blob, `${safeTitle}_backup.json`);
      showToast('完整备份 .json 已下载（含全部截图）');
    } catch (err) {
      showToast(`备份失败：${err.message || err}`);
    }
  };
}

function openPngPreviewModal(pages, customTitle = null) {
  const urls = pages.map((p) => URL.createObjectURL(p.blob));
  const heading = customTitle || `对账长图预览（共 ${pages.length} 张）`;
  openModal(`
    <div class="modal-header">
      <h2>${escapeHtml(heading)}</h2>
      <button class="mini-btn" id="btnClosePreview">关闭</button>
    </div>
    <div style="font-size: 12px; color: var(--muted); margin-bottom: 10px;">
      可直接点下方按钮保存图片，或长按图片保存到手机相册发微信。
    </div>
    ${pages
      .map(
        (p, idx) => `
      <div style="margin-bottom: 14px;">
        <img class="preview-img" src="${urls[idx]}" alt="${escapeHtml(p.filename)}" />
        <button class="btn btn-secondary" data-dl-page="${idx}">${
          p.date ? `保存 ${escapeHtml(p.date)} 当日图` : `保存第 ${p.pageIndex} 张`
        } (${escapeHtml(p.filename)})</button>
      </div>
    `
      )
      .join('')}
  `);

  const cleanup = () => {
    urls.forEach((u) => URL.revokeObjectURL(u));
    closeModal();
  };
  document.getElementById('btnClosePreview').onclick = cleanup;
  modalSheet.querySelectorAll('[data-dl-page]').forEach((btn) => {
    btn.onclick = () => {
      const p = pages[Number(btn.dataset.dlPage)];
      triggerDownload(p.blob, p.filename);
      showToast(`已保存 ${p.filename}`);
    };
  });
}

// ============================================================================
// GLOBAL EVENTS & BOOTSTRAP
// ============================================================================

bottomBar.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const act = btn.dataset.action;
  if (act === 'import-backup') {
    backupImportInput.click();
    return;
  }
  if (act === 'new-trip') {
    openTripModal();
    return;
  }
  if (act === 'back-trips') {
    state.view = 'trips';
    await refreshTrips();
    return;
  }
  if (!state.bundle) return;
  if (act === 'trip-settings') openTripModal(state.bundle.trip);
  else if (act === 'open-expense') openExpenseModal();
  else if (act === 'quick-placeholder') placeholderFileInput.click();
  else if (act === 'open-day') openDayModal();
  else if (act === 'open-export') openExportModal();
});

placeholderFileInput.addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  if (files.length === 0 || !state.bundle) return;
  const { trip } = state.bundle;
  const today = todayIsoDate();
  showToast(`正在压缩并存入 ${files.length} 张刷卡截图…`);
  let savedCnt = 0;
  for (const file of files) {
    try {
      const comp = await compressReceiptImage(file);
      const rc = createReceipt({ tripId: trip.id, date: today, title: '待补填截图', ...comp });
      await saveReceipt(rc);
      const exp = createExpense({
        tripId: trip.id,
        date: today,
        category: '其他',
        item: '待补填刷卡凭证',
        amount: null,
        receiptId: rc.id,
        isPending: true,
      });
      await saveExpense(exp);
      savedCnt += 1;
    } catch (err) {
      showToast(`部分截图处理失败：${err.message || err}`);
    }
  }
  if (savedCnt > 0) {
    showToast(`已存入 ${savedCnt} 张待补填截图`);
    await reloadCurrentTrip();
  }
});

backupImportInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = parseBackupJson(text);
    const restoredReceipts = (parsed.receiptsMeta || [])
      .filter((r) => r.dataUrl)
      .map((r) =>
        createReceipt({
          id: r.id,
          tripId: r.tripId || parsed.trip.id,
          date: r.date,
          title: r.title,
          blob: dataUrlToBlob(r.dataUrl),
          thumbDataUrl: r.thumbDataUrl || r.dataUrl,
          width: r.width || 0,
          height: r.height || 0,
          createdAt: r.createdAt || new Date().toISOString(),
        })
      );
    const tripId = await importTripBundle({
      trip: parsed.trip,
      dayRecords: parsed.dayRecords,
      expenses: parsed.expenses,
      receipts: restoredReceipts,
    });
    showToast(`已导入行程「${parsed.trip.title}」（含 ${restoredReceipts.length} 张凭证）`);
    await openTrip(tripId);
  } catch (err) {
    showToast(`导入失败：${err.message}`);
  }
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

refreshTrips();
