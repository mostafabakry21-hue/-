import type {
  PaymentMethod,
  PosAuditLog,
  PosCashOut,
  PosCategory,
  PosInvoice,
  PosInvoiceItem,
  PosProduct,
  PosProfile,
  PosRole,
  PosShift,
} from '../types/pos';

// Pure-JS SHA-256 fallback for environments where crypto.subtle is unavailable (e.g. non-secure HTTP origins)
function sha256Fallback(message: string): string {
  const utf8 = new TextEncoder().encode(message);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(utf8);
  padded[utf8.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const data = new TextEncoder().encode(input);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      return sha256Fallback(input);
    }
  }
  return sha256Fallback(input);
}

const PASSWORD_HASH_PREFIX = 'sha256:';

export function safeRandomUUID(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // fallback below
  }
  const rnd = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  return `${rnd()}-${rnd().slice(0, 4)}-4${rnd().slice(0, 3)}-a${rnd().slice(0, 3)}-${rnd()}${rnd().slice(0, 4)}`;
}

export function safeLocalStorageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeLocalStorageSet(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // ignore quota / storage access restrictions
  }
}

export function safeLocalStorageRemove(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage access restrictions
  }
}

/**
 * Safely parses any raw JSON string with automatic structural repair / fallback.
 * Never throws on corrupt, legacy, or malformed localStorage data.
 */
export function safeJSONParse<T>(
  raw: string | null | undefined,
  fallback: T,
  repair?: (parsed: unknown) => T | null
): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return fallback;
    if (repair) {
      const repaired = repair(parsed);
      return repaired === null ? fallback : repaired;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function readSafeStorageJSON<T>(
  key: string,
  fallback: T,
  repair?: (parsed: unknown) => T | null,
  autoRepairStorage = true
): T {
  const raw = safeLocalStorageGet(key);
  if (raw === null || raw === '') return fallback;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || parsed === undefined) {
      if (autoRepairStorage) safeLocalStorageRemove(key);
      return fallback;
    }
    if (repair) {
      const repaired = repair(parsed);
      if (repaired === null) {
        if (autoRepairStorage) safeLocalStorageRemove(key);
        return fallback;
      }
      return repaired;
    }
    return parsed as T;
  } catch {
    if (autoRepairStorage) {
      safeLocalStorageRemove(key);
    }
    return fallback;
  }
}

export async function hashPasswordSha256(password: string, salt?: string): Promise<string> {
  const actualSalt = salt || safeRandomUUID().replace(/-/g, '').slice(0, 16);
  const digest = await sha256Hex(`kashi_pos_v1:${actualSalt}:${password}`);
  return `${PASSWORD_HASH_PREFIX}${actualSalt}$${digest}`;
}

export async function verifyPasswordSha256(password: string, storedHash: string | undefined | null): Promise<boolean> {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const trimmedHash = storedHash.trim();

  let actualDigest: string;
  let expectedDigest: string;

  if (trimmedHash.startsWith(PASSWORD_HASH_PREFIX)) {
    const body = trimmedHash.slice(PASSWORD_HASH_PREFIX.length);
    const sep = body.indexOf('$');
    if (sep <= 0) return false;
    const salt = body.slice(0, sep);
    expectedDigest = body.slice(sep + 1).toLowerCase();
    actualDigest = await sha256Hex(`kashi_pos_v1:${salt}:${password}`);
  } else if (/^[a-f0-9]{64}$/i.test(trimmedHash)) {
    expectedDigest = trimmedHash.toLowerCase();
    actualDigest = await sha256Hex(password);
  } else {
    return false;
  }

  // Constant-time string comparison
  if (actualDigest.length !== expectedDigest.length) return false;
  let diff = 0;
  for (let i = 0; i < actualDigest.length; i++) {
    diff |= actualDigest.charCodeAt(i) ^ expectedDigest.charCodeAt(i);
  }
  return diff === 0;
}

export const DEFAULT_ADMIN_SEED_HASH =
  'sha256:kashi_adm_01$b3beeabd4d9989aab71ff5b598276797a995831193fcdaaee79ee7c653c76169';
export const DEFAULT_CASHIER_SEED_HASH =
  'sha256:kashi_csh_01$e4dbb3d6f0a76294262433786b56362dcc811c539455202fd07a9ab1ea05f4d0';

/**
 * Verifies user password against stored SHA-256 digest.
 * For unmodified default seed accounts only, also tolerates mobile keyboard auto-capitalization
 * (e.g. "Mostafa123") or omitted internal space on the default admin credential ("mostafa1234").
 * Custom or updated passwords always require exact case-sensitive matching.
 */
