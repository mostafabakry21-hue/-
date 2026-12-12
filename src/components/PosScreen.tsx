import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Barcode,
  Banknote,
  Building2,
  CreditCard,
  KeyRound,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce';
import { createOfflineInvoiceAtomic, recordLocalAuditEvent } from '../lib/offlineDb';
import {
  safeRandomUUID,
  sanitizeSearchQuery,
  sanitizeText,
  toSafeNonNegativeMoney,
  toSafePositiveInt,
} from '../lib/security';
import { AdminPinModal } from './AdminPinModal';
import { ProductThumbnail } from './ProductThumbnail';
import {
  extractRawErrorMessage,
  formatMoney,
  isCloudFallbackError,
  translatePosError,
  type CartItem,
  type CompletedReceipt,
  type ConnectionMode,
  type PaymentMethod,
  type PosCategory,
  type PosProduct,
  type PosProfile,
  type PosShift,
  type RpcInvoiceItemPayload,
} from '../types/pos';

interface PosScreenProps {
  supabase: SupabaseClient;
  connectionMode: ConnectionMode;
  profile: PosProfile;
  products: PosProduct[];
  categories: PosCategory[];
  activeShift: PosShift | null;
  loadingData: boolean;
  currency: string;
  taxEnabled?: boolean;
  defaultTaxRate?: number;
  taxInclusive?: boolean;
  maxCashierDiscountPercent?: number;
  cart: CartItem[];
  onAddToCart: (product: PosProduct) => void;
  onUpdateQty: (productId: string, nextQty: number) => void;
  onRemoveFromCart: (productId: string) => void;
  onClearCart: () => void;
  onGoToShifts: () => void;
  onSaleCompleted: (receipt: CompletedReceipt) => void;
  onRefreshProducts: () => void;
  onAutoSwitchOffline: (reason: string) => void;
}

const INITIAL_VISIBLE_PRODUCTS = 60;

interface ProductCardProps {
  product: PosProduct;
  categoryName: string;
  categoryColor: string | null;
  inCartQty: number;
  currency: string;
  onAdd: (product: PosProduct) => void;
}

