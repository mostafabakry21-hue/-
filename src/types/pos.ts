export type PosRole = 'admin' | 'cashier' | 'inventory';

export type PaymentMethod = 'cash' | 'card' | 'bank_transfer';

export type ShiftStatus = 'open' | 'closed';

export type InvoiceStatus = 'completed' | 'voided';

export type AppTab = 'dashboard' | 'pos' | 'shifts' | 'inventory' | 'invoices' | 'users';

export type ConnectionMode = 'cloud' | 'offline';

export interface PosStoreSettings {
  id: string;
  store_name: string;
  currency: string;
  tax_rate?: number;
  tax_enabled?: boolean;
  tax_inclusive?: boolean;
  tax_number?: string;
  store_phone?: string;
  store_address?: string;
  receipt_footer?: string;
  updated_at?: string | null;
  updated_by?: string | null;
}

export interface PosProfile {
  id: string;
  full_name: string;
  username?: string;
  email?: string;
  role: PosRole;
  is_active: boolean;
  password_hash?: string;
}

export interface PosCategory {
  id: string;
  name: string;
  color_code: string | null;
}

export interface PosProduct {
  id: string;
  barcode: string | null;
  name: string;
  cost_price: number;
  sale_price: number;
  stock_quantity: number;
  min_stock_alert: number;
  category_id: string | null;
  image_url?: string | null;
  is_active: boolean;
}

export interface PosShift {
  id: string;
  cashier_id: string;
  opening_balance: number;
  closing_balance: number | null;
  status: ShiftStatus;
  opened_at: string;
  closed_at: string | null;
}

export interface PosCashOut {
  id: string;
  shift_id: string;
  cashier_id: string;
  cashier_name: string;
  amount: number;
  reason: string;
  approved_by?: string | null;
  created_at: string;
}

export interface PosInvoice {
  id: string;
  idempotency_key: string;
  shift_id: string;
  cashier_id: string;
  subtotal: number;
  discount: number;
  tax_rate?: number;
  tax_amount?: number;
  tax_inclusive?: boolean;
  total: number;
  payment_method: PaymentMethod;
  status: InvoiceStatus;
  customer_name?: string | null;
  invoice_notes?: string | null;
  refund_reason?: string | null;
  refunded_at?: string | null;
  sync_status?: 'synced' | 'pending';
  created_at: string;
}

export interface PosInvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string;
  product_name?: string;
  quantity: number;
  unit_price: number;
  cost_price?: number;
  total_price: number;
}

export interface PosAuditLog {
  id: string;
  user_id: string | null;
  actor_name?: string;
  action: string;
  details: unknown;
  created_at: string;
}

export interface CartItem {
  product: PosProduct;
  quantity: number;
}

export interface RpcInvoiceItemPayload {
  product_id: string;
  quantity: number;
  unit_price: number;
  total_price: number;
}

export interface CompletedReceipt {
  invoiceId: string;
  idempotencyKey: string;
  createdAt: string;
  cashierName: string;
  paymentMethod: PaymentMethod;
  customerName?: string | null;
  invoiceNotes?: string | null;
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  taxInclusive?: boolean;
  total: number;
  paidAmount: number;
  changeAmount: number;
  offlinePendingSync?: boolean;
  items: Array<{
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
  }>;
}

export type SyncOperationType =
  | 'create_invoice'
  | 'void_invoice'
  | 'upsert_product'
  | 'delete_product'
  | 'create_category'
  | 'open_shift'
  | 'close_shift'
  | 'upsert_profile';

export interface OfflineSyncOperation {
  id: string;
  type: SyncOperationType;
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError?: string | null;
}

export const ROLE_LABELS: Record<PosRole, string> = {
  admin: 'مدير النظام',
  cashier: 'كاشير',
  inventory: 'أمين مخزون',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'نقدي',
  card: 'شبكة / بطاقة',
  bank_transfer: 'تحويل بنكي',
};

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  completed: 'مكتملة',
  voided: 'مرتجع / ملغاة',
};