export async function verifyPosAccountPassword(
  passwordInput: string,
  storedHash: string | undefined | null
): Promise<boolean> {
  if (await verifyPasswordSha256(passwordInput, storedHash)) {
    return true;
  }

  const trimmedHash = typeof storedHash === 'string' ? storedHash.trim() : '';
  const isDefaultCashierHash = trimmedHash === DEFAULT_CASHIER_SEED_HASH;
  const isDefaultAdminHash = trimmedHash === DEFAULT_ADMIN_SEED_HASH;
  if (!isDefaultCashierHash && !isDefaultAdminHash) {
    return false;
  }

  const lowered = passwordInput.trim().toLowerCase();
  if (lowered !== passwordInput && (await verifyPasswordSha256(lowered, trimmedHash))) {
    return true;
  }

  if (isDefaultAdminHash) {
    const compact = lowered.replace(/\s+/g, '');
    if (compact === 'mostafa1234' && (await verifyPasswordSha256('mostafa 1234', trimmedHash))) {
      return true;
    }
  }

  return false;
}

/**
 * Strips HTML tags, script payloads, dangerous URI schemes, and control characters
 * to prevent XSS or injected control payloads across forms and storage.
 */
export function sanitizeText(raw: unknown, maxLength = 160): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  // Remove zero-width & ASCII control characters (except space/newline if allowed)
  text = text.replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, ' ');
  // Strip HTML tags completely
  text = text.replace(/<[^>]*>?/g, '');
  // Strip dangerous inline event/script expressions
  text = text.replace(/javascript\s*:/gi, '');
  text = text.replace(/vbscript\s*:/gi, '');
  text = text.replace(/data\s*:\s*text\/html/gi, '');
  text = text.replace(/on[a-z]+\s*=/gi, '');
  // Normalize spaces
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLength) {
    text = text.slice(0, maxLength).trim();
  }
  return text;
}

export function sanitizeSearchQuery(raw: unknown, maxLength = 100): string {
  return sanitizeText(raw, maxLength).replace(/[<>"'`;]/g, '');
}

export function sanitizeBarcode(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .replace(/[^a-zA-Z0-9\-_.]/g, '')
    .slice(0, 64);
}

export function sanitizeEmail(raw: unknown): string {
  return sanitizeText(raw, 160).toLowerCase().replace(/\s+/g, '');
}

export function sanitizeUsername(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._ -]/g, '')
    .slice(0, 64);
}

export function toSafeNonNegativeMoney(raw: unknown, max = 1_000_000): number {
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '0'));
  if (!Number.isFinite(num) || num < 0) return 0;
  return Number(Math.min(max, num).toFixed(2));
}

export function toSafePositiveInt(raw: unknown, min = 1, max = 100_000): number {
  const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '0'), 10);
  if (!Number.isFinite(num) || Number.isNaN(num)) return min;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

export interface KashiBackupData {
  categories: PosCategory[];
  products: PosProduct[];
  profiles: PosProfile[];
  shifts: PosShift[];
  invoices: PosInvoice[];
  invoiceItems: PosInvoiceItem[];
  cashOuts?: PosCashOut[];
  auditLogs: PosAuditLog[];
}

export interface KashiBackupEnvelope {
  app: 'KASHI_POS';
  version: 1;
  exportedAt: string;
  exportedBy: string;
  checksum: string;
  data: KashiBackupData;
}

export async function createSignedBackupEnvelope(
  data: KashiBackupData,
  exportedBy: string
): Promise<KashiBackupEnvelope> {
  const cleanData: KashiBackupData = {
    categories: data.categories.map((c) => ({
      id: sanitizeText(c.id, 80),
      name: sanitizeText(c.name, 80) || 'تصنيف',
      color_code: c.color_code && /^#[0-9a-fA-F]{6}$/.test(c.color_code) ? c.color_code : '#047857',
    })),
    products: data.products.map((p) => ({
      id: sanitizeText(p.id, 80),
      barcode: p.barcode ? sanitizeBarcode(p.barcode) || null : null,
      name: sanitizeText(p.name, 120) || 'صنف',
      cost_price: toSafeNonNegativeMoney(p.cost_price),
      sale_price: toSafeNonNegativeMoney(p.sale_price),
      stock_quantity: Math.max(0, Math.floor(Number(p.stock_quantity) || 0)),
      min_stock_alert: Math.max(0, Math.floor(Number(p.min_stock_alert) || 0)),
      category_id: p.category_id ? sanitizeText(p.category_id, 80) : null,
      image_url:
        typeof p.image_url === 'string' &&
        (p.image_url.startsWith('https://') ||
          p.image_url.startsWith('http://') ||
          p.image_url.startsWith('data:image/')) &&
        p.image_url.length <= 250_000
          ? p.image_url
          : null,
      is_active: Boolean(p.is_active),
    })),
    profiles: data.profiles.map((prof) => ({
      id: sanitizeText(prof.id, 80),
      full_name: sanitizeText(prof.full_name, 100) || 'مستخدم',
      username: prof.username ? sanitizeUsername(prof.username) || undefined : undefined,
      email: prof.email ? sanitizeEmail(prof.email) : undefined,
      role: prof.role === 'admin' ? 'admin' : prof.role === 'inventory' ? 'inventory' : 'cashier',
      is_active: Boolean(prof.is_active),
      password_hash: prof.password_hash,
    })),
    shifts: data.shifts,
    invoices: data.invoices,
    invoiceItems: data.invoiceItems,
    cashOuts: data.cashOuts || [],
    auditLogs: data.auditLogs,
  };

  const checksum = await sha256Hex(JSON.stringify(cleanData));
  return {
    app: 'KASHI_POS',
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: sanitizeText(exportedBy, 100),
    checksum,
    data: cleanData,
  };
}

