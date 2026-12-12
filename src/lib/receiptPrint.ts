import {
  PAYMENT_METHOD_LABELS,
  formatDateTime,
  formatMoney,
  shortId,
  type CompletedReceipt,
} from '../types/pos';

export interface PrintTriggerResult {
  dialogOpened: boolean;
}

/**
 * Triggers native browser printing synchronously inside the user gesture and detects
 * whether the host browser / sandboxed iframe suppressed `window.print()`.
 */
export function triggerNativePrintWithDetection(onBlocked?: () => void): void {
  if (typeof window === 'undefined') return;

  let printStarted = false;
  const onBeforePrint = () => {
    printStarted = true;
  };
  const onBlur = () => {
    printStarted = true;
  };

  window.addEventListener('beforeprint', onBeforePrint, { once: true });
  window.addEventListener('blur', onBlur, { once: true });

  try {
    window.print();
  } catch {
    printStarted = false;
  }

  window.setTimeout(() => {
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('blur', onBlur);
    if (!printStarted && document.hasFocus()) {
      onBlocked?.();
    }
  }, 550);
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPrintableReceiptHtml(params: {
  receipt: CompletedReceipt;
  storeName: string;
  currency: string;
  receiptFooter: string;
}): string {
  const { receipt, storeName, currency, receiptFooter } = params;
  const safeTaxRate = Number(receipt?.taxRate ?? 0) || 0;
  const safeTaxAmount = Number(receipt?.taxAmount ?? 0) || 0;
  const hasTax = safeTaxRate > 0 && safeTaxAmount > 0;
  const isTaxInclusive = Boolean(receipt?.taxInclusive && hasTax);
  const safeSubtotal = Number(receipt?.subtotal ?? 0) || 0;
  const safeDiscount = Number(receipt?.discount ?? 0) || 0;
  const safeTotal = Number(receipt?.total ?? 0) || 0;
  const safePaid = Number(receipt?.paidAmount ?? safeTotal) || 0;
  const safeChange = Number(receipt?.changeAmount ?? 0) || 0;
  const safeItems = Array.isArray(receipt?.items) ? receipt.items : [];
  const refCode = String(receipt?.idempotencyKey || receipt?.invoiceId || '').slice(0, 18);

  const itemsRowsHtml = safeItems
    .map(
      (item) => `
      <tr>
        <td style="padding:6px 0;vertical-align:top;">
          <div style="font-weight:700;color:#000;">${escapeHtml(item?.name || 'صنف')}</div>
          <div style="font-size:10px;color:#444;font-family:monospace;">${escapeHtml(formatMoney(item?.unitPrice ?? 0, currency))}</div>
        </td>
        <td style="padding:6px 4px;text-align:center;font-weight:600;vertical-align:top;">${escapeHtml(item?.quantity ?? 0)}</td>
        <td style="padding:6px 0;text-align:left;font-weight:700;white-space:nowrap;vertical-align:top;">${escapeHtml(formatMoney(item?.totalPrice ?? 0, currency))}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>فاتورة #${escapeHtml(shortId(receipt?.invoiceId, 14))}</title>
  <style>
    @page { size: 80mm auto; margin: 3mm; }
    * { box-sizing: border-box; }
    body {
      font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif;
      background: #f8fafc;
      color: #000;
      margin: 0;
      padding: 16px;
      direction: rtl;
    }
    .sheet {
      width: 76mm;
      max-width: 100%;
      margin: 0 auto;
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 12px;
      font-size: 12px;
      line-height: 1.45;
    }
    .header { text-align: center; border-bottom: 1px dashed #94a3b8; padding-bottom: 10px; margin-bottom: 10px; }
    .store { font-size: 16px; font-weight: 800; margin-bottom: 4px; }
    .meta { font-size: 11px; color: #334155; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th { border-bottom: 1px dashed #94a3b8; padding: 5px 0; font-weight: 700; color: #334155; }
    tr + tr td { border-top: 1px solid #f1f5f9; }
    .totals { border-top: 1px dashed #94a3b8; margin-top: 10px; padding-top: 8px; }
    .row { display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 12px; }
    .grand { font-size: 14px; font-weight: 800; border-top: 1px solid #cbd5e1; padding-top: 6px; margin-top: 6px; }
    .footer { border-top: 1px dashed #94a3b8; margin-top: 10px; padding-top: 8px; text-align: center; font-size: 11px; color: #334155; }
    .actions { text-align: center; margin-top: 14px; }
    .btn {
      background: #064e3b; color: #fff; border: 0; border-radius: 8px;
      padding: 10px 18px; font-size: 13px; font-weight: 700; cursor: pointer;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .sheet { border: 0; border-radius: 0; width: 72mm; padding: 2mm; }
      .actions { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="store">${escapeHtml(storeName)}</div>
      <div class="meta">${hasTax ? 'فاتورة ضريبية مبسطة' : 'فاتورة مبيعات'}</div>
      <div class="meta">رقم الفاتورة: #${escapeHtml(shortId(receipt?.invoiceId, 14))}</div>
      <div class="meta">${escapeHtml(formatDateTime(receipt?.createdAt))}</div>
      <div class="meta">الكاشير: ${escapeHtml(receipt?.cashierName || 'كاشير')} · ${escapeHtml(PAYMENT_METHOD_LABELS[receipt?.paymentMethod] || '')}</div>
      ${receipt?.customerName ? `<div class="meta">العميل: ${escapeHtml(receipt.customerName)}</div>` : ''}
      ${receipt?.invoiceNotes ? `<div class="meta">ملاحظة: ${escapeHtml(receipt.invoiceNotes)}</div>` : ''}
    </div>
    <table>
      <thead>
        <tr>
          <th style="text-align:right;">الصنف</th>
          <th style="text-align:center;">ك</th>
          <th style="text-align:left;">الإجمالي</th>
        </tr>
      </thead>
      <tbody>${itemsRowsHtml}</tbody>
    </table>
    <div class="totals">
      <div class="row">
        <span>${!hasTax ? 'المجموع الفرعي' : isTaxInclusive ? 'المجموع (شامل الضريبة)' : 'المجموع قبل الضريبة'}</span>
        <span>${escapeHtml(formatMoney(safeSubtotal, currency))}</span>
      </div>
      ${safeDiscount > 0 ? `<div class="row"><span>الخصم</span><span>-${escapeHtml(formatMoney(safeDiscount, currency))}</span></div>` : ''}
      ${hasTax ? `<div class="row"><span>ضريبة القيمة المضافة (${escapeHtml(safeTaxRate)}%${isTaxInclusive ? ' - مشمولة' : ''})</span><span>${escapeHtml(formatMoney(safeTaxAmount, currency))}</span></div>` : ''}
      <div class="row grand">
        <span>الإجمالي النهائي</span>
        <span>${escapeHtml(formatMoney(safeTotal, currency))}</span>
      </div>
      ${
        receipt?.paymentMethod === 'cash'
          ? `<div class="row"><span>المدفوع نقداً</span><span>${escapeHtml(formatMoney(safePaid, currency))}</span></div>
             <div class="row" style="font-weight:700;"><span>الباقي للعميل</span><span>${escapeHtml(formatMoney(safeChange, currency))}</span></div>`
          : ''
      }
    </div>
    <div class="footer">
      <div>${escapeHtml(receiptFooter)}</div>
      ${refCode ? `<div dir="ltr" style="font-size:10px;color:#64748b;margin-top:4px;">${escapeHtml(refCode)}</div>` : ''}
    </div>
  </div>
  <div class="actions">
    <button class="btn" onclick="window.print()">طباعة الفاتورة الآن</button>
  </div>
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () {
        try { window.print(); } catch (e) {}
      }, 250);
    });
  </script>
</body>
</html>`;
}

export function downloadPrintableReceiptHtml(params: {
  receipt: CompletedReceipt;
  storeName: string;
  currency: string;
  receiptFooter: string;
}): void {
  const html = buildPrintableReceiptHtml(params);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `kashi-receipt-${shortId(params.receipt?.invoiceId, 10)}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Generates a crisp 576px-wide (80mm @ 203dpi) PNG image of the Arabic RTL thermal receipt
 * for direct Bluetooth/Wi-Fi thermal printer apps (via Android/iOS Share) or saving.
 */
export async function generateReceiptPngBlob(params: {
  receipt: CompletedReceipt;
  storeName: string;
  currency: string;
  receiptFooter: string;
}): Promise<Blob> {
  const { receipt, storeName, currency, receiptFooter } = params;
  const safeTaxRate = Number(receipt?.taxRate ?? 0) || 0;
  const safeTaxAmount = Number(receipt?.taxAmount ?? 0) || 0;
  const hasTax = safeTaxRate > 0 && safeTaxAmount > 0;
  const isTaxInclusive = Boolean(receipt?.taxInclusive && hasTax);
  const safeSubtotal = Number(receipt?.subtotal ?? 0) || 0;
  const safeDiscount = Number(receipt?.discount ?? 0) || 0;
  const safeTotal = Number(receipt?.total ?? 0) || 0;
  const safePaid = Number(receipt?.paidAmount ?? safeTotal) || 0;
  const safeChange = Number(receipt?.changeAmount ?? 0) || 0;
  const safeItems = Array.isArray(receipt?.items) ? receipt.items : [];
  const refCode = String(receipt?.idempotencyKey || receipt?.invoiceId || '').slice(0, 18);

  const width = 576;
  const padX = 28;
  const baseHeaderLines = 5 + (receipt?.customerName ? 1 : 0) + (receipt?.invoiceNotes ? 1 : 0);
  const totalLines =
    2 +
    (safeDiscount > 0 ? 1 : 0) +
    (hasTax ? 1 : 0) +
    (receipt?.paymentMethod === 'cash' ? 2 : 0);
  const estimatedHeight = Math.max(
    520,
    180 + baseHeaderLines * 28 + safeItems.length * 58 + totalLines * 32 + 130
  );

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = estimatedHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('تعذر إنشاء صورة الإيصال.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, estimatedHeight);
  ctx.fillStyle = '#0f172a';

  let y = 44;

  const drawDashedLine = () => {
    ctx.save();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(width - padX, y);
    ctx.stroke();
    ctx.restore();
    y += 22;
  };

  const drawCentered = (text: string, font: string, color = '#0f172a', step = 28) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, width / 2, y, width - padX * 2);
    y += step;
  };

  const drawKeyVal = (label: string, value: string, bold = false, fontSize = 20) => {
    ctx.font = `${bold ? '700' : '500'} ${fontSize}px Cairo, Tahoma, Arial, sans-serif`;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'right';
    ctx.fillText(label, width - padX, y);
    ctx.textAlign = 'left';
    ctx.fillText(value, padX, y);
    y += fontSize + 12;
  };

  // Header
  drawCentered(storeName, '800 28px Cairo, Tahoma, Arial, sans-serif', '#0f172a', 34);
  drawCentered(
    hasTax ? 'فاتورة ضريبية مبسطة' : 'فاتورة مبيعات',
    '600 18px Cairo, Tahoma, Arial, sans-serif',
    '#334155',
    26
  );
  drawCentered(
    `رقم الفاتورة: #${shortId(receipt?.invoiceId, 14)}`,
    '600 18px Cairo, Tahoma, Arial, sans-serif',
    '#1e293b',
    26
  );
  drawCentered(formatDateTime(receipt?.createdAt), '500 17px Cairo, Tahoma, Arial, sans-serif', '#475569', 26);
  drawCentered(
    `الكاشير: ${receipt?.cashierName || 'كاشير'} · ${PAYMENT_METHOD_LABELS[receipt?.paymentMethod] || ''}`,
    '500 17px Cairo, Tahoma, Arial, sans-serif',
    '#334155',
    26
  );
  if (receipt?.customerName) {
    drawCentered(`العميل: ${receipt.customerName}`, '600 17px Cairo, Tahoma, Arial, sans-serif', '#1e293b', 26);
  }
  if (receipt?.invoiceNotes) {
    drawCentered(`ملاحظة: ${receipt.invoiceNotes}`, '500 16px Cairo, Tahoma, Arial, sans-serif', '#475569', 24);
  }

  y += 6;
  drawDashedLine();

  // Table Header
  ctx.font = '700 18px Cairo, Tahoma, Arial, sans-serif';
  ctx.fillStyle = '#334155';
  ctx.textAlign = 'right';
  ctx.fillText('الصنف', width - padX, y);
  ctx.textAlign = 'center';
  ctx.fillText('ك', 195, y);
  ctx.textAlign = 'left';
  ctx.fillText('الإجمالي', padX, y);
  y += 14;
  drawDashedLine();

  // Items
  for (const item of safeItems) {
    ctx.font = '700 19px Cairo, Tahoma, Arial, sans-serif';
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'right';
    ctx.fillText(String(item?.name || 'صنف').slice(0, 26), width - padX, y);

    ctx.textAlign = 'center';
    ctx.fillText(String(item?.quantity ?? 0), 195, y);

    ctx.textAlign = 'left';
    ctx.fillText(formatMoney(item?.totalPrice ?? 0, currency), padX, y);
    y += 24;

    ctx.font = '500 16px Cairo, Tahoma, Arial, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(formatMoney(item?.unitPrice ?? 0, currency), width - padX, y);
    y += 26;
  }

  drawDashedLine();

  // Totals
  drawKeyVal(
    !hasTax
      ? 'المجموع الفرعي'
      : isTaxInclusive
        ? 'المجموع (شامل الضريبة)'
        : 'المجموع قبل الضريبة',
    formatMoney(safeSubtotal, currency),
    false,
    19
  );
  if (safeDiscount > 0) {
    drawKeyVal('الخصم', `-${formatMoney(safeDiscount, currency)}`, true, 19);
  }
  if (hasTax) {
    drawKeyVal(
      `ضريبة القيمة المضافة (${safeTaxRate}%${isTaxInclusive ? ' - مشمولة' : ''})`,
      formatMoney(safeTaxAmount, currency),
      false,
      19
    );
  }

  y += 4;
  drawKeyVal('الإجمالي النهائي', formatMoney(safeTotal, currency), true, 24);

  if (receipt?.paymentMethod === 'cash') {
    drawKeyVal('المدفوع نقداً', formatMoney(safePaid, currency), false, 18);
    drawKeyVal('الباقي للعميل', formatMoney(safeChange, currency), true, 18);
  }

  y += 6;
  drawDashedLine();

  drawCentered(receiptFooter, '600 17px Cairo, Tahoma, Arial, sans-serif', '#334155', 26);
  if (refCode) {
    drawCentered(refCode, '500 14px monospace', '#64748b', 22);
  }

  // Crop final canvas cleanly to exact content height
  const finalHeight = Math.min(estimatedHeight, y + 20);
  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = width;
  outputCanvas.height = finalHeight;
  const outCtx = outputCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('تعذر تحضير الصورة النهائية.');
  }
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, width, finalHeight);
  outCtx.drawImage(canvas, 0, 0, width, finalHeight, 0, 0, width, finalHeight);

  return new Promise<Blob>((resolve, reject) => {
    outputCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('تعذر تحويل الفاتورة إلى صورة PNG.'));
    }, 'image/png');
  });
}