const ProductCard = memo<ProductCardProps>(
  ({ product, categoryName, categoryColor, inCartQty, currency, onAdd }) => {
    const outOfStock = product.stock_quantity <= 0;
    const lowStock = !outOfStock && product.stock_quantity <= product.min_stock_alert;
    const maxReached = inCartQty >= product.stock_quantity;

    return (
      <button
        type="button"
        disabled={outOfStock || maxReached}
        onClick={() => onAdd(product)}
        className={`group relative h-full text-right bg-white border rounded-2xl p-3 flex flex-col justify-between touch-press transition-colors shadow-xs ${
          outOfStock
            ? 'border-[#E2E8F0] opacity-55 cursor-not-allowed'
            : inCartQty > 0
              ? 'border-emerald-700 bg-emerald-50/40'
              : 'border-[#E2E8F0] hover:border-emerald-300'
        }`}
      >
        <div className="w-full">
          <div className="relative mb-2.5 aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-100">
            <ProductThumbnail
              name={product.name}
              imageUrl={product.image_url}
              categoryName={categoryName}
              categoryColor={categoryColor}
              className="w-full h-full rounded-xl border-0"
              imgClassName="transition-transform duration-200 group-hover:scale-[1.03]"
            />
            {inCartQty > 0 && (
              <span className="absolute top-1.5 left-1.5 min-w-[26px] h-[26px] px-1.5 rounded-lg bg-gradient-to-l from-[#064E3B] to-[#0F766E] text-white text-xs font-mono-num font-bold flex items-center justify-center shadow-sm animate-pos-pop">
                {inCartQty}
              </span>
            )}
          </div>

          <h3 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2">
            {product.name}
          </h3>

          <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500 truncate">
            {categoryColor && (
              <span
                className="w-2 h-2 rounded-sm shrink-0"
                style={{ backgroundColor: categoryColor }}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{categoryName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num shrink-0">المتاح: {product.stock_quantity}</span>
          </div>
        </div>

        <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between gap-2 w-full">
          <span className="text-sm sm:text-base font-extrabold text-slate-900 font-mono-num">
            {formatMoney(product.sale_price, currency)}
          </span>

          {outOfStock ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>نفد</span>
            </span>
          ) : lowStock ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>منخفض</span>
            </span>
          ) : (
            <span className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-800 flex items-center justify-center shrink-0">
              <Plus className="w-4 h-4" />
            </span>
          )}
        </div>
      </button>
    );
  }
);
ProductCard.displayName = 'ProductCard';

interface CartRowProps {
  item: CartItem;
  currency: string;
  onUpdateQty: (productId: string, nextQty: number) => void;
  onRemove: (productId: string) => void;
}

const CartRow = memo<CartRowProps>(({ item, currency, onUpdateQty, onRemove }) => {
  const lineTotal = item.quantity * item.product.sale_price;
  const atStockMax = item.quantity >= item.product.stock_quantity;

  return (
    <div className="py-3 border-b border-slate-100 last:border-b-0 flex items-center justify-between gap-2.5">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <ProductThumbnail
          name={item.product.name}
          imageUrl={item.product.image_url}
          className="w-14 aspect-[4/3] rounded-lg"
        />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold text-slate-900 truncate">
            {item.product.name}
          </div>
          <div className="text-xs text-slate-500 font-mono-num mt-0.5">
            {formatMoney(item.product.sale_price, currency)} × {item.quantity} ={' '}
            <span className="text-slate-900 font-semibold">
              {formatMoney(lineTotal, currency)}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => onUpdateQty(item.product.id, item.quantity - 1)}
          aria-label="إنقاص الكمية"
          className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press"
        >
          <Minus className="w-4 h-4" />
        </button>
        <span className="w-8 text-center text-sm font-mono-num font-bold text-slate-900">
          {item.quantity}
        </span>
        <button
          type="button"
          disabled={atStockMax}
          onClick={() => onUpdateQty(item.product.id, item.quantity + 1)}
          aria-label="زيادة الكمية"
          className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-40 flex items-center justify-center touch-press"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => onRemove(item.product.id)}
          aria-label="حذف الصنف"
          className="min-h-[40px] min-w-[40px] rounded-xl text-slate-400 hover:text-red-700 hover:bg-red-50 flex items-center justify-center touch-press"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});
CartRow.displayName = 'CartRow';

export const PosScreen: React.FC<PosScreenProps> = ({
  supabase,
  connectionMode,
  profile,
  products,
  categories,
  activeShift,
  loadingData,
  currency,
  taxEnabled = false,
  defaultTaxRate = 0,
  taxInclusive = false,
  maxCashierDiscountPercent = 10,
  cart,
  onAddToCart,
  onUpdateQty,
  onRemoveFromCart,
  onClearCart,
  onGoToShifts,
  onSaleCompleted,
  onRefreshProducts,
  onAutoSwitchOffline,
}) => {
  const isAdmin = profile.role === 'admin' && profile.is_active;
  const safeProductsList = products ?? [];
  const safeCategoriesList = categories ?? [];
  const safeCartList = cart ?? [];

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 150);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_PRODUCTS);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const [discountInput, setDiscountInput] = useState('');
  const [taxRateInput, setTaxRateInput] = useState(
    String(taxEnabled ? (defaultTaxRate ?? 0) : 0)
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [paidInput, setPaidInput] = useState('');
  const [customerNameInput, setCustomerNameInput] = useState('');
  const [invoiceNotesInput, setInvoiceNotesInput] = useState('');
  const [showCustomerFields, setShowCustomerFields] = useState(false);

  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [adminDiscountApproval, setAdminDiscountApproval] = useState<{
    approvedBy: string;
    signature: string;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const idempotencyKeyRef = useRef<string>(safeRandomUUID());
  const saleSubmittingRef = useRef(false);

  // Sync taxRate whenever store VAT setting updates
  useEffect(() => {
    setTaxRateInput(String(taxEnabled ? (defaultTaxRate ?? 0) : 0));
  }, [defaultTaxRate, taxEnabled]);

  // Cleanup scan notice timer on unmount
  useEffect(() => {
    return () => {
      if (scanTimerRef.current) {
        window.clearTimeout(scanTimerRef.current);
      }
    };
  }, []);

  // Auto-focus barcode/search input & global shortcut '/' or F2
  useEffect(() => {
    searchInputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (e.key === 'F2' || (!isInput && e.key === '/')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Reset pagination when search/category changes
  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_PRODUCTS);
  }, [debouncedSearch, selectedCategoryId]);

  const showScanMessage = useCallback((msg: string) => {
    setScanNotice(msg);
    if (scanTimerRef.current) {
      window.clearTimeout(scanTimerRef.current);
    }
    scanTimerRef.current = window.setTimeout(() => setScanNotice(null), 2200);
  }, []);

  const categoryMap = useMemo(() => {
    const map = new Map<string, PosCategory>();
    for (const c of safeCategoriesList) {
      if (c?.id) map.set(c.id, c);
    }
    return map;
  }, [safeCategoriesList]);

  const cartQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of safeCartList) {
      if (item?.product?.id) {
        map.set(item.product.id, item.quantity ?? 0);
      }
    }
    return map;
  }, [safeCartList]);

  // Pre-indexed product structures for instant O(1) barcode lookup and fast search across thousands of SKUs
  const { activeProducts, barcodeIndexMap, searchableEntries } = useMemo(() => {
    const active: PosProduct[] = [];
    const barcodeMap = new Map<string, PosProduct>();
    const entries: Array<{
      product: PosProduct;
      nameLower: string;
      barcodeLower: string;
    }> = [];

    for (const p of safeProductsList) {
      if (!p || !p.is_active) continue;
      active.push(p);
      const bLower = p.barcode ? String(p.barcode).toLowerCase() : '';
      if (bLower) {
        barcodeMap.set(bLower, p);
      }
      entries.push({
        product: p,
        nameLower: String(p.name ?? '').toLowerCase(),
        barcodeLower: bLower,
      });
    }
    return {
      activeProducts: active,
      barcodeIndexMap: barcodeMap,
      searchableEntries: entries,
    };
  }, [safeProductsList]);

  const filteredProducts = useMemo(() => {
    const q = sanitizeSearchQuery(debouncedSearch).toLowerCase();
    const matches: PosProduct[] = [];
    for (const entry of searchableEntries) {
      if (selectedCategoryId !== 'all' && entry.product.category_id !== selectedCategoryId) {
        continue;
      }
      if (!q || entry.nameLower.includes(q) || entry.barcodeLower.includes(q)) {
        matches.push(entry.product);
      }
    }
    return matches;
  }, [searchableEntries, debouncedSearch, selectedCategoryId]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleLimit),
    [filteredProducts, visibleLimit]
  );

  const subtotal = useMemo(
    () =>
      Number(
        safeCartList
          .reduce(
            (sum, item) =>
              sum + (Number(item?.quantity) || 0) * toSafeNonNegativeMoney(item?.product?.sale_price ?? 0),
            0
          )
          .toFixed(2)
      ),
    [safeCartList]
  );

  const rawDiscountNum = discountInput.trim() === '' ? 0 : Number.parseFloat(discountInput);
  const discountNegative = Number.isNaN(rawDiscountNum) || rawDiscountNum < 0;
  const discountExceedsSubtotal = !discountNegative && rawDiscountNum > subtotal;
  const discount = discountNegative ? 0 : Math.min(subtotal, toSafeNonNegativeMoney(rawDiscountNum));

  const safeDiscountCapPct = Math.max(0, Math.min(100, Number(maxCashierDiscountPercent) || 0));
  const maxCashierDiscountAmount = Number(((subtotal * safeDiscountCapPct) / 100).toFixed(2));
  const exceedsCashierDiscountLimit =
    !isAdmin && subtotal > 0 && discount > maxCashierDiscountAmount + 0.001;
  const discountSignature = `${subtotal.toFixed(2)}:${discount.toFixed(2)}`;
  const isDiscountApproved =
    !exceedsCashierDiscountLimit || adminDiscountApproval?.signature === discountSignature;
  const discountPercentActual =
    subtotal > 0 ? Number(((discount / subtotal) * 100).toFixed(1)) : 0;

  const taxableBase = Math.max(0, Number((subtotal - discount).toFixed(2)));
  const parsedAdminTax = Number.parseFloat(taxRateInput);
  const effectiveTaxRate = !taxEnabled
    ? 0
    : isAdmin
      ? Math.max(0, Math.min(100, Number.isFinite(parsedAdminTax) ? Number(parsedAdminTax.toFixed(2)) : 0))
      : Math.max(0, Math.min(100, Number.isFinite(Number(defaultTaxRate)) ? Number(Number(defaultTaxRate).toFixed(2)) : 0));

  const isTaxInclusive = Boolean(taxEnabled && taxInclusive && effectiveTaxRate > 0);
  let taxAmount = 0;
  let total = taxableBase;
  if (effectiveTaxRate > 0) {
    if (isTaxInclusive) {
      const baseExcl = Number((taxableBase / (1 + effectiveTaxRate / 100)).toFixed(2));
      taxAmount = Number(Math.max(0, taxableBase - baseExcl).toFixed(2));
      total = taxableBase;
    } else {
      taxAmount = Number(((taxableBase * effectiveTaxRate) / 100).toFixed(2));
      total = Number((taxableBase + taxAmount).toFixed(2));
    }
  }
  const totalUnits = useMemo(
    () => safeCartList.reduce((sum, item) => sum + (Number(item?.quantity) || 0), 0),
    [safeCartList]
  );

  const parsedPaid =
    paidInput.trim() === '' ? total : toSafeNonNegativeMoney(Number.parseFloat(paidInput) || 0);
  const changeAmount = paymentMethod === 'cash' ? Math.max(0, parsedPaid - total) : 0;
  const cashShortage = paymentMethod === 'cash' && paidInput.trim() !== '' && parsedPaid < total;

  const handleBarcodeSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const raw = sanitizeSearchQuery(searchInput);
      if (!raw) return;

      const exactBarcode = barcodeIndexMap.get(raw.toLowerCase());
      const target = exactBarcode || (filteredProducts.length === 1 ? filteredProducts[0] : null);

      if (!target) {
        showScanMessage('لم يتم العثور على صنف مطابق للباركود.');
        searchInputRef.current?.select();
        return;
      }
      if (target.stock_quantity <= 0 || (cartQtyMap.get(target.id) || 0) >= target.stock_quantity) {
        showScanMessage(`المخزون غير كافٍ للصنف: ${target.name}`);
        searchInputRef.current?.select();
        return;
      }
      onAddToCart(target);
      setSearchInput('');
      setCheckoutError(null);
      searchInputRef.current?.focus();
    },
    [searchInput, barcodeIndexMap, filteredProducts, cartQtyMap, onAddToCart, showScanMessage]
  );

  const handleClear = useCallback(() => {
    onClearCart();
    setDiscountInput('');
    setPaidInput('');
    setCustomerNameInput('');
    setInvoiceNotesInput('');
    setAdminDiscountApproval(null);
    setCheckoutError(null);
    idempotencyKeyRef.current = safeRandomUUID();
  }, [onClearCart]);

  const handleAddProduct = useCallback(
    (product: PosProduct) => {
      setCheckoutError(null);
      onAddToCart(product);
    },
    [onAddToCart]
  );

  const finalizeReceiptAndReset = useCallback(
    (
      invoiceId: string,
      currentKey: string,
      offlinePendingSync: boolean,
      cleanCustomer: string | null,
      cleanNotes: string | null
    ) => {
      const receipt: CompletedReceipt = {
        invoiceId,
        idempotencyKey: currentKey,
        createdAt: new Date().toISOString(),
        cashierName: profile.full_name,
        paymentMethod,
        customerName: cleanCustomer,
        invoiceNotes: cleanNotes,
        subtotal: Number(subtotal.toFixed(2)),
        discount: Number(discount.toFixed(2)),
        taxRate: effectiveTaxRate,
        taxAmount,
        taxInclusive: isTaxInclusive,
        total: Number(total.toFixed(2)),
        paidAmount: paymentMethod === 'cash' ? parsedPaid : total,
        changeAmount: Number(changeAmount.toFixed(2)),
        offlinePendingSync,
        items: safeCartList.map((item) => {
          const safeQty = toSafePositiveInt(item.quantity, 1, item.product.stock_quantity);
          const safePrice = toSafeNonNegativeMoney(item.product.sale_price);
          return {
            name: item.product.name,
            quantity: safeQty,
            unitPrice: safePrice,
            totalPrice: Number((safeQty * safePrice).toFixed(2)),
          };
        }),
      };

      idempotencyKeyRef.current = safeRandomUUID();
      onClearCart();
      setDiscountInput('');
      setPaidInput('');
      setCustomerNameInput('');
      setInvoiceNotesInput('');
      setAdminDiscountApproval(null);
      setMobileCartOpen(false);
      onSaleCompleted(receipt);
    },
    [
      profile.full_name,
      paymentMethod,
      subtotal,
      discount,
      effectiveTaxRate,
      taxAmount,
      isTaxInclusive,
      total,
      parsedPaid,
      changeAmount,
      safeCartList,
      onClearCart,
      onSaleCompleted,
    ]
  );

  const validateBeforeCheckout = (): boolean => {
    if (!activeShift) {
      setCheckoutError('لا توجد وردية مفتوحة. افتح وردية أولاً قبل إصدار الفاتورة.');
      return false;
    }
    if (cart.length === 0) {
      setCheckoutError('السلة فارغة، أضف صنفاً واحداً على الأقل.');
      return false;
    }
    for (const item of cart) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        setCheckoutError('لا يُسمح بكمية صفر أو سالبة في السلة.');
        return false;
      }
      if (item.product.sale_price < 0) {
        setCheckoutError('تم رصد سعر غير صالح لأحد الأصناف.');
        return false;
      }
    }
    if (discountNegative) {
      setCheckoutError('قيمة الخصم لا يمكن أن تكون سالبة.');
      return false;
    }
    if (discountExceedsSubtotal) {
      setCheckoutError('قيمة الخصم لا يمكن أن تتجاوز إجمالي الفاتورة.');
      return false;
    }
    if (cashShortage) {
      setCheckoutError('المبلغ المدفوع أقل من الإجمالي النهائي.');
      return false;
    }
    return true;
  };

  const executeSale = async (approvedByAdmin?: string | null) => {
    if (saleSubmittingRef.current || submitting) return;
    setCheckoutError(null);
    if (!validateBeforeCheckout() || !activeShift) return;

    const cleanCustomer = sanitizeText(customerNameInput, 100) || null;
    const rawNotes = sanitizeText(invoiceNotesInput, 200);
    const cleanNotes = approvedByAdmin
      ? sanitizeText(
          rawNotes
            ? `${rawNotes} (اعتماد خصم: ${approvedByAdmin})`
            : `اعتماد خصم إضافي بواسطة: ${approvedByAdmin}`,
          200
        )
      : rawNotes || null;

    saleSubmittingRef.current = true;
    setSubmitting(true);
    const currentKey = idempotencyKeyRef.current;

    const itemsPayload: RpcInvoiceItemPayload[] = safeCartList.map((item) => {
      const safeQty = toSafePositiveInt(item.quantity, 1, item.product.stock_quantity);
      const safePrice = toSafeNonNegativeMoney(item.product.sale_price);
      return {
        product_id: item.product.id,
        quantity: safeQty,
        unit_price: safePrice,
        total_price: Number((safeQty * safePrice).toFixed(2)),
      };
    });

    try {
      if (connectionMode === 'offline') {
        const localRes = await createOfflineInvoiceAtomic({
          idempotencyKey: currentKey,
          shiftId: activeShift.id,
          cashierId: profile.id,
          cashierName: profile.full_name,
          customerName: cleanCustomer,
          invoiceNotes: cleanNotes,
          subtotal: Number(subtotal.toFixed(2)),
          discount: Number(discount.toFixed(2)),
          taxRate: effectiveTaxRate,
          taxAmount,
          taxInclusive: isTaxInclusive,
          total: Number(total.toFixed(2)),
          paymentMethod,
          items: itemsPayload,
          queueForSync: true,
        });
        finalizeReceiptAndReset(localRes.invoice.id, currentKey, true, cleanCustomer, cleanNotes);
        return;
      }

      const { data, error } = await supabase.rpc('create_pos_invoice_atomic', {
        p_idempotency_key: currentKey,
        p_shift_id: activeShift.id,
        p_subtotal: Number(subtotal.toFixed(2)),
        p_discount: Number(discount.toFixed(2)),
        p_total: Number(total.toFixed(2)),
        p_payment_method: paymentMethod,
        p_items: itemsPayload,
      });

      if (error) {
        if (isCloudFallbackError(error)) {
          const localRes = await createOfflineInvoiceAtomic({
            idempotencyKey: currentKey,
            shiftId: activeShift.id,
            cashierId: profile.id,
            cashierName: profile.full_name,
            customerName: cleanCustomer,
            invoiceNotes: cleanNotes,
            subtotal: Number(subtotal.toFixed(2)),
            discount: Number(discount.toFixed(2)),
            taxRate: effectiveTaxRate,
            taxAmount,
            taxInclusive: isTaxInclusive,
            total: Number(total.toFixed(2)),
            paymentMethod,
            items: itemsPayload,
            queueForSync: true,
          });
          onAutoSwitchOffline(extractRawErrorMessage(error));
          finalizeReceiptAndReset(localRes.invoice.id, currentKey, true, cleanCustomer, cleanNotes);
          return;
        }
        throw error;
      }

      const rawId =
        typeof data === 'string' || typeof data === 'number'
          ? String(data)
          : (data as { id?: string | number; invoice_id?: string | number } | null)?.id !==
                undefined
            ? String((data as { id: string | number }).id)
            : (data as { invoice_id?: string | number } | null)?.invoice_id !== undefined
              ? String((data as { invoice_id: string | number }).invoice_id)
              : currentKey;

      await createOfflineInvoiceAtomic({
        idempotencyKey: currentKey,
        shiftId: activeShift.id,
        cashierId: profile.id,
        cashierName: profile.full_name,
        customerName: cleanCustomer,
        invoiceNotes: cleanNotes,
        subtotal: Number(subtotal.toFixed(2)),
        discount: Number(discount.toFixed(2)),
        taxRate: effectiveTaxRate,
        taxAmount,
        taxInclusive: isTaxInclusive,
        total: Number(total.toFixed(2)),
        paymentMethod,
        items: itemsPayload,
        queueForSync: false,
      }).catch(() => {});

      finalizeReceiptAndReset(rawId || currentKey, currentKey, false, cleanCustomer, cleanNotes);
    } catch (err) {
      if (isCloudFallbackError(err)) {
        try {
          const localRes = await createOfflineInvoiceAtomic({
            idempotencyKey: currentKey,
            shiftId: activeShift.id,
            cashierId: profile.id,
            cashierName: profile.full_name,
            customerName: cleanCustomer,
            invoiceNotes: cleanNotes,
            subtotal: Number(subtotal.toFixed(2)),
            discount: Number(discount.toFixed(2)),
            taxRate: effectiveTaxRate,
            taxAmount,
            taxInclusive: isTaxInclusive,
            total: Number(total.toFixed(2)),
            paymentMethod,
            items: itemsPayload,
            queueForSync: true,
          });
          onAutoSwitchOffline(extractRawErrorMessage(err));
          finalizeReceiptAndReset(localRes.invoice.id, currentKey, true, cleanCustomer, cleanNotes);
          return;
        } catch (localErr) {
          setCheckoutError(translatePosError(localErr));
          return;
        }
      }
      setCheckoutError(translatePosError(err));
    } finally {
      saleSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleCheckout = async () => {
    if (saleSubmittingRef.current || submitting) return;
    setCheckoutError(null);
    if (!validateBeforeCheckout()) return;

    if (exceedsCashierDiscountLimit && !isDiscountApproved) {
      setPinModalOpen(true);
      return;
    }

    await executeSale(adminDiscountApproval?.approvedBy || null);
  };

  const renderCartBody = () => (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#E2E8F0] shrink-0">
        <div className="flex items-center gap-2">
          <ShoppingBag className="w-4 h-4 text-emerald-700" />
          <h2 className="text-base font-bold text-slate-900">سلة المشتريات</h2>
          <span className="text-xs text-slate-500 font-mono-num">
            ({totalUnits})
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCustomerFields((v) => !v)}
            className={`min-h-[38px] px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1 transition-colors ${
              showCustomerFields || customerNameInput || invoiceNotesInput
                ? 'bg-emerald-50 text-emerald-800'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <UserRound className="w-3.5 h-3.5" />
            <span>عميل / ملاحظة</span>
          </button>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="min-h-[38px] px-2.5 rounded-xl text-xs font-semibold text-red-700 hover:bg-red-50 touch-press whitespace-nowrap"
            >
              إفراغ
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileCartOpen(false)}
            aria-label="طي السلة"
            className="lg:hidden min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center touch-press"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {showCustomerFields && (
        <div className="px-4 py-2.5 bg-slate-50 border-b border-[#E2E8F0] space-y-2 shrink-0">
          <input
            type="text"
            maxLength={100}
            value={customerNameInput}
            onChange={(e) => setCustomerNameInput(e.target.value)}
            placeholder="اسم العميل (اختياري)"
            className="w-full min-h-[36px] px-3 rounded-lg border border-[#E2E8F0] bg-white text-xs text-slate-900 focus:outline-none focus:border-emerald-700"
          />
          <input
            type="text"
            maxLength={200}
            value={invoiceNotesInput}
            onChange={(e) => setInvoiceNotesInput(e.target.value)}
            placeholder="ملاحظات الفاتورة (اختياري)"
            className="w-full min-h-[36px] px-3 rounded-lg border border-[#E2E8F0] bg-white text-xs text-slate-900 focus:outline-none focus:border-emerald-700"
          />
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4">
        {cart.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            اختر الأصناف من القائمة أو امسح الباركود لإضافتها للفاتورة.
          </div>
        ) : (
          cart.map((item) => (
            <CartRow
              key={item.product.id}
              item={item}
              currency={currency}
              onUpdateQty={onUpdateQty}
              onRemove={onRemoveFromCart}
            />
          ))
        )}
      </div>

      <div className="border-t border-[#E2E8F0] bg-slate-50/70 p-4 space-y-3 shrink-0">
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label htmlFor="pos-discount" className="block text-[11px] font-medium text-slate-600 mb-1">
              الخصم ({currency})
            </label>
            <input
              id="pos-discount"
              type="number"
              inputMode="decimal"
              min="0"
              max={subtotal > 0 ? subtotal : undefined}
              step="0.5"
              placeholder="0.00"
              value={discountInput}
              onChange={(e) => {
                setCheckoutError(null);
                setDiscountInput(e.target.value);
              }}
              className={`w-full min-h-[40px] px-2.5 rounded-xl border bg-white text-slate-900 text-xs sm:text-sm font-mono-num focus:outline-none ${
                discountNegative || discountExceedsSubtotal
                  ? 'border-red-400 focus:border-red-600'
                  : 'border-slate-300 focus:border-emerald-700'
              }`}
            />
          </div>

          <div>
            <label htmlFor="pos-tax" className="block text-[11px] font-medium text-slate-600 mb-1">
              {taxEnabled ? (isTaxInclusive ? 'الضريبة (شاملة %)' : 'الضريبة (%)') : 'الضريبة (0%)'}
            </label>
            <input
              id="pos-tax"
              type="number"
              inputMode="decimal"
              min="0"
              max="100"
              step="0.5"
              readOnly={!isAdmin || !taxEnabled}
              disabled={!isAdmin || !taxEnabled}
              title={
                !taxEnabled
                  ? 'ضريبة القيمة المضافة معطلة حالياً من إعدادات المتجر'
                  : isAdmin
                    ? 'نسبة الضريبة'
                    : 'نسبة الضريبة يحددها مدير النظام فقط'
              }
              value={!taxEnabled ? '0' : isAdmin ? taxRateInput : String(effectiveTaxRate)}
              onChange={(e) => setTaxRateInput(e.target.value)}
              className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-600 text-slate-900 text-xs sm:text-sm font-mono-num focus:outline-none focus:border-emerald-700"
            />
          </div>

          {paymentMethod === 'cash' ? (
            <div>
              <label htmlFor="pos-paid" className="block text-[11px] font-medium text-slate-600 mb-1">
                المدفوع ({currency})
              </label>
              <input
                id="pos-paid"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.5"
                placeholder={total.toFixed(2)}
                value={paidInput}
                onChange={(e) => setPaidInput(e.target.value)}
                className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs sm:text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
            </div>
          ) : (
            <div className="flex flex-col justify-end">
              <div className="text-[11px] text-slate-500">المطلوب</div>
              <div className="text-sm font-bold text-slate-900 font-mono-num mt-1 truncate">
                {formatMoney(total, currency)}
              </div>
            </div>
          )}
        </div>

        {(discountNegative || discountExceedsSubtotal) && (
          <div className="text-[11px] font-semibold text-red-700">
            {discountNegative
              ? 'لا يُسمح بقيمة خصم سالبة.'
              : 'لا يُسمح بخصم يتجاوز المجموع الفرعي للفاتورة.'}
          </div>
        )}

        {!isAdmin && !discountNegative && !discountExceedsSubtotal && (
          <div className="text-[11px] flex items-center justify-between gap-2">
            {exceedsCashierDiscountLimit ? (
              isDiscountApproved ? (
                <span className="inline-flex items-center gap-1 text-emerald-800 font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    تم اعتماد الخصم ({discountPercentActual}%) بواسطة {adminDiscountApproval?.approvedBy}
                  </span>
                </span>
              ) : (
                <div className="w-full p-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-between gap-2">
                  <span>
                    الخصم ({discountPercentActual}%) يتجاوز حد الكاشير ({safeDiscountCapPct}%)
                  </span>
                  <button
                    type="button"
                    onClick={() => setPinModalOpen(true)}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-700 text-white font-semibold"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>موافقة المدير</span>
                  </button>
                </div>
              )
            ) : (
              <span className="text-slate-500">
                الحد المسموح للكاشير بدون موافقة: حتى {safeDiscountCapPct}%
                {subtotal > 0 ? ` (${formatMoney(maxCashierDiscountAmount, currency)})` : ''}
              </span>
            )}
          </div>
        )}

        {paymentMethod === 'cash' && cart.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setPaidInput(total.toFixed(2))}
              className="min-h-[34px] px-2.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 touch-press"
            >
              بالضبط
            </button>
            {[10, 50, 100, 200, 500].map((note) => (
              <button
                key={note}
                type="button"
                onClick={() => setPaidInput(String(note))}
                className="min-h-[34px] px-2.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-100 text-xs font-mono-num text-slate-700 whitespace-nowrap shrink-0 touch-press"
              >
                {note}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-200/70 rounded-xl">
          {(
            [
              { id: 'cash', icon: Banknote, label: 'نقدي' },
              { id: 'card', icon: CreditCard, label: 'شبكة' },
              { id: 'bank_transfer', icon: Building2, label: 'تحويل' },
            ] as const
          ).map(({ id, icon: Icon, label }) => {
            const active = paymentMethod === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setPaymentMethod(id)}
                className={`min-h-[40px] px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white text-emerald-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-1 text-xs pt-1">
          <div className="flex items-center justify-between text-slate-600">
            <span>المجموع الفرعي</span>
            <span className="font-mono-num">{formatMoney(subtotal, currency)}</span>
          </div>
          {discount > 0 && (
            <div className="flex items-center justify-between text-amber-700">
              <span>الخصم</span>
              <span className="font-mono-num">-{formatMoney(discount, currency)}</span>
            </div>
          )}
          {effectiveTaxRate > 0 && taxAmount > 0 && (
            <div className="flex items-center justify-between text-slate-600">
              <span>
                الضريبة ({effectiveTaxRate}%{isTaxInclusive ? ' شاملة' : ''})
              </span>
              <span className="font-mono-num">{formatMoney(taxAmount, currency)}</span>
            </div>
          )}
          <div className="flex items-center justify-between text-base font-extrabold text-slate-900 pt-1">
            <span>الإجمالي</span>
            <span className="font-mono-num">{formatMoney(total, currency)}</span>
          </div>
          {paymentMethod === 'cash' && cart.length > 0 && (
            <div
              className={`flex items-center justify-between text-xs font-semibold ${
                cashShortage
                  ? 'text-red-700'
                  : 'text-emerald-800'
              }`}
            >
              <span>{cashShortage ? 'المتبقي الناقص' : 'الباقي للعميل'}</span>
              <span className="font-mono-num">
                {cashShortage
                  ? formatMoney(total - parsedPaid, currency)
                  : formatMoney(changeAmount, currency)}
              </span>
            </div>
          )}
        </div>

        {checkoutError && (
          <div
            role="alert"
            dir="auto"
            className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start justify-between gap-2 break-words"
          >
            <span className="leading-relaxed">{checkoutError}</span>
            <button
              type="button"
              onClick={handleCheckout}
              disabled={submitting}
              className="shrink-0 px-2.5 py-1 rounded-lg bg-red-700 text-white text-[11px] font-semibold whitespace-nowrap"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        <button
          type="button"
          disabled={
            submitting ||
            cart.length === 0 ||
            !activeShift ||
            cashShortage ||
            discountNegative ||
            discountExceedsSubtotal
          }
          onClick={handleCheckout}
          className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed touch-press shadow-sm shadow-emerald-950/20"
        >
          <span>
            {submitting
              ? 'جاري تسجيل الفاتورة...'
              : !activeShift
                ? 'افتح وردية أولاً لإتمام البيع'
                : `إتمام البيع وطباعة الإيصال · ${formatMoney(total, currency)}`}
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="animate-pos-view flex flex-col lg:flex-row gap-4 lg:gap-6 items-start">
      <div className="w-full lg:flex-1 min-w-0 space-y-3.5">
        {!activeShift && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-amber-900 text-xs sm:text-sm">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>لا توجد وردية مفتوحة حالياً. يجب فتح وردية قبل إصدار أي فاتورة.</span>
            </div>
            <button
              type="button"
              onClick={onGoToShifts}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold touch-press whitespace-nowrap"
            >
              فتح وردية الآن
            </button>
          </div>
        )}

        {/* Search & Auto-Focused Barcode Scanner Bar */}
        <form onSubmit={handleBarcodeSubmit} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="search"
              autoFocus
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="ابحث بالاسم أو امسح الباركود واضغط Enter (اختصار / أو F2)..."
              className="w-full min-h-[46px] pr-10 pl-10 py-2.5 rounded-xl border border-[#E2E8F0] bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  searchInputRef.current?.focus();
                }}
                aria-label="مسح البحث"
                className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <span
                title="امسح الباركود واضغط Enter للإضافة السريعة"
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
              >
                <Barcode className="w-4 h-4" />
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onRefreshProducts}
            aria-label="تحديث الأصناف"
            className="min-h-[46px] min-w-[46px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
          </button>
        </form>

        {scanNotice && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs animate-pos-view">
            {scanNotice}
          </div>
        )}

        {/* Categories Interactive Filter Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => setSelectedCategoryId('all')}
            className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 touch-press ${
              selectedCategoryId === 'all'
                ? 'bg-gradient-to-r from-[#064E3B] to-[#0F766E] text-white shadow-xs'
                : 'bg-white border border-[#E2E8F0] text-slate-700 hover:bg-slate-100'
            }`}
          >
            الكل ({activeProducts.length})
          </button>
          {safeCategoriesList.map((cat) => {
            const active = selectedCategoryId === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategoryId(cat.id)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 touch-press ${
                  active
                    ? 'bg-gradient-to-r from-[#064E3B] to-[#0F766E] text-white shadow-xs'
                    : 'bg-white border border-[#E2E8F0] text-slate-700 hover:bg-slate-100'
                }`}
              >
                {cat.color_code && (
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: cat.color_code }}
                    aria-hidden="true"
                  />
                )}
                <span>{cat.name}</span>
              </button>
            );
          })}
        </div>

        {/* Mobile Cart Trigger */}
        <div className="lg:hidden">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-between gap-3 touch-press"
          >
            <span className="flex items-center gap-2">
              <ShoppingBag className="w-4 h-4" />
              <span>{cart.length > 0 ? `عرض السلة (${totalUnits})` : 'السلة فارغة'}</span>
            </span>
            <span className="font-mono-num">{formatMoney(total, currency)}</span>
          </button>
        </div>

        {/* Product Grid (Windowed for 1000+ SKU performance) */}
        {loadingData && activeProducts.length === 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="rounded-2xl bg-white border border-[#E2E8F0] p-3 space-y-2.5 animate-pulse"
              >
                <div className="aspect-[4/3] w-full rounded-xl bg-slate-200/70" />
                <div className="h-4 w-3/4 rounded bg-slate-200/70" />
                <div className="h-3 w-1/2 rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-10 text-center">
            <p className="text-sm font-medium text-slate-700">
              لا توجد أصناف مطابقة للبحث الحالي.
            </p>
            {(searchInput || selectedCategoryId !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setSelectedCategoryId('all');
                }}
                className="mt-3 min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                إظهار كل الأصناف
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4 pb-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
              {visibleProducts.map((product) => {
                const cat = product.category_id ? categoryMap.get(product.category_id) : undefined;
                return (
                  <ProductCard
                    key={product.id}
                    product={product}
                    categoryName={cat?.name || 'عام'}
                    categoryColor={cat?.color_code || null}
                    inCartQty={cartQtyMap.get(product.id) || 0}
                    currency={currency}
                    onAdd={handleAddProduct}
                  />
                );
              })}
            </div>

            {filteredProducts.length > visibleProducts.length && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 60)}
                  className="min-h-[42px] px-5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs sm:text-sm font-semibold touch-press"
                >
                  عرض المزيد ({filteredProducts.length - visibleProducts.length} صنف متبقي)
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Desktop Persistent Cart Panel */}
      <aside className="hidden lg:flex w-[390px] xl:w-[420px] shrink-0 bg-white border border-[#E2E8F0] rounded-2xl shadow-xs overflow-hidden sticky top-[72px] max-h-[calc(100vh-92px)] flex-col">
        {renderCartBody()}
      </aside>

      {/* Mobile Expandable Cart Sheet */}
      {mobileCartOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end justify-center animate-pos-backdrop"
          onClick={() => setMobileCartOpen(false)}
        >
          <div
            className="w-full max-h-[90vh] bg-white rounded-t-3xl border-t border-[#E2E8F0] flex flex-col overflow-hidden animate-pos-sheet pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto my-2.5 shrink-0" />
            {renderCartBody()}
          </div>
        </div>
      )}

      {/* Admin Override PIN Modal for Discount Above Cashier Limit */}
      {pinModalOpen && (
        <AdminPinModal
          actor={profile}
          title="موافقة المدير على الخصم"
          description={`الخصم المطلوب ${formatMoney(discount, currency)} (${discountPercentActual}%) يتجاوز الحد الأقصى المسموح للكاشير (${safeDiscountCapPct}%). أدخل رمز مرور المدير للاعتماد الفوري.`}
          actionType="discount_override"
          meta={{
            subtotal,
            discount,
            discount_percent: discountPercentActual,
            cashier_limit_percent: safeDiscountCapPct,
          }}
          onCancel={() => setPinModalOpen(false)}
          onApproved={async (approvedBy) => {
            setAdminDiscountApproval({ approvedBy, signature: discountSignature });
            setPinModalOpen(false);
            recordLocalAuditEvent(profile.id, profile.full_name, 'discount_override_approved', {
              approved_by: approvedBy,
              subtotal,
              discount,
              discount_percent: discountPercentActual,
            }).catch(() => undefined);
            await executeSale(approvedBy);
          }}
        />
      )}
    </div>
  );
};
