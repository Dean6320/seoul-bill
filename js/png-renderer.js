import { calcTripTotals, formatKrw, formatMan, formatOvertimeHours, formatRmb } from './calc.js';
import { buildBillExport } from './exporter.js';

export const CANVAS_WIDTH = 1080;
export const MAX_CANVAS_HEIGHT = 11000;
export const RECEIPTS_PER_PAGE = 8; // 2 cols x 4 rows
export const MAX_INLINE_RECEIPTS = 16; // max receipts merged into page 1

const RECEIPT_CAP_H = 44;
const RECEIPT_IMG_BOX_H = 480;
const RECEIPT_CELL_H = RECEIPT_CAP_H + RECEIPT_IMG_BOX_H + 16; // 540
const RECEIPT_ROW_STEP = RECEIPT_CELL_H + 20; // 560
const COMBINED_SECTION_OVERHEAD = 68;
const FOOTER_PADDING = 72;

const COLORS = {
  pageBg: '#0B0C0F',
  bannerBg: '#111318',
  surface: '#14161B',
  tblHead: '#1B1E25',
  tblHeadText: '#E2C9A2',
  navy: '#C8A97E',
  navyDark: '#E2C9A2',
  gold: '#C8A97E',
  accentBg: '#1E1A13',
  zebra: '#101217',
  border: '#262933',
  text: '#F2EFE9',
  muted: '#948F86',
  settleKrwBg: '#131922',
  settleKrwBorder: '#38506E',
  warnBg: '#261E10',
  warnBorder: '#B68938',
  warnText: '#ECC582',
  green: '#6BC48D',
  red: '#E57373',
};

const FONT_FAMILY =
  '"PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans CJK SC", -apple-system, BlinkMacSystemFont, sans-serif';

function measureSummaryContentHeight(billJson, totals) {
  const rows = billJson?.rows || [];
  const expenses = billJson?.expenses || [];
  let y = 172 + 136; // banner + KPI cards
  y += 18 + 44 + rows.length * 64 + 72; // section 1 header + table + total bar
  if (expenses.length > 0) {
    y += 18 + 42 + expenses.length * 52 + 28;
  }
  if (totals?.prepaid !== null && totals?.prepaid !== undefined) {
    y += 116;
  }
  if (totals?.prepaidCny !== null && totals?.prepaidCny !== undefined) {
    y += 116;
  }
  if ((totals?.pendingCount || 0) > 0) {
    y += 80;
  }
  if (billJson?.footnote) {
    y += 44;
  }
  return y;
}

export function planBillPages(
  exportResult,
  totals,
  { includeReceipts = true, mergeReceipts = false } = {}
) {
  const billJson = exportResult?.billJson || { rows: [], expenses: [], receipts: [] };
  const summaryEndY = measureSummaryContentHeight(billJson, totals);
  const summaryEstHeight = Math.min(MAX_CANVAS_HEIGHT, summaryEndY + FOOTER_PADDING);

  const allReceipts = billJson.receipts || [];
  const receiptFileMap = new Map((exportResult?.receiptFiles || []).map((rf) => [rf.id, rf.receipt]));
  const mappedReceipts = allReceipts.map((r) => ({
    ...r,
    receiptObj: receiptFileMap.get(r.id) || null,
  }));

  const pages = [];
  let startReceiptIdx = 0;

  if (includeReceipts && mergeReceipts && mappedReceipts.length > 0) {
    const availForReceipts = MAX_CANVAS_HEIGHT - summaryEndY - COMBINED_SECTION_OVERHEAD - FOOTER_PADDING;
    const maxFitRows = Math.max(0, Math.floor(availForReceipts / RECEIPT_ROW_STEP));
    const inlineCount = Math.min(mappedReceipts.length, MAX_INLINE_RECEIPTS, maxFitRows * 2);

    if (inlineCount > 0) {
      const inlineSlice = mappedReceipts.slice(0, inlineCount);
      const gridRows = Math.ceil(inlineSlice.length / 2);
      pages.push({
        type: 'combined',
        pageIndex: 1,
        totalPages: 1,
        receipts: inlineSlice,
        totalReceiptCount: mappedReceipts.length,
        estimatedHeight: Math.min(
          MAX_CANVAS_HEIGHT,
          summaryEndY + COMBINED_SECTION_OVERHEAD + gridRows * RECEIPT_ROW_STEP + FOOTER_PADDING
        ),
      });
      startReceiptIdx = inlineCount;
    }
  }

  if (pages.length === 0) {
    pages.push({
      type: 'summary',
      pageIndex: 1,
      totalPages: 1,
      estimatedHeight: summaryEstHeight,
    });
  }

  if (includeReceipts && startReceiptIdx < mappedReceipts.length) {
    for (let i = startReceiptIdx; i < mappedReceipts.length; i += RECEIPTS_PER_PAGE) {
      const slice = mappedReceipts.slice(i, i + RECEIPTS_PER_PAGE);
      const gridRows = Math.ceil(slice.length / 2);
      const estHeight = 140 + gridRows * RECEIPT_ROW_STEP + 70;
      pages.push({
        type: 'receipts',
        pageIndex: pages.length + 1,
        totalPages: 1,
        receipts: slice,
        estimatedHeight: Math.min(MAX_CANVAS_HEIGHT, estHeight),
      });
    }
  }

  for (let i = 0; i < pages.length; i++) {
    pages[i].pageIndex = i + 1;
    pages[i].totalPages = pages.length;
  }
  return pages;
}