export async function validateAndSanitizeBackupEnvelope(
  rawJson: string
): Promise<{ valid: true; data: KashiBackupData; exportedAt: string } | { valid: false; error: string }> {
  if (rawJson.length > 10 * 1024 * 1024) {
    return { valid: false, error: 'حجم ملف النسخة الاحتياطية يتجاوز الحد الأقصى المسموح (10 ميجابايت).' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { valid: false, error: 'الملف المحدد ليس بصيغة JSON صالحة.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, error: 'بنية ملف النسخة الاحتياطية غير صالحة.' };
  }

  const env = parsed as Partial<KashiBackupEnvelope>;
  if (env.app !== 'KASHI_POS' || env.version !== 1 || !env.data || typeof env.data !== 'object') {
    return { valid: false, error: 'ملف النسخة الاحتياطية لا يطابق صيغة كاشي KASHI POS المعتمدة.' };
  }

  const d = env.data as Partial<KashiBackupData>;
  if (
    !Array.isArray(d.categories) ||
    !Array.isArray(d.products) ||
    !Array.isArray(d.profiles) ||
    !Array.isArray(d.shifts) ||
    !Array.isArray(d.invoices) ||
    !Array.isArray(d.invoiceItems)
  ) {
    return { valid: false, error: 'الملف يفتقر إلى الجداول الأساسية المطلوبة للاستعادة.' };
  }

  // Verify SHA-256 integrity checksum
  if (typeof env.checksum === 'string' && env.checksum.length === 64) {
    const computed = await sha256Hex(JSON.stringify(d));
    if (computed !== env.checksum) {
      return {
        valid: false,
        error: 'فشل التحقق من سلامة الملف (Checksum mismatch) — الملف تالف أو تم تعديله يدوياً.',
      };
    }
  } else {
    return { valid: false, error: 'ملف النسخة الاحتياطية يفتقر إلى بصمة التحقق الرقمية (SHA-256).' };
  }

  const allowedRoles: PosRole[] = ['admin', 'cashier', 'inventory'];
  const allowedMethods: PaymentMethod[] = ['cash', 'card', 'bank_transfer'];

  const sanitized: KashiBackupData = {
    categories: d.categories
      .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
      .map((c) => ({
        id: sanitizeText(c.id, 80),
        name: sanitizeText(c.name, 80) || 'تصنيف',
        color_code: c.color_code && /^#[0-9a-fA-F]{6}$/.test(c.color_code) ? c.color_code : '#047857',
      })),
    products: d.products
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({
        id: sanitizeText(p.id, 80),
        barcode: p.barcode ? sanitizeBarcode(p.barcode) || null : null,
        name: sanitizeText(p.name, 120) || 'صنف',
        cost_price: toSafeNonNegativeMoney(p.cost_price),
        sale_price: toSafeNonNegativeMoney(p.sale_price),
        stock_quantity: Math.max(0, Math.floor(Number(p.stock_quantity) || 0)),
        min_stock_alert: Math.max(0, Math.floor(Number(p.min_stock_alert) || 0)),
        category_id: p.category_id ? sanitizeText(p.category_id, 80) : null,
        image_url:
          typeof p.image_url === 'string' &&
          (p.image_url.startsWith('https://') ||
            p.image_url.startsWith('http://') ||
            p.image_url.startsWith('data:image/')) &&
          p.image_url.length <= 250_000
            ? p.image_url
            : null,
        is_active: Boolean(p.is_active),
      })),
    profiles: d.profiles
      .filter((p) => p && typeof p.id === 'string' && typeof p.full_name === 'string')
      .map((p) => ({
        id: sanitizeText(p.id, 80),
        full_name: sanitizeText(p.full_name, 100) || 'مستخدم',
        username: p.username ? sanitizeUsername(p.username) || undefined : undefined,
        email: p.email ? sanitizeEmail(p.email) : undefined,
        role: allowedRoles.includes(p.role) ? p.role : 'cashier',
        is_active: Boolean(p.is_active),
        password_hash: typeof p.password_hash === 'string' && p.password_hash.startsWith(PASSWORD_HASH_PREFIX)
          ? p.password_hash
          : undefined,
      })),
    shifts: d.shifts
      .filter((s) => s && typeof s.id === 'string' && typeof s.cashier_id === 'string')
      .map((s) => ({
        id: sanitizeText(s.id, 80),
        cashier_id: sanitizeText(s.cashier_id, 80),
        opening_balance: toSafeNonNegativeMoney(s.opening_balance),
        closing_balance: s.closing_balance === null ? null : toSafeNonNegativeMoney(s.closing_balance),
        status: s.status === 'closed' ? 'closed' : 'open',
        opened_at: sanitizeText(s.opened_at, 40) || new Date().toISOString(),
        closed_at: s.closed_at ? sanitizeText(s.closed_at, 40) : null,
      })),
    invoices: d.invoices
      .filter((inv) => inv && typeof inv.id === 'string')
      .map((inv) => ({
        id: sanitizeText(inv.id, 80),
        idempotency_key: sanitizeText(inv.idempotency_key || inv.id, 80),
        shift_id: sanitizeText(inv.shift_id, 80),
        cashier_id: sanitizeText(inv.cashier_id, 80),
        subtotal: toSafeNonNegativeMoney(inv.subtotal),
        discount: toSafeNonNegativeMoney(inv.discount),
        tax_rate: toSafeNonNegativeMoney(inv.tax_rate ?? 0, 100),
        tax_amount: toSafeNonNegativeMoney(inv.tax_amount ?? 0),
        tax_inclusive: Boolean(inv.tax_inclusive),
        total: toSafeNonNegativeMoney(inv.total),
        payment_method: allowedMethods.includes(inv.payment_method) ? inv.payment_method : 'cash',
        status: inv.status === 'voided' ? 'voided' : 'completed',
        customer_name: inv.customer_name ? sanitizeText(inv.customer_name, 100) : null,
        invoice_notes: inv.invoice_notes ? sanitizeText(inv.invoice_notes, 200) : null,
        refund_reason: inv.refund_reason ? sanitizeText(inv.refund_reason, 160) : null,
        refunded_at: inv.refunded_at ? sanitizeText(inv.refunded_at, 40) : null,
        sync_status: inv.sync_status === 'pending' ? 'pending' : 'synced',
        created_at: sanitizeText(inv.created_at, 40) || new Date().toISOString(),
      })),
    invoiceItems: d.invoiceItems
      .filter((it) => it && typeof it.id === 'string' && typeof it.invoice_id === 'string')
      .map((it) => ({
        id: sanitizeText(it.id, 80),
        invoice_id: sanitizeText(it.invoice_id, 80),
        product_id: sanitizeText(it.product_id, 80),
        product_name: it.product_name ? sanitizeText(it.product_name, 120) : undefined,
        quantity: toSafePositiveInt(it.quantity, 1, 100_000),
        unit_price: toSafeNonNegativeMoney(it.unit_price),
        cost_price: toSafeNonNegativeMoney(it.cost_price ?? 0),
        total_price: toSafeNonNegativeMoney(it.total_price),
      })),
    cashOuts: Array.isArray(d.cashOuts)
      ? d.cashOuts
          .filter((c) => c && typeof c.id === 'string' && typeof c.shift_id === 'string')
          .map((c) => ({
            id: sanitizeText(c.id, 80),
            shift_id: sanitizeText(c.shift_id, 80),
            cashier_id: sanitizeText(c.cashier_id, 80),
            cashier_name: sanitizeText(c.cashier_name, 100) || 'كاشير',
            amount: toSafeNonNegativeMoney(c.amount),
            reason: sanitizeText(c.reason, 160) || 'مصروف نثري',
            approved_by: c.approved_by ? sanitizeText(c.approved_by, 100) : null,
            created_at: sanitizeText(c.created_at, 40) || new Date().toISOString(),
          }))
      : [],
    auditLogs: Array.isArray(d.auditLogs)
      ? d.auditLogs
          .filter((l) => l && typeof l.id === 'string' && typeof l.action === 'string')
          .map((l) => ({
            id: sanitizeText(l.id, 80),
            user_id: l.user_id ? sanitizeText(l.user_id, 80) : null,
            action: sanitizeText(l.action, 80),
            details: l.details,
            created_at: sanitizeText(l.created_at, 40) || new Date().toISOString(),
          }))
      : [],
  };

  if (sanitized.profiles.length === 0) {
    return { valid: false, error: 'الملف لا يحتوي على أي حسابات مستخدمين صالحة.' };
  }

  return {
    valid: true,
    data: sanitized,
    exportedAt: sanitizeText(env.exportedAt || new Date().toISOString(), 40),
  };
}
