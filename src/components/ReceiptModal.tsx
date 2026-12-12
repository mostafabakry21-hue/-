import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Download,
  FileText,
  Printer,
  Share2,
  X,
} from 'lucide-react';
import {
  downloadPrintableReceiptHtml,
  generateReceiptPngBlob,
  triggerNativePrintWithDetection,
} from '../lib/receiptPrint';
import {
  PAYMENT_METHOD_LABELS,
  formatDateTime,
  formatMoney,
  shortId,
  type CompletedReceipt,
} from '../types/pos';

interface ReceiptModalProps {
  receipt: CompletedReceipt;
  storeName: string;
  currency: string;
  receiptFooter?: string;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  receipt,
  storeName,
  currency,
  receiptFooter = 'شكراً لزيارتكم — نسعد بخدمتكم دائماً',
  onClose,
}) => {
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

  const [portalEl, setPortalEl] = useState<HTMLElement | null>(null);
  const [printBlockedNotice, setPrintBlockedNotice] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const revokeTimerRef = useRef<number | null>(null);

  // Mount dedicated body-level print portal so printing bypasses modal transform/overflow clipping
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let el = document.getElementById('kashi-print-portal');
    let created = false;
    if (!el) {
      el = document.createElement('div');
      el.id = 'kashi-print-portal';
      el.setAttribute('dir', 'rtl');
      document.body.appendChild(el);
      created = true;
    }
    document.body.classList.add('kashi-has-print-portal');
    setPortalEl(el);

    return () => {
      document.body.classList.remove('kashi-has-print-portal');
      if (created && el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
      if (revokeTimerRef.current) {
        window.clearTimeout(revokeTimerRef.current);
      }
    };
  }, []);

  const handlePrint = () => {
    setPrintBlockedNotice(false);
    setExportStatus(null);
    triggerNativePrintWithDetection(() => {
      setPrintBlockedNotice(true);
    });
  };

  const handleShareOrSaveImage = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportStatus(null);
    try {
      const pngBlob = await generateReceiptPngBlob({
        receipt,
        storeName,
        currency,
        receiptFooter,
      });
      const fileName = `kashi-receipt-${shortId(receipt?.invoiceId, 10)}.png`;
      const file = new File([pngBlob], fileName, { type: 'image/png' });

      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          const canShareFiles =
            typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
          if (canShareFiles) {
            await navigator.share({
              files: [file],
              title: `إيصال بيع #${shortId(receipt?.invoiceId, 10)}`,
            });
            setExportStatus('تم إرسال صورة الإيصال إلى تطبيق الطباعة / المشاركة.');
            return;
          }
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            return;
          }
        }
      }

      const url = URL.createObjectURL(pngBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      if (revokeTimerRef.current) window.clearTimeout(revokeTimerRef.current);
      revokeTimerRef.current = window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setExportStatus('تم حفظ صورة الإيصال (80mm) — يمكنك طباعتها من المعرض أو تطبيق الطابعة.');
    } catch (err) {
      setExportStatus(err instanceof Error ? err.message : 'تعذر تصدير صورة الإيصال.');
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadHtml = () => {
    setExportStatus(null);
    downloadPrintableReceiptHtml({
      receipt,
      storeName,
      currency,
      receiptFooter,
    });
    setExportStatus('تم تنزيل ملف الطباعة (HTML) — افتحه بالمتصفح للطباعة الفورية.');
  };

  const receiptSheet = (
    <div className="thermal-receipt-print-area mx-auto max-w-[300px] bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3 text-slate-950">
      <div className="text-center border-b border-dashed border-slate-400 pb-3 space-y-1">
        <div className="text-base font-extrabold tracking-tight">{storeName}</div>
        <div className="text-[11px] font-semibold text-slate-700">
          {hasTax ? 'فاتورة ضريبية مبسطة' : 'فاتورة مبيعات'}
        </div>
        <div className="text-[11px] text-slate-700 font-mono-num font-semibold">
          رقم الفاتورة: #{shortId(receipt?.invoiceId, 14)}
        </div>
        <div className="text-[11px] text-slate-700">{formatDateTime(receipt?.createdAt)}</div>
        <div className="text-[11px] text-slate-700">
          الكاشير: {receipt?.cashierName || 'كاشير'} ·{' '}
          {PAYMENT_METHOD_LABELS[receipt?.paymentMethod] || ''}
        </div>
        {receipt?.customerName && (
          <div className="text-[11px] font-medium text-slate-800">
            العميل: {receipt.customerName}
          </div>
        )}
        {receipt?.invoiceNotes && (
          <div className="text-[10px] text-slate-600">
            ملاحظة: {receipt.invoiceNotes}
          </div>
        )}
      </div>

      {/* Items Table */}
      <table className="w-full text-[11px] border-collapse">
        <thead>
          <tr className="border-b border-dashed border-slate-400 text-slate-700">
            <th className="py-1.5 text-right font-bold">الصنف</th>
            <th className="py-1.5 text-center font-bold">ك</th>
            <th className="py-1.5 text-left font-bold">الإجمالي</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200/70">
          {safeItems.length === 0 ? (
            <tr>
              <td colSpan={3} className="py-2 text-center text-[11px] text-slate-500">
                فاتورة مبيعات ({formatMoney(safeTotal, currency)})
              </td>
            </tr>
          ) : (
            safeItems.map((item, idx) => (
              <tr key={`${item?.name ?? 'item'}-${idx}`}>
                <td className="py-1.5 pl-1 align-top">
                  <div className="font-bold text-slate-950 leading-snug">{item?.name || 'صنف'}</div>
                  <div className="text-[10px] text-slate-600 font-mono-num">
                    {formatMoney(item?.unitPrice ?? 0, currency)}
                  </div>
                </td>
                <td className="py-1.5 text-center font-mono-num font-semibold align-top">
                  {item?.quantity ?? 0}
                </td>
                <td className="py-1.5 text-left font-mono-num font-bold align-top whitespace-nowrap">
                  {formatMoney(item?.totalPrice ?? 0, currency)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      {/* Totals Breakdown */}
      <div className="border-t border-dashed border-slate-400 pt-2.5 space-y-1 text-xs">
        <div className="flex items-center justify-between text-slate-700">
          <span>
            {!hasTax
              ? 'المجموع الفرعي'
              : isTaxInclusive
                ? 'المجموع (شامل الضريبة)'
                : 'المجموع قبل الضريبة'}
          </span>
          <span className="font-mono-num">{formatMoney(safeSubtotal, currency)}</span>
        </div>
        {safeDiscount > 0 && (
          <div className="flex items-center justify-between text-slate-800 font-semibold">
            <span>الخصم</span>
            <span className="font-mono-num">-{formatMoney(safeDiscount, currency)}</span>
          </div>
        )}
        {hasTax && (
          <div className="flex items-center justify-between text-slate-700">
            <span>
              ضريبة القيمة المضافة ({safeTaxRate}%{isTaxInclusive ? ' - مشمولة' : ''})
            </span>
            <span className="font-mono-num">{formatMoney(safeTaxAmount, currency)}</span>
          </div>
        )}
        <div className="flex items-center justify-between text-sm font-extrabold text-slate-950 pt-1.5 border-t border-slate-300">
          <span>الإجمالي النهائي</span>
          <span className="font-mono-num">{formatMoney(safeTotal, currency)}</span>
        </div>
        {receipt?.paymentMethod === 'cash' && (
          <>
            <div className="flex items-center justify-between text-[11px] text-slate-700 pt-1">
              <span>المدفوع نقداً</span>
              <span className="font-mono-num">{formatMoney(safePaid, currency)}</span>
            </div>
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-950">
              <span>الباقي للعميل</span>
              <span className="font-mono-num">{formatMoney(safeChange, currency)}</span>
            </div>
          </>
        )}
      </div>

      <div className="border-t border-dashed border-slate-400 pt-2.5 text-center space-y-1">
        <p className="text-[11px] font-medium text-slate-700">{receiptFooter}</p>
        {refCode && (
          <p dir="ltr" className="text-[10px] font-mono-num text-slate-500">
            {refCode}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div
        className="no-print fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] shadow-lg overflow-hidden animate-pos-sheet max-h-[92vh] flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
              <h2 className="text-base font-bold text-slate-900">
                إيصال البيع الحراري (80mm)
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق الفاتورة"
              className="min-h-[44px] min-w-[44px] -ml-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center touch-press"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 sm:p-5 overflow-y-auto bg-slate-50/70 space-y-3">
            {receipt.offlinePendingSync && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2">
                <CloudOff className="w-4 h-4 text-amber-700 shrink-0" />
                <span>تم حفظ الفاتورة محلياً وستُرفع للسحابة تلقائياً عند توفر الاتصال.</span>
              </div>
            )}

            {printBlockedNotice && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs leading-relaxed flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">الطباعة المباشرة محجوبة من نافذة المعاينة أو المتصفح</div>
                  <div className="mt-0.5">
                    استخدم زر <strong>«صورة / مشاركة للطابعة»</strong> لإرسالها مباشرة لتطبيق الطابعة الحرارية أو حفظها، أو زر <strong>«ملف طباعة»</strong> للطباعة من المتصفح فوراً.
                  </div>
                </div>
              </div>
            )}

            {exportStatus && (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{exportStatus}</span>
              </div>
            )}

            {receiptSheet}
          </div>

          <div className="p-4 border-t border-[#E2E8F0] bg-white space-y-2.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrint}
                className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-900 text-sm font-semibold flex items-center justify-center gap-2 touch-press whitespace-nowrap"
              >
                <Printer className="w-4 h-4 text-emerald-700" />
                <span>طباعة إيصال 80mm</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center touch-press whitespace-nowrap"
              >
                فاتورة جديدة
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exportBusy}
                onClick={handleShareOrSaveImage}
                className="min-h-[40px] px-3 py-2 rounded-xl border border-[#E2E8F0] bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 touch-press"
              >
                <Share2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>{exportBusy ? 'جاري التجهيز...' : 'صورة / مشاركة للطابعة'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadHtml}
                className="min-h-[40px] px-3 py-2 rounded-xl border border-[#E2E8F0] bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 touch-press"
              >
                <FileText className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>ملف طباعة (HTML)</span>
                <Download className="w-3 h-3 text-slate-400 shrink-0" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {portalEl && createPortal(receiptSheet, portalEl)}
    </>
  );
};