function drawRoundedRect(ctx, x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawTruncatedText(ctx, text, x, y, maxWidth, align = 'left') {
  const str = String(text ?? '');
  ctx.textAlign = align;
  if (ctx.measureText(str).width <= maxWidth) {
    ctx.fillText(str, x, y);
    return;
  }
  let out = str;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  ctx.fillText(`${out}…`, x, y);
}

function drawFitText(ctx, text, x, y, maxWidth, weight, maxSize, minSize, align = 'left') {
  const str = String(text ?? '');
  let size = maxSize;
  while (size > minSize) {
    ctx.font = `${weight} ${size}px ${FONT_FAMILY}`;
    if (ctx.measureText(str).width <= maxWidth) break;
    size -= 0.5;
  }
  ctx.font = `${weight} ${size}px ${FONT_FAMILY}`;
  drawTruncatedText(ctx, str, x, y, maxWidth, align);
}

function loadBlobAsImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 导出失败'));
    }, 'image/png');
  });
}

function drawSummaryContent(ctx, billJson, totals, pad, innerW, { headerTitle } = {}) {
  const rows = billJson.rows || [];
  const expenses = billJson.expenses || [];

  // Header Banner (Dark Obsidian + Champagne Gold)
  ctx.fillStyle = COLORS.bannerBg;
  ctx.fillRect(0, 0, CANVAS_WIDTH, 148);
  ctx.fillStyle = COLORS.gold;
  ctx.font = `600 15px ${FONT_FAMILY}`;
  drawTruncatedText(ctx, 'SEOUL PRIVATE CONCIERGE · STATEMENT', pad, 40, innerW);
  ctx.fillStyle = COLORS.text;
  ctx.font = `700 40px ${FONT_FAMILY}`;
  drawTruncatedText(ctx, headerTitle || `${billJson.title} 费用对账单`, pad, 88, innerW);
  ctx.fillStyle = COLORS.muted;
  drawFitText(
    ctx,
    billJson.subtitle || '包车 5小时以上按1天（8小时）算 | 单位：万韩元',
    pad,
    126,
    innerW,
    400,
    17,
    13,
    'left'
  );
  ctx.fillStyle = COLORS.gold;
  ctx.fillRect(pad, 145, innerW, 2);

  let y = 172;

  // 4 KPI Cards
  const cardGap = 16;
  const cardW = (innerW - cardGap * 3) / 4;
  const kpis = totals.hasCny
    ? [
        { label: '人民币合计（车费等）', value: formatRmb(totals.grandTotalCny), color: COLORS.navyDark, highlight: true },
        { label: '韩元合计（停车/代付）', value: `${formatMan(totals.grandTotal)} 万`, color: COLORS.navy },
        totals.prepaidCny !== null
          ? {
              label: totals.changeCny >= 0 ? '人民币应找零' : '人民币尚需补付',
              value: formatRmb(Math.abs(totals.changeCny)),
              color: totals.changeCny >= 0 ? COLORS.green : COLORS.red,
            }
          : { label: '折合韩元金额', value: formatKrw(totals.krwTotal), color: COLORS.navyDark },
        totals.prepaid !== null
          ? {
              label: totals.change >= 0 ? '韩元应找零（万）' : '韩元尚需补付（万）',
              value: formatMan(Math.abs(totals.change)),
              color: totals.change >= 0 ? COLORS.green : COLORS.red,
            }
          : totals.rmbAmount !== null && totals.rmbAmount !== undefined
            ? { label: '人民币实收（RMB）', value: formatRmb(totals.rmbAmount), color: COLORS.navyDark, highlight: true }
            : { label: '韩元代付合计（万）', value: formatMan(totals.reimburseTotal), color: COLORS.navy },
      ]
    : [
        { label: '用车合计（万）', value: formatMan(totals.carTotal), color: COLORS.navy },
        { label: '代付合计（万）', value: formatMan(totals.reimburseTotal), color: COLORS.navy },
        { label: '应收总计（万）', value: formatMan(totals.grandTotal), color: COLORS.navyDark, highlight: true },
        totals.prepaid !== null
          ? {
              label: totals.change >= 0 ? '预付后应找零（万）' : '尚需补付（万）',
              value: formatMan(Math.abs(totals.change)),
              color: totals.change >= 0 ? COLORS.green : COLORS.red,
            }
          : totals.rmbAmount !== null && totals.rmbAmount !== undefined
            ? { label: '人民币结算（RMB）', value: formatRmb(totals.rmbAmount), color: COLORS.navyDark, highlight: true }
            : { label: '折合韩元总额', value: formatKrw(totals.krwTotal), color: COLORS.navyDark },
      ];

  kpis.forEach((k, idx) => {
    const cx = pad + idx * (cardW + cardGap);
    drawRoundedRect(
      ctx,
      cx,
      y,
      cardW,
      96,
      14,
      k.highlight ? COLORS.accentBg : COLORS.surface,
      k.highlight ? COLORS.gold : COLORS.border
    );
    ctx.fillStyle = COLORS.muted;
    ctx.font = `500 17px ${FONT_FAMILY}`;
    drawTruncatedText(ctx, k.label, cx + 16, y + 32, cardW - 32);
    ctx.fillStyle = k.color;
    drawFitText(ctx, k.value, cx + 16, y + 76, cardW - 32, 700, 29, 20, 'left');
  });
  y += 136;

  // Section 1: Daily Table
  ctx.fillStyle = COLORS.navy;
  ctx.font = `700 24px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.fillText(
    totals.hasCny ? '一、每日用车与代付汇总（带 ¥ 为人民币，其余为万韩元）' : '一、每日用车与代付汇总（万韩元）',
    pad,
    y
  );
  y += 18;

  const cols = [
    { label: '日期/司机', w: 126, align: 'left' },
    { label: '时间', w: 132, align: 'left' },
    { label: '接送机', w: 76, align: 'right' },
    { label: '包车', w: 62, align: 'right' },
    { label: '超时(h)', w: 84, align: 'right' },
    { label: '超时费', w: 76, align: 'right' },
    { label: '停车费', w: 76, align: 'right' },
    { label: '代付', w: 74, align: 'right' },
    { label: '当日合计', w: 96, align: 'right' },
    { label: '摘要', w: innerW - (126 + 132 + 76 + 62 + 84 + 76 + 76 + 74 + 96), align: 'left' },
  ];

  ctx.fillStyle = COLORS.tblHead;
  ctx.fillRect(pad, y, innerW, 44);
  ctx.fillStyle = COLORS.tblHeadText;
  let cx = pad;
  for (const col of cols) {
    const tx = col.align === 'right' ? cx + col.w - 6 : cx + 6;
    drawFitText(ctx, col.label, tx, y + 29, col.w - 12, 600, 17.5, 14, col.align);
    cx += col.w;
  }
  y += 44;

  rows.forEach((r, idx) => {
    const rowH = 64;
    ctx.fillStyle = idx % 2 === 1 ? COLORS.zebra : COLORS.surface;
    ctx.fillRect(pad, y, innerW, rowH);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, y + rowH);
    ctx.lineTo(pad + innerW, y + rowH);
    ctx.stroke();

    const rowTotalKrw =
      (Number(r.airport) || 0) +
      (Number(r.charter) || 0) +
      (Number(r.overtime) || 0) +
      (Number(r.parking) || 0) +
      (Number(r.reimburse) || 0);
    const rowTotalCny =
      (Number(r.airportCny) || 0) +
      (Number(r.charterCny) || 0) +
      (Number(r.overtimeCny) || 0) +
      (Number(r.reimburseCny) || 0);

    const isCnyRow = r.carCurrency === 'CNY';
    const airportText = isCnyRow ? (r.airportCny ? formatRmb(r.airportCny) : '-') : r.airport ? formatMan(r.airport) : '-';
    const charterText = isCnyRow ? (r.charterCny ? formatRmb(r.charterCny) : '-') : r.charter ? formatMan(r.charter) : '-';
    const overtimeText = isCnyRow ? (r.overtimeCny ? formatRmb(r.overtimeCny) : '-') : r.overtime ? formatMan(r.overtime) : '-';
    const reimbParts = [];
    if (r.reimburse) reimbParts.push(formatMan(r.reimburse));
    if (r.reimburseCny) reimbParts.push(formatRmb(r.reimburseCny));
    const totalParts = [];
    if (rowTotalCny > 0) totalParts.push(formatRmb(rowTotalCny));
    if (rowTotalKrw > 0 || totalParts.length === 0) totalParts.push(totals.hasCny && rowTotalCny > 0 ? `${formatMan(rowTotalKrw)}万` : formatMan(rowTotalKrw));

    const dateShort = String(r.date || '').slice(5);
    const cells = [
      r.driver ? `${dateShort} ${r.driver}` : dateShort,
      r.time || '-',
      airportText,
      charterText,
      r.overtimeHours ? formatOvertimeHours(r.overtimeHours) : '-',
      overtimeText,
      r.parking ? formatMan(r.parking) : '-',
      reimbParts.join('+') || '-',
      totalParts.join(' + '),
      r.summary || '-',
    ];

    cx = pad;
    cells.forEach((val, ci) => {
      const col = cols[ci];
      ctx.fillStyle = ci === 8 ? COLORS.navyDark : COLORS.text;
      const weight = ci === 8 ? 700 : 400;
      const tx = col.align === 'right' ? cx + col.w - 6 : cx + 6;
      if (ci >= 2 && ci <= 8) {
        drawFitText(ctx, val, tx, y + 39, col.w - 12, weight, 18, 13, col.align);
      } else {
        ctx.font = `${weight} 18px ${FONT_FAMILY}`;
        drawTruncatedText(ctx, val, tx, y + 39, col.w - 12, col.align);
      }
      cx += col.w;
    });
    y += rowH;
  });

  // Total bar
  ctx.fillStyle = COLORS.accentBg;
  ctx.fillRect(pad, y, innerW, 48);
  ctx.fillStyle = COLORS.navyDark;
  if (totals.hasCny) {
    drawFitText(
      ctx,
      `人民币合计：${formatRmb(totals.grandTotalCny)}`,
      pad + 12,
      y + 31,
      innerW * 0.46,
      700,
      20,
      14,
      'left'
    );
    drawFitText(
      ctx,
      `韩元合计：${formatMan(totals.grandTotal)} 万（${formatKrw(totals.krwTotal)}）`,
      pad + innerW - 12,
      y + 31,
      innerW * 0.50,
      700,
      20,
      14,
      'right'
    );
  } else if (totals.rmbAmount !== null && totals.rmbAmount !== undefined) {
    drawFitText(
      ctx,
      `合计：${formatMan(totals.grandTotal)} 万韩元（折合 ${formatKrw(totals.krwTotal)}）`,
      pad + 12,
      y + 31,
      innerW * 0.58,
      700,
      19,
      14,
      'left'
    );
    drawFitText(
      ctx,
      `人民币 ${formatRmb(totals.rmbAmount)}`,
      pad + innerW - 12,
      y + 31,
      innerW * 0.38,
      700,
      21,
      15,
      'right'
    );
  } else {
    ctx.font = `700 20px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.fillText(`合计（折合 ${formatKrw(totals.krwTotal)}）`, pad + 12, y + 31);
    ctx.textAlign = 'right';
    ctx.fillText(`${formatMan(totals.grandTotal)} 万韩元`, pad + innerW - 12, y + 31);
  }
  y += 72;

  // Section 2: Expense Details
  if (expenses.length > 0) {
    ctx.fillStyle = COLORS.navy;
    ctx.font = `700 24px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.fillText(`二、代付消费逐笔明细（共 ${expenses.length} 笔）`, pad, y);
    y += 18;

    const eCols = [
      { label: '日期', w: 110, align: 'left' },
      { label: '分类', w: 130, align: 'left' },
      { label: '消费项目 / 备注', w: innerW - 460, align: 'left' },
      { label: '凭证', w: 90, align: 'center' },
      { label: '金额(万)', w: 130, align: 'right' },
    ];

    ctx.fillStyle = COLORS.tblHead;
    ctx.fillRect(pad, y, innerW, 42);
    ctx.fillStyle = COLORS.tblHeadText;
    ctx.font = `600 18px ${FONT_FAMILY}`;
    cx = pad;
    for (const col of eCols) {
      const tx = col.align === 'right' ? cx + col.w - 10 : col.align === 'center' ? cx + col.w / 2 : cx + 10;
      drawTruncatedText(ctx, col.label, tx, y + 28, col.w - 16, col.align);
      cx += col.w;
    }
    y += 42;

    expenses.forEach((e, idx) => {
      const rowH = 52;
      ctx.fillStyle = idx % 2 === 1 ? COLORS.zebra : COLORS.surface;
      ctx.fillRect(pad, y, innerW, rowH);
      ctx.strokeStyle = COLORS.border;
      ctx.beginPath();
      ctx.moveTo(pad, y + rowH);
      ctx.lineTo(pad + innerW, y + rowH);
      ctx.stroke();

      const desc = e.note ? `${e.item}（${e.note}）` : e.item;
      const amtDisplay = e.currency === 'CNY' ? formatRmb(e.amount) : formatMan(e.amount);
      const vals = [String(e.date || '').slice(5), e.category, desc, e.receiptId || '-', amtDisplay];
      cx = pad;
      vals.forEach((v, ci) => {
        const col = eCols[ci];
        ctx.fillStyle = ci === 3 && e.receiptId ? COLORS.navy : COLORS.text;
        ctx.font = `${ci === 4 ? '600' : '400'} 18px ${FONT_FAMILY}`;
        const tx = col.align === 'right' ? cx + col.w - 10 : col.align === 'center' ? cx + col.w / 2 : cx + 10;
        drawTruncatedText(ctx, v, tx, y + 33, col.w - 16, col.align);
        cx += col.w;
      });
      y += rowH;
    });
    y += 28;
  }

  // Settlement Box (KRW)
  if (totals.prepaid !== null) {
    drawRoundedRect(ctx, pad, y, innerW, 96, 12, COLORS.settleKrwBg, COLORS.settleKrwBorder);
    ctx.fillStyle = COLORS.text;
    ctx.font = `600 22px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    const settleText =
      totals.change >= 0
        ? `韩元已预付 ${formatMan(totals.prepaid)} 万  −  应收 ${formatMan(totals.grandTotal)} 万  =  应找零 ${formatMan(totals.change)} 万（${formatKrw(totals.change * 10000)}）`
        : `韩元已预付 ${formatMan(totals.prepaid)} 万  −  应收 ${formatMan(totals.grandTotal)} 万  =  尚需补付 ${formatMan(Math.abs(totals.change))} 万（${formatKrw(Math.abs(totals.change) * 10000)}）`;
    drawTruncatedText(ctx, settleText, pad + 24, y + 57, innerW - 48);
    y += 116;
  }

  // Settlement Box (CNY)
  if (totals.prepaidCny !== null && totals.prepaidCny !== undefined) {
    drawRoundedRect(ctx, pad, y, innerW, 96, 12, COLORS.accentBg, COLORS.gold);
    ctx.fillStyle = COLORS.navyDark;
    ctx.font = `600 22px ${FONT_FAMILY}`;
    ctx.textAlign = 'left';
    const settleCnyText =
      totals.changeCny >= 0
        ? `人民币已预付 ${formatRmb(totals.prepaidCny)}  −  应收 ${formatRmb(totals.grandTotalCny)}  =  应找零 ${formatRmb(totals.changeCny)}`
        : `人民币已预付 ${formatRmb(totals.prepaidCny)}  −  应收 ${formatRmb(totals.grandTotalCny)}  =  尚需补付 ${formatRmb(Math.abs(totals.changeCny))}`;
    drawTruncatedText(ctx, settleCnyText, pad + 24, y + 57, innerW - 48);
    y += 116;
  }

  // Pending warning banner
  if (totals.pendingCount > 0) {
    drawRoundedRect(ctx, pad, y, innerW, 64, 10, COLORS.warnBg, COLORS.warnBorder);
    ctx.fillStyle = COLORS.warnText;
    ctx.font = `600 20px ${FONT_FAMILY}`;
    drawTruncatedText(
      ctx,
      `提示：仍有 ${totals.pendingCount} 笔“待补填金额”的凭证草稿未计入本账单，请核对补齐。`,
      pad + 20,
      y + 40,
      innerW - 40
    );
    y += 80;
  }

  if (billJson.footnote) {
    ctx.fillStyle = COLORS.muted;
    ctx.font = `400 18px ${FONT_FAMILY}`;
    drawTruncatedText(ctx, `备注：${billJson.footnote}`, pad, y + 24, innerW);
    y += 44;
  }

  return y;
}