export const SHIFT_STATUS_LABELS: Record<ShiftStatus, string> = {
  open: 'مفتوحة',
  closed: 'مغلقة',
};

export function formatMoney(value: number | string | null | undefined, currency = 'ر.س'): string {
  const num = Number(value);
  const safe = Number.isFinite(num) ? num : 0;
  return `${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}

export function formatNumber(value: number | string | null | undefined): string {
  const num = Number(value);
  const safe = Number.isFinite(num) ? num : 0;
  return safe.toLocaleString('en-US');
}

export function shortId(value: unknown, length = 8): string {
  if (value === null || value === undefined) return '—';
  const str = String(value);
  return str.length > length ? str.slice(0, length) : str;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString('ar-SA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString();
  }
}

export function formatTimeOnly(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleTimeString('ar-SA', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function extractRawErrorMessage(err: unknown): string {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err.trim() || 'Unknown error';

  const errObj = typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const rawMessage =
    errObj && typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message.trim()
      : errObj && typeof errObj.error_description === 'string' && errObj.error_description.trim()
        ? errObj.error_description.trim()
        : errObj && typeof errObj.error === 'string' && errObj.error.trim()
          ? errObj.error.trim()
          : '';

  if (!rawMessage) {
    try {
      return JSON.stringify(err);
    } catch {
      return 'Unknown error';
    }
  }

  const code = errObj && typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code.trim() : '';
  const details =
    errObj && typeof errObj.details === 'string' && errObj.details.trim() ? errObj.details.trim() : '';

  return [rawMessage, code ? `(${code})` : '', details ? `— ${details}` : ''].filter(Boolean).join(' ');
}

export function isNetworkError(err: unknown): boolean {
  const msg = extractRawErrorMessage(err).toLowerCase();
  return (
    msg.includes('networkerror') ||
    msg.includes('failed to fetch') ||
    msg.includes('network request failed') ||
    msg.includes('fetch') ||
    msg.includes('err_name_not_resolved') ||
    msg.includes('err_connection') ||
    msg.includes('econnrefused') ||
    msg.includes('timeout') ||
    msg.includes('load failed') ||
    msg.includes('aborted')
  );
}

export function isCloudFallbackError(err: unknown): boolean {
  if (isNetworkError(err)) return true;
  const msg = extractRawErrorMessage(err).toLowerCase();
  return (
    msg.includes('permission denied') ||
    msg.includes('row-level security') ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('pgrst205') ||
    msg.includes('42501') ||
    msg.includes('42p01')
  );
}

export function translatePosError(err: unknown): string {
  if (!err) return 'حدث خطأ غير متوقع، يرجى المحاولة مرة أخرى.';
  const msg = extractRawErrorMessage(err);
  const lower = msg.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  }
  if (lower.includes('email not confirmed')) {
    return 'يرجى تأكيد البريد الإلكتروني أولاً قبل تسجيل الدخول.';
  }
  if (lower.includes('insufficient') || lower.includes('stock') || lower.includes('المخزون')) {
    return 'الكمية المطلوبة غير متوفرة في المخزون لأحد الأصناف.';
  }
  if (lower.includes('shift') && (lower.includes('open') || lower.includes('not found') || lower.includes('closed'))) {
    return 'لا توجد وردية مفتوحة صالحة لإتمام العملية. افتح وردية أولاً.';
  }
  if (lower.includes('idempotency') || lower.includes('duplicate')) {
    return 'تم تسجيل هذه الفاتورة مسبقاً (منع التكرار).';
  }
  if (lower.includes('permission denied') || lower.includes('row-level security') || lower.includes('rls')) {
    return 'ليس لديك صلاحية تنفيذ هذا الإجراء وفق سياسات الأمان.';
  }
  if (lower.includes('jwt') || lower.includes('token') || lower.includes('unauthorized')) {
    return 'انتهت جلسة الدخول، يرجى تسجيل الدخول مجدداً.';
  }
  return msg;
}