async function drawReceiptGrid(ctx, receipts, startY, pad, innerW) {
  const cellGap = 24;
  const cellW = (innerW - cellGap) / 2;
  let y = startY;

  for (let i = 0; i < receipts.length; i += 2) {
    for (let slot = 0; slot < 2 && i + slot < receipts.length; slot++) {
      const rc = receipts[i + slot];
      const cx = pad + slot * (cellW + cellGap);
      drawRoundedRect(ctx, cx, y, cellW, RECEIPT_CELL_H, 12, COLORS.surface, COLORS.border);

      ctx.fillStyle = COLORS.accentBg;
      ctx.fillRect(cx + 1, y + 1, cellW - 2, RECEIPT_CAP_H);
      ctx.fillStyle = COLORS.navyDark;
      ctx.font = `600 18px ${FONT_FAMILY}`;
      const amtStr = rc.amount ? `${formatMan(rc.amount)}万` : '';
      const cap = `${rc.id} | ${String(rc.date || '').slice(5)} | ${rc.title || '凭证'} ${amtStr}`.trim();
      drawTruncatedText(ctx, cap, cx + 12, y + 29, cellW - 24);

      const blob = rc.receiptObj?.blob;
      if (blob) {
        try {
          const img = await loadBlobAsImage(blob);
          const padImg = 12;
          const availW = cellW - padImg * 2;
          const availH = RECEIPT_IMG_BOX_H - padImg * 2;
          const scale = Math.min(availW / img.width, availH / img.height, 1);
          const dw = img.width * scale;
          const dh = img.height * scale;
          const dx = cx + (cellW - dw) / 2;
          const dy = y + RECEIPT_CAP_H + (RECEIPT_IMG_BOX_H - dh) / 2;
          ctx.drawImage(img, dx, dy, dw, dh);
        } catch {
          ctx.fillStyle = COLORS.muted;
          ctx.font = `400 18px ${FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.fillText('图片加载失败', cx + cellW / 2, y + RECEIPT_CAP_H + RECEIPT_IMG_BOX_H / 2);
        }
      } else {
        ctx.fillStyle = COLORS.muted;
        ctx.font = `400 18px ${FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.fillText('无图片数据', cx + cellW / 2, y + RECEIPT_CAP_H + RECEIPT_IMG_BOX_H / 2);
      }
    }
    y += RECEIPT_ROW_STEP;
  }

  return y;
}

function drawDeanSignature(ctx, rightX, centerY, height, color, alpha = 0.76) {
  if (typeof Path2D !== 'function') return;
  const scale = height / 64;
  const width = 180 * scale;
  const x = rightX - width;
  const y = centerY - height / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.8;
  ctx.stroke(
    new Path2D(
      'M18 48 C22 24, 28 12, 30 10 C28 24, 25 40, 26 48 M12 24 C28 14, 52 14, 54 28 C56 41, 35 49, 20 45'
    )
  );
  ctx.lineWidth = 1.7;
  ctx.stroke(
    new Path2D(
      'M56 38 C64 38, 72 33, 70 29 C67 25, 58 29, 58 37 C58 43, 66 45, 74 39 C80 34, 86 28, 92 29 C96 30, 96 39, 90 42 C84 44, 78 39, 82 33 C85 28, 93 29, 95 36 C96 42, 102 42, 106 35 C109 30, 113 28, 114 35 C115 41, 118 32, 124 30 C129 29, 131 37, 134 40 C138 42, 146 37, 152 32'
    )
  );
  ctx.beginPath();
  ctx.arc(158, 39, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFooter(ctx, totalH, pad, pageInfo) {
  ctx.fillStyle = COLORS.muted;
  ctx.font = `400 17px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  const label = pageInfo.totalPages > 1 ? `第 ${pageInfo.pageIndex} / ${pageInfo.totalPages} 页` : '共 1 页';
  ctx.fillText(label, pad, totalH - 26);
  drawDeanSignature(ctx, CANVAS_WIDTH - pad, totalH - 32, 38, COLORS.navyDark, 0.76);
}

function renderSummaryCanvas(billJson, totals, pageInfo, opts = {}) {
  const pad = 44;
  const innerW = CANVAS_WIDTH - pad * 2;
  const totalH = Math.min(MAX_CANVAS_HEIGHT, measureSummaryContentHeight(billJson, totals) + FOOTER_PADDING);

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLORS.pageBg;
  ctx.fillRect(0, 0, CANVAS_WIDTH, totalH);

  drawSummaryContent(ctx, billJson, totals, pad, innerW, opts);
  drawFooter(ctx, totalH, pad, pageInfo);
  return canvas;
}

async function renderCombinedCanvas(billJson, totals, pageInfo, opts = {}) {
  const pad = 44;
  const innerW = CANVAS_WIDTH - pad * 2;
  const receipts = pageInfo.receipts || [];
  const gridRows = Math.ceil(receipts.length / 2);
  const summaryEndY = measureSummaryContentHeight(billJson, totals);
  const totalH = Math.min(
    MAX_CANVAS_HEIGHT,
    summaryEndY + COMBINED_SECTION_OVERHEAD + gridRows * RECEIPT_ROW_STEP + FOOTER_PADDING
  );

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLORS.pageBg;
  ctx.fillRect(0, 0, CANVAS_WIDTH, totalH);

  let y = drawSummaryContent(ctx, billJson, totals, pad, innerW, opts);

  // Divider + Section Title
  ctx.fillStyle = COLORS.border;
  ctx.fillRect(pad, y, innerW, 2);
  y += 42;

  const sectionNum = (billJson.expenses || []).length > 0 ? '三' : '二';
  const totalCount = pageInfo.totalReceiptCount || receipts.length;
  const sub =
    totalCount > receipts.length
      ? `（本页显示前 ${receipts.length} 张 / 共 ${totalCount} 张）`
      : `（共 ${receipts.length} 张）`;

  ctx.fillStyle = COLORS.navy;
  ctx.font = `700 24px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.fillText(`${sectionNum}、刷卡与发票凭证${sub}`, pad, y);
  y += 26;

  await drawReceiptGrid(ctx, receipts, y, pad, innerW);
  drawFooter(ctx, totalH, pad, pageInfo);
  return canvas;
}

async function renderReceiptsCanvas(billJson, pageInfo) {
  const pad = 44;
  const innerW = CANVAS_WIDTH - pad * 2;
  const receipts = pageInfo.receipts || [];
  const gridRows = Math.ceil(receipts.length / 2);
  const totalH = Math.min(MAX_CANVAS_HEIGHT, 140 + gridRows * RECEIPT_ROW_STEP + 70);

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLORS.pageBg;
  ctx.fillRect(0, 0, CANVAS_WIDTH, totalH);

  // Header
  ctx.fillStyle = COLORS.bannerBg;
  ctx.fillRect(0, 0, CANVAS_WIDTH, 110);
  ctx.fillStyle = COLORS.gold;
  ctx.fillRect(0, 108, CANVAS_WIDTH, 2);
  ctx.fillStyle = COLORS.text;
  ctx.font = `700 32px ${FONT_FAMILY}`;
  drawTruncatedText(ctx, `${billJson.title} · 刷卡凭证附页`, pad, 68, innerW - 160);
  ctx.fillStyle = COLORS.gold;
  ctx.font = `500 20px ${FONT_FAMILY}`;
  ctx.textAlign = 'right';
  ctx.fillText(`第 ${pageInfo.pageIndex} / ${pageInfo.totalPages} 页`, CANVAS_WIDTH - pad, 66);

  await drawReceiptGrid(ctx, receipts, 140, pad, innerW);
  drawFooter(ctx, totalH, pad, pageInfo);
  return canvas;
}

export function collectTripDates(dayRecords = [], expenses = []) {
  const dateSet = new Set();
  for (const d of dayRecords || []) {
    if (d?.date) dateSet.add(String(d.date));
  }
  for (const e of expenses || []) {
    if (e?.date) dateSet.add(String(e.date));
  }
  return [...dateSet].sort((a, b) => a.localeCompare(b));
}

export function filterBundleByDate(trip, dayRecords = [], expenses = [], receipts = [], dateStr) {
  const dayRecordsForDate = (dayRecords || []).filter((d) => d.date === dateStr);
  const expensesForDate = (expenses || []).filter((e) => e.date === dateStr);
  const neededReceiptIds = new Set();
  for (const d of dayRecordsForDate) {
    for (const p of d.parkingItems || []) {
      if (p?.receiptId) neededReceiptIds.add(p.receiptId);
    }
  }
  for (const e of expensesForDate) {
    if (e?.receiptId) neededReceiptIds.add(e.receiptId);
  }
  const receiptsForDate = (receipts || []).filter((r) => neededReceiptIds.has(r.id));
  const dayTrip = { ...(trip || {}), prepaid: null, prepaidCny: null, rmbAmount: null };
  return {
    trip: dayTrip,
    dayRecords: dayRecordsForDate,
    expenses: expensesForDate,
    receipts: receiptsForDate,
  };
}

export async function renderBillPagesToBlobs(
  trip,
  dayRecords,
  expenses,
  receipts,
  { includeReceipts = true, mergeReceipts = false, headerTitle = null, filePrefix = null, date = null } = {}
) {
  const exportResult = buildBillExport(trip, dayRecords, expenses, receipts);
  const totals = calcTripTotals(trip, dayRecords, expenses);
  const pages = planBillPages(exportResult, totals, { includeReceipts, mergeReceipts });
  const safeTitle = (exportResult.billJson.title || 'bill').replace(/[\\/:*?"<>|]/g, '_');
  const baseName = filePrefix || `${safeTitle}_对账单`;

  const results = [];
  for (const page of pages) {
    let canvas;
    if (page.type === 'combined') {
      canvas = await renderCombinedCanvas(exportResult.billJson, totals, page, { headerTitle });
    } else if (page.type === 'summary') {
      canvas = renderSummaryCanvas(exportResult.billJson, totals, page, { headerTitle });
    } else {
      canvas = await renderReceiptsCanvas(exportResult.billJson, page);
    }
    const blob = await canvasToPngBlob(canvas);
    const suffix = pages.length > 1 ? `_P${page.pageIndex}` : '';
    results.push({
      filename: `${baseName}${suffix}.png`,
      blob,
      pageIndex: page.pageIndex,
      totalPages: page.totalPages,
      date,
    });
  }
  return results;
}

export async function renderSingleDayToBlobs(
  trip,
  dayRecords,
  expenses,
  receipts,
  dateStr,
  { includeReceipts = true } = {}
) {
  const sliced = filterBundleByDate(trip, dayRecords, expenses, receipts, dateStr);
  const safeTitle = (trip?.title || 'bill').replace(/[\\/:*?"<>|]/g, '_');
  const shortDate = String(dateStr || '').slice(5);
  return renderBillPagesToBlobs(sliced.trip, sliced.dayRecords, sliced.expenses, sliced.receipts, {
    includeReceipts,
    mergeReceipts: true,
    headerTitle: `${trip?.title || '行程'} · ${shortDate} 当日对账单`,
    filePrefix: `${safeTitle}_${dateStr}_当日对账单`,
    date: dateStr,
  });
}

export async function renderAllDaysToBlobs(
  trip,
  dayRecords,
  expenses,
  receipts,
  { includeReceipts = true } = {}
) {
  const dates = collectTripDates(dayRecords, expenses);
  const allPages = [];
  for (const dateStr of dates) {
    const dayPages = await renderSingleDayToBlobs(trip, dayRecords, expenses, receipts, dateStr, {
      includeReceipts,
    });
    allPages.push(...dayPages);
  }
  return allPages.map((p, idx) => ({
    ...p,
    pageIndex: idx + 1,
    totalPages: allPages.length,
  }));
}
