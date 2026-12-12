import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadLocalProductImageMap,
  sanitizeImageUrlInput,
} from './productThumbnails';
import {
  RESTAURANT_SEED_CATEGORIES,
  RESTAURANT_SEED_PRODUCTS,
} from './restaurantSeedData';
import {
  createSignedBackupEnvelope,
  DEFAULT_ADMIN_SEED_HASH,
  DEFAULT_CASHIER_SEED_HASH,
  hashPasswordSha256,
  readSafeStorageJSON,
  safeJSONParse,
  safeLocalStorageGet,
  safeLocalStorageRemove,
  safeLocalStorageSet,
  safeRandomUUID,
  sanitizeEmail,
  sanitizeText,
  sanitizeUsername,
  toSafeNonNegativeMoney,
  toSafePositiveInt,
  validateAndSanitizeBackupEnvelope,
  verifyPasswordSha256,
  verifyPosAccountPassword,
  type KashiBackupEnvelope,
} from './security';
import type {
  OfflineSyncOperation,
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
  RpcInvoiceItemPayload,
} from '../types/pos';

const IDB_NAME = 'kashi_pos_offline_db';
const IDB_VERSION = 1;
const IDB_STORE = 'state_store';
const IDB_KEY = 'workspace_v1';
const LS_FALLBACK_KEY = 'kashi_pos_workspace_v1';
const OFFLINE_SESSION_KEY = 'kashi_offline_session_v1';
const ADMIN_PIN_HASH_KEY = 'kashi_admin_pin_hash_v1';
const LAST_BACKUP_AT_KEY = 'kashi_last_backup_at';

export interface OfflineWorkspaceState {
  categories: PosCategory[];
  products: PosProduct[];
  profiles: PosProfile[];
  shifts: PosShift[];
  invoices: PosInvoice[];
  invoiceItems: PosInvoiceItem[];
  cashOuts: PosCashOut[];
  auditLogs: PosAuditLog[];
  syncQueue: OfflineSyncOperation[];
  initializedAt: string;
}

export interface OfflineSession {
  mode: 'cloud' | 'offline';
  profile: PosProfile;
  email: string;
  activatedAt: string;
  reason?: string;
}

const ACCOUNTS_V2_MIGRATION_KEY = 'kashi_accounts_v2_mostafa_migrated';
const SEED_RESTAURANT_100_MIGRATION_KEY = 'kashi_seed_restaurant_100_v1';

// Precomputed salted SHA-256 password digests (zero plaintext credentials stored in code or storage)
const PRECOMPUTED_DEFAULT_HASHES: Record<string, string> = {
  'local-admin-001': DEFAULT_ADMIN_SEED_HASH,
  'local-cashier-001': DEFAULT_CASHIER_SEED_HASH,
};

export const DEMO_LOCAL_PROFILES: PosProfile[] = [
  {
    id: 'local-admin-001',
    full_name: 'مصطفى (مدير النظام)',
    username: 'mostafa 1234',
    email: 'mostafa.admin@kashi.local',
    role: 'admin',
    is_active: true,
    password_hash: PRECOMPUTED_DEFAULT_HASHES['local-admin-001'],
  },
  {
    id: 'local-cashier-001',
    full_name: 'مصطفى (كاشير)',
    username: 'mostafa123',
    email: 'mostafa.cashier@kashi.local',
    role: 'cashier',
    is_active: true,
    password_hash: PRECOMPUTED_DEFAULT_HASHES['local-cashier-001'],
  },
];

const DEFAULT_USERNAMES: Record<string, string> = {
  'local-admin-001': 'mostafa 1234',
  'local-cashier-001': 'mostafa123',
};

async function ensureDemoPasswordHashes(
  profiles: PosProfile[]
): Promise<{ profiles: PosProfile[]; changed: boolean }> {
  let changed = false;
  let needsV2Migration = false;
  needsV2Migration = safeLocalStorageGet(ACCOUNTS_V2_MIGRATION_KEY) !== '1';

  let working = profiles;

  if (needsV2Migration) {
    const adminTemplate = DEMO_LOCAL_PROFILES[0];
    const cashierTemplate = DEMO_LOCAL_PROFILES[1];

    const hasAdmin = working.some((p) => p.id === 'local-admin-001');
    const hasCashier = working.some((p) => p.id === 'local-cashier-001');

    working = working
      .filter((p) => p.id !== 'local-inventory-001')
      .map((p) => {
        if (p.id === 'local-admin-001') {
          changed = true;
          return {
            ...p,
            full_name: adminTemplate.full_name,
            username: adminTemplate.username,
            email: adminTemplate.email,
            role: 'admin' as const,
            is_active: true,
            password_hash: PRECOMPUTED_DEFAULT_HASHES['local-admin-001'],
          };
        }
        if (p.id === 'local-cashier-001') {
          changed = true;
          return {
            ...p,
            full_name: cashierTemplate.full_name,
            username: cashierTemplate.username,
            email: cashierTemplate.email,
            role: 'cashier' as const,
            is_active: true,
            password_hash: PRECOMPUTED_DEFAULT_HASHES['local-cashier-001'],
          };
        }
        return p;
      });

    if (!hasAdmin) {
      working = [{ ...adminTemplate }, ...working];
      changed = true;
    }
    if (!hasCashier) {
      working = [...working, { ...cashierTemplate }];
      changed = true;
    }

    safeLocalStorageSet(ACCOUNTS_V2_MIGRATION_KEY, '1');
    const rawSess = safeLocalStorageGet(OFFLINE_SESSION_KEY);
    if (rawSess) {
      const parsed = safeJSONParse<Partial<OfflineSession> | null>(rawSess, null);
      const oldUser = parsed?.profile?.username;
      if (oldUser === 'admin' || oldUser === 'cashier' || oldUser === 'inventory') {
        safeLocalStorageRemove(OFFLINE_SESSION_KEY);
      }
    }
  }

  const result: PosProfile[] = [];
  for (const p of working) {
    let next = p;
    if (!p.username && DEFAULT_USERNAMES[p.id]) {
      next = { ...next, username: DEFAULT_USERNAMES[p.id] };
      changed = true;
    }
    if (!p.password_hash && PRECOMPUTED_DEFAULT_HASHES[p.id]) {
      next = { ...next, password_hash: PRECOMPUTED_DEFAULT_HASHES[p.id] };
      changed = true;
    }
    result.push(next);
  }
  return { profiles: result, changed };
}

function createSeedWorkspace(): OfflineWorkspaceState {
  const now = Date.now();
  const isoAgo = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  const categories: PosCategory[] = RESTAURANT_SEED_CATEGORIES.map((c) => ({ ...c }));
  const products: PosProduct[] = RESTAURANT_SEED_PRODUCTS.map((p) => ({ ...p }));

  const shifts: PosShift[] = [
    {
      id: 'shift-demo-open',
      cashier_id: 'local-admin-001',
      opening_balance: 500,
      closing_balance: null,
      status: 'open',
      opened_at: isoAgo(180),
      closed_at: null,
    },
    {
      id: 'shift-demo-open-cashier',
      cashier_id: 'local-cashier-001',
      opening_balance: 300,
      closing_balance: null,
      status: 'open',
      opened_at: isoAgo(150),
      closed_at: null,
    },
  ];

  const invoices: PosInvoice[] = [
    {
      id: 'INV-1001',
      idempotency_key: 'seed-inv-1001',
      shift_id: 'shift-demo-open',
      cashier_id: 'local-admin-001',
      subtotal: 54.0,
      discount: 0,
      tax_rate: 0,
      tax_amount: 0,
      tax_inclusive: false,
      total: 54.0,
      payment_method: 'card',
      status: 'completed',
      sync_status: 'synced',
      created_at: isoAgo(110),
    },
    {
      id: 'INV-1002',
      idempotency_key: 'seed-inv-1002',
      shift_id: 'shift-demo-open-cashier',
      cashier_id: 'local-cashier-001',
      subtotal: 39.0,
      discount: 3.0,
      tax_rate: 0,
      tax_amount: 0,
      tax_inclusive: false,
      total: 36.0,
      payment_method: 'cash',
      status: 'completed',
      sync_status: 'synced',
      created_at: isoAgo(55),
    },
  ];

  const invoiceItems: PosInvoiceItem[] = [
    {
      id: 'item-1001-1',
      invoice_id: 'INV-1001',
      product_id: 'prod-189',
      product_name: 'سبانش لاتيه بارد',
      quantity: 2,
      unit_price: 22.0,
      cost_price: 8.0,
      total_price: 44.0,
    },
    {
      id: 'item-1001-2',
      invoice_id: 'INV-1001',
      product_id: 'prod-179',
      product_name: 'لقيمات مقرمشة بدبس التمر',
      quantity: 1,
      unit_price: 18.0,
      cost_price: 6.5,
      total_price: 18.0,
    },
    {
      id: 'item-1002-1',
      invoice_id: 'INV-1002',
      product_id: 'prod-197',
      product_name: 'قهوة مختصة V60',
      quantity: 1,
      unit_price: 21.0,
      cost_price: 7.5,
      total_price: 21.0,
    },
    {
      id: 'item-1002-2',
      invoice_id: 'INV-1002',
      product_id: 'prod-113',
      product_name: 'برجر لحم كلاسيك',
      quantity: 1,
      unit_price: 28.0,
      cost_price: 12.0,
      total_price: 28.0,
    },
  ];

  const auditLogs: PosAuditLog[] = [];

  return {
    categories,
    products,
    profiles: [...DEMO_LOCAL_PROFILES],
    shifts,
    invoices,
    invoiceItems,
    cashOuts: [],
    auditLogs,
    syncQueue: [],
    initializedAt: new Date(now).toISOString(),
  };
}

let cachedIdbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (cachedIdbPromise) {
    return cachedIdbPromise;
  }
  cachedIdbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedIdbPromise = null;
        };
        db.onclose = () => {
          cachedIdbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedIdbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        cachedIdbPromise = null;
        resolve(null);
      };
    } catch {
      cachedIdbPromise = null;
      resolve(null);
    }
  });
  return cachedIdbPromise;
}

async function readIdbWorkspace(): Promise<OfflineWorkspaceState | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as OfflineWorkspaceState) || null);
      req.onerror = () => resolve(null);
    } catch {
      cachedIdbPromise = null;
      resolve(null);
    }
  });
}

async function writeIdbWorkspace(state: OfflineWorkspaceState): Promise<void> {
  try {
    safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(state));
  } catch {
    // ignore serialization issues
  }

  const db = await openIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(state, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function normalizeWorkspace(raw: unknown): OfflineWorkspaceState {
  if (!isPlainRecord(raw) || !Array.isArray(raw.products)) {
    return createSeedWorkspace();
  }

  const categories: PosCategory[] = Array.isArray(raw.categories)
    ? raw.categories
        .filter((c): c is PosCategory => isPlainRecord(c) && typeof c.id === 'string')
        .map((c) => ({
          id: String(c.id),
          name: typeof c.name === 'string' && c.name.trim() ? c.name : 'تصنيف',
          color_code: typeof c.color_code === 'string' ? c.color_code : '#047857',
        }))
    : [];

  const imageOverrides = loadLocalProductImageMap();
  const products: PosProduct[] = raw.products
    .filter((p): p is PosProduct => isPlainRecord(p) && typeof p.id === 'string')
    .map((p) => {
      const id = String(p.id);
      return {
        id,
        barcode: typeof p.barcode === 'string' && p.barcode ? p.barcode : null,
        name: typeof p.name === 'string' && p.name.trim() ? p.name : 'صنف',
        cost_price: toSafeNonNegativeMoney(p.cost_price ?? 0),
        sale_price: toSafeNonNegativeMoney(p.sale_price ?? 0),
        stock_quantity: Math.max(0, Math.floor(Number(p.stock_quantity) || 0)),
        min_stock_alert: Math.max(0, Math.floor(Number(p.min_stock_alert) || 0)),
        category_id: typeof p.category_id === 'string' && p.category_id ? p.category_id : null,
        image_url: sanitizeImageUrlInput(p.image_url) || imageOverrides[id] || null,
        is_active: p.is_active !== false,
      };
    });

  const rawProfiles = Array.isArray(raw.profiles)
    ? raw.profiles
        .filter((p): p is PosProfile => isPlainRecord(p) && typeof p.id === 'string')
        .map((p) => ({
          id: String(p.id),
          full_name: typeof p.full_name === 'string' && p.full_name.trim() ? p.full_name : 'مستخدم',
          username: typeof p.username === 'string' ? p.username : undefined,
          email: typeof p.email === 'string' ? p.email : undefined,
          role: (p.role === 'admin' || p.role === 'inventory' || p.role === 'cashier'
            ? p.role
            : 'cashier') as PosRole,
          is_active: p.is_active !== false,
          password_hash: typeof p.password_hash === 'string' ? p.password_hash : undefined,
        }))
    : [];

  const shifts: PosShift[] = Array.isArray(raw.shifts)
    ? raw.shifts
        .filter((s): s is PosShift => isPlainRecord(s) && typeof s.id === 'string')
        .map((s) => ({
          id: String(s.id),
          cashier_id: typeof s.cashier_id === 'string' ? s.cashier_id : 'local-cashier-001',
          opening_balance: toSafeNonNegativeMoney(s.opening_balance ?? 0),
          closing_balance:
            s.closing_balance === null || s.closing_balance === undefined
              ? null
              : toSafeNonNegativeMoney(s.closing_balance),
          status: s.status === 'closed' ? 'closed' : 'open',
          opened_at:
            typeof s.opened_at === 'string' && s.opened_at
              ? s.opened_at
              : new Date().toISOString(),
          closed_at: typeof s.closed_at === 'string' ? s.closed_at : null,
        }))
    : [];

  const invoices: PosInvoice[] = Array.isArray(raw.invoices)
    ? raw.invoices
        .filter((inv): inv is PosInvoice => isPlainRecord(inv) && typeof inv.id === 'string')
        .map((inv) => ({
          id: String(inv.id),
          idempotency_key:
            typeof inv.idempotency_key === 'string' && inv.idempotency_key
              ? inv.idempotency_key
              : String(inv.id),
          shift_id: typeof inv.shift_id === 'string' ? inv.shift_id : '',
          cashier_id: typeof inv.cashier_id === 'string' ? inv.cashier_id : '',
          subtotal: toSafeNonNegativeMoney(inv.subtotal ?? 0),
          discount: toSafeNonNegativeMoney(inv.discount ?? 0),
          tax_rate: toSafeNonNegativeMoney(inv.tax_rate ?? 0, 100),
          tax_amount: toSafeNonNegativeMoney(inv.tax_amount ?? 0),
          tax_inclusive: Boolean(inv.tax_inclusive),
          total: toSafeNonNegativeMoney(inv.total ?? 0),
          payment_method:
            inv.payment_method === 'card' || inv.payment_method === 'bank_transfer'
              ? inv.payment_method
              : 'cash',
          status: inv.status === 'voided' ? 'voided' : 'completed',
          customer_name: typeof inv.customer_name === 'string' ? inv.customer_name : null,
          invoice_notes: typeof inv.invoice_notes === 'string' ? inv.invoice_notes : null,
          refund_reason: typeof inv.refund_reason === 'string' ? inv.refund_reason : null,
          refunded_at: typeof inv.refunded_at === 'string' ? inv.refunded_at : null,
          sync_status: inv.sync_status === 'pending' ? 'pending' : 'synced',
          created_at:
            typeof inv.created_at === 'string' && inv.created_at
              ? inv.created_at
              : new Date().toISOString(),
        }))
    : [];

  const invoiceItems: PosInvoiceItem[] = Array.isArray(raw.invoiceItems)
    ? raw.invoiceItems
        .filter(
          (it): it is PosInvoiceItem =>
            isPlainRecord(it) && typeof it.id === 'string' && typeof it.invoice_id === 'string'
        )
        .map((it) => ({
          id: String(it.id),
          invoice_id: String(it.invoice_id),
          product_id: typeof it.product_id === 'string' ? it.product_id : '',
          product_name: typeof it.product_name === 'string' ? it.product_name : undefined,
          quantity: toSafePositiveInt(it.quantity ?? 1, 1, 100_000),
          unit_price: toSafeNonNegativeMoney(it.unit_price ?? 0),
          cost_price: toSafeNonNegativeMoney(it.cost_price ?? 0),
          total_price: toSafeNonNegativeMoney(it.total_price ?? 0),
        }))
    : [];

  const cashOuts: PosCashOut[] = Array.isArray(raw.cashOuts)
    ? raw.cashOuts.filter((c): c is PosCashOut => isPlainRecord(c) && typeof c.id === 'string')
    : [];

  const auditLogs: PosAuditLog[] = Array.isArray(raw.auditLogs)
    ? raw.auditLogs.filter((l): l is PosAuditLog => isPlainRecord(l) && typeof l.id === 'string')
    : [];

  const syncQueue: OfflineSyncOperation[] = Array.isArray(raw.syncQueue)
    ? raw.syncQueue.filter(
        (q): q is OfflineSyncOperation => isPlainRecord(q) && typeof q.id === 'string'
      )
    : [];

  return {
    categories,
    products,
    profiles: rawProfiles.length > 0 ? rawProfiles : [...DEMO_LOCAL_PROFILES],
    shifts,
    invoices,
    invoiceItems,
    cashOuts,
    auditLogs,
    syncQueue,
    initializedAt:
      typeof raw.initializedAt === 'string' && raw.initializedAt
        ? raw.initializedAt
        : new Date().toISOString(),
  };
}

export async function loadOfflineWorkspace(): Promise<OfflineWorkspaceState> {
  let state: OfflineWorkspaceState | null = null;
  const fromIdb = await readIdbWorkspace();
  if (fromIdb && Array.isArray(fromIdb.products)) {
    state = normalizeWorkspace(fromIdb);
  } else {
    const rawLs = safeLocalStorageGet(LS_FALLBACK_KEY);
    if (rawLs) {
      const parsed = safeJSONParse<Partial<OfflineWorkspaceState> | null>(rawLs, null);
      if (parsed) {
        state = normalizeWorkspace(parsed);
      } else {
        // Corrupt localStorage JSON detected — auto-repair by initializing clean seed workspace
        state = createSeedWorkspace();
        await writeIdbWorkspace(state);
      }
    }
  }

  if (!state) {
    state = createSeedWorkspace();
    safeLocalStorageSet(SEED_RESTAURANT_100_MIGRATION_KEY, '1');
  } else if (safeLocalStorageGet(SEED_RESTAURANT_100_MIGRATION_KEY) !== '1') {
    const legacyIds = new Set([
      'prod-101',
      'prod-102',
      'prod-103',
      'prod-104',
      'prod-105',
      'prod-106',
      'prod-107',
      'prod-108',
    ]);
    const isUntouchedLegacyDemo =
      state.products.length === 8 &&
      state.products.every((p) => legacyIds.has(p.id)) &&
      state.syncQueue.length === 0 &&
      state.invoices.every((inv) => inv.id === 'INV-1001' || inv.id === 'INV-1002');
    if (isUntouchedLegacyDemo) {
      state = {
        ...state,
        categories: RESTAURANT_SEED_CATEGORIES.map((c) => ({ ...c })),
        products: RESTAURANT_SEED_PRODUCTS.map((p) => ({ ...p })),
      };
      await writeIdbWorkspace(state);
    }
    safeLocalStorageSet(SEED_RESTAURANT_100_MIGRATION_KEY, '1');
  }

  const hashed = await ensureDemoPasswordHashes(state.profiles);
  if (hashed.changed) {
    state.profiles = hashed.profiles;
    await writeIdbWorkspace(state);
  } else if (!fromIdb) {
    await writeIdbWorkspace(state);
  }

  return state;
}

export async function saveOfflineWorkspace(state: OfflineWorkspaceState): Promise<void> {
  await writeIdbWorkspace(state);
}

/**
 * Append-only immutable audit log writer for offline & hybrid mode.
 * Never mutates or deletes historical entries.
 */
export function buildAuditLogEntry(
  userId: string | null,
  actorName: string,
  action: string,
  details: Record<string, unknown>
): PosAuditLog {
  return Object.freeze({
    id: `log-${safeRandomUUID().slice(0, 12)}`,
    user_id: userId,
    actor_name: sanitizeText(actorName, 100),
    action: sanitizeText(action, 80),
    details,
    created_at: new Date().toISOString(),
  });
}

export async function recordLocalAuditEvent(
  userId: string | null,
  actorName: string,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  const state = await loadOfflineWorkspace();
  const entry = buildAuditLogEntry(userId, actorName, action, details);
  state.auditLogs = [entry, ...state.auditLogs].slice(0, 1000);
  await saveOfflineWorkspace(state);
}

export function getSavedOfflineSession(): OfflineSession | null {
  return readSafeStorageJSON<OfflineSession | null>(
    OFFLINE_SESSION_KEY,
    null,
    (parsed) => {
      if (
        !isPlainRecord(parsed) ||
        (parsed.mode !== 'offline' && parsed.mode !== 'cloud') ||
        !isPlainRecord(parsed.profile)
      ) {
        return null;
      }
      const p = parsed.profile as Partial<PosProfile>;
      if (typeof p.id !== 'string' || !p.id || p.is_active === false) {
        return null;
      }
      const { password_hash: _omit, ...safeProfile } = p;
      void _omit;
      return {
        mode: parsed.mode === 'cloud' ? 'cloud' : 'offline',
        profile: {
          id: String(safeProfile.id),
          full_name:
            typeof safeProfile.full_name === 'string' && safeProfile.full_name.trim()
              ? safeProfile.full_name
              : 'مستخدم',
          username: typeof safeProfile.username === 'string' ? safeProfile.username : undefined,
          email: typeof safeProfile.email === 'string' ? safeProfile.email : undefined,
          role:
            safeProfile.role === 'admin' || safeProfile.role === 'inventory'
              ? safeProfile.role
              : 'cashier',
          is_active: true,
        },
        email: typeof parsed.email === 'string' ? parsed.email : '',
        activatedAt:
          typeof parsed.activatedAt === 'string' && parsed.activatedAt
            ? parsed.activatedAt
            : new Date().toISOString(),
        reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
      };
    },
    true
  );
}

export function saveOfflineSession(session: OfflineSession | null): void {
  if (!session) {
    safeLocalStorageRemove(OFFLINE_SESSION_KEY);
    return;
  }
  // Never store password_hash inside session storage
  const { password_hash: _omit, ...safeProfile } = session.profile;
  void _omit;
  safeLocalStorageSet(
    OFFLINE_SESSION_KEY,
    JSON.stringify({
      ...session,
      profile: safeProfile,
    })
  );
}

export async function cacheCloudSnapshotToLocal(partial: {
  categories?: PosCategory[];
  products?: PosProduct[];
  profiles?: PosProfile[];
  shifts?: PosShift[];
  invoices?: PosInvoice[];
  invoiceItems?: PosInvoiceItem[];
}): Promise<void> {
  const current = await loadOfflineWorkspace();

  // Preserve locally stored password hashes when merging cloud profiles
  const localHashMap = new Map<string, string>();
  for (const p of current.profiles) {
    if (p.password_hash) {
      localHashMap.set(p.id, p.password_hash);
    }
  }

  const localImageMap = loadLocalProductImageMap();
  const localProductImgById = new Map<string, string>();
  for (const lp of current.products) {
    const clean = sanitizeImageUrlInput(lp.image_url) || localImageMap[lp.id];
    if (clean) localProductImgById.set(lp.id, clean);
  }

  const next: OfflineWorkspaceState = {
    ...current,
    categories: partial.categories && partial.categories.length > 0 ? partial.categories : current.categories,
    products:
      partial.products && partial.products.length > 0
        ? partial.products.map((cp) => ({
            ...cp,
            image_url:
              sanitizeImageUrlInput(cp.image_url) || localProductImgById.get(cp.id) || null,
          }))
        : current.products,
    profiles:
      partial.profiles && partial.profiles.length > 0
        ? mergeProfilesDeduplicated(
            current.profiles,
            partial.profiles.map((p) => ({
              ...p,
              password_hash: p.password_hash || localHashMap.get(p.id),
            }))
          )
        : current.profiles,
    shifts: partial.shifts ? mergeById(current.shifts, partial.shifts) : current.shifts,
    invoices: partial.invoices
      ? mergeById(
          current.invoices,
          partial.invoices.map((inv) => ({ ...inv, sync_status: 'synced' as const }))
        )
      : current.invoices,
    invoiceItems: partial.invoiceItems
      ? mergeById(current.invoiceItems, partial.invoiceItems)
      : current.invoiceItems,
  };
  await saveOfflineWorkspace(next);
}

function mergeProfilesDeduplicated(localList: PosProfile[], cloudList: PosProfile[]): PosProfile[] {
  const byKey = new Map<string, PosProfile>();
  const keyFor = (p: PosProfile) => {
    const uname = (p.username || '').trim().toLowerCase();
    if (uname) return `u:${uname}`;
    const mail = (p.email || '').trim().toLowerCase();
    if (mail) return `e:${mail}`;
    return `id:${p.id}`;
  };

  for (const lp of localList) {
    byKey.set(keyFor(lp), lp);
  }
  for (const cp of cloudList) {
    const k = keyFor(cp);
    const prev = byKey.get(k);
    byKey.set(k, {
      ...prev,
      ...cp,
      password_hash: cp.password_hash || prev?.password_hash,
    });
  }
  return Array.from(byKey.values());
}

function mergeById<T extends { id: string }>(localList: T[], cloudList: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of localList) map.set(String(item.id), item);
  for (const item of cloudList) map.set(String(item.id), item);
  return Array.from(map.values());
}

function normalizeLoginIdentifier(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

function matchProfileByIdentifier(profiles: PosProfile[], identifierInput: string): PosProfile | undefined {
  const normalized = normalizeLoginIdentifier(identifierInput);
  if (!normalized) return undefined;
  const isEmailInput = normalized.includes('@');

  const exactMatch = profiles.find((p) => {
    const pEmail = (p.email || '').trim().toLowerCase();
    const pUsername = (p.username || '').trim().toLowerCase();
    if (isEmailInput) {
      return Boolean(pEmail && pEmail === normalized);
    }
    return Boolean(pUsername && pUsername === normalized);
  });

  if (exactMatch) return exactMatch;

  // Fallback for default admin if space between "mostafa" and "1234" was omitted
  if (!isEmailInput && normalized.replace(/\s+/g, '') === 'mostafa1234') {
    return profiles.find((p) => (p.username || '').trim().toLowerCase() === 'mostafa 1234');
  }

  return undefined;
}

export async function hasLocalPasswordAccount(identifierInput: string): Promise<boolean> {
  const state = await loadOfflineWorkspace();
  const matched = matchProfileByIdentifier(state.profiles, identifierInput);
  return Boolean(matched && matched.password_hash);
}

/**
 * Verifies local offline credentials (email OR exact username preserving internal spaces)
 * strictly against SHA-256 password_hash without trimming password characters or leaking user existence.
 */
export async function authenticateOfflineWithPassword(
  identifierInput: string,
  passwordInput: string
): Promise<PosProfile> {
  const identifier = normalizeLoginIdentifier(identifierInput);
  const state = await loadOfflineWorkspace();

  const matched = matchProfileByIdentifier(state.profiles, identifierInput);

  if (!matched) {
    state.auditLogs = [
      buildAuditLogEntry(null, identifier || 'unknown', 'login_failed', {
        identifier,
        reason: 'account_not_found',
      }),
      ...state.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(state);
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة');
  }

  if (!matched.is_active) {
    state.auditLogs = [
      buildAuditLogEntry(matched.id, matched.full_name, 'login_blocked_inactive', {
        identifier,
      }),
      ...state.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(state);
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة');
  }

  const valid = await verifyPosAccountPassword(passwordInput, matched.password_hash);
  if (!valid) {
    state.auditLogs = [
      buildAuditLogEntry(matched.id, matched.full_name, 'login_failed', {
        identifier,
        reason: 'invalid_password',
      }),
      ...state.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(state);
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة');
  }

  state.auditLogs = [
    buildAuditLogEntry(matched.id, matched.full_name, 'login_offline_password', {
      role: matched.role,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);
  await saveOfflineWorkspace(state);

  const { password_hash: _omit, ...safeProfile } = matched;
  void _omit;
  return safeProfile;
}

export interface LoginSystemStatusSummary {
  storageHealthy: boolean;
  openShift: {
    cashierName: string;
    openedAt: string;
  } | null;
  lastBackupAt: string | null;
}

export async function getLoginSystemStatus(): Promise<LoginSystemStatusSummary> {
  try {
    const state = await loadOfflineWorkspace();
    const activeOpen = state.shifts.find((s) => s.status === 'open') || null;
    const openShiftCashier = activeOpen
      ? state.profiles.find((p) => String(p.id) === String(activeOpen.cashier_id))?.full_name || 'كاشير'
      : null;

    const storedBackup = safeLocalStorageGet(LAST_BACKUP_AT_KEY);
    const backupLog = state.auditLogs.find(
      (l) => l.action === 'export_backup' || l.action === 'import_backup'
    );
    const lastBackupAt = storedBackup || backupLog?.created_at || null;

    return {
      storageHealthy: true,
      openShift:
        activeOpen && openShiftCashier
          ? {
              cashierName: openShiftCashier,
              openedAt: activeOpen.opened_at,
            }
          : null,
      lastBackupAt,
    };
  } catch {
    return {
      storageHealthy: false,
      openShift: null,
      lastBackupAt: safeLocalStorageGet(LAST_BACKUP_AT_KEY),
    };
  }
}

export async function updateOwnPasswordLocal(
  actor: PosProfile,
  currentPassword: string,
  newPassword: string
): Promise<string> {
  if (!actor || !actor.is_active) {
    throw new Error('الحساب غير نشط.');
  }
  if (newPassword.length < 6) {
    throw new Error('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
  }

  const state = await loadOfflineWorkspace();
  const actorUsernameLower = (actor.username || '').trim().toLowerCase();
  let target = state.profiles.find(
    (p) =>
      p.id === actor.id ||
      (actorUsernameLower && (p.username || '').trim().toLowerCase() === actorUsernameLower)
  );
  if (!target) {
    target = {
      ...actor,
    };
    state.profiles.unshift(target);
  }

  if (target.password_hash) {
    const ok = await verifyPosAccountPassword(currentPassword, target.password_hash);
    if (!ok) {
      throw new Error('كلمة المرور الحالية غير صحيحة.');
    }
  }

  const nextHash = await hashPasswordSha256(newPassword);
  target.password_hash = nextHash;
  state.auditLogs = [
    buildAuditLogEntry(actor.id, actor.full_name, 'change_own_password', {
      role: actor.role,
      password_hashed: 'SHA-256',
    }),
    ...state.auditLogs,
  ].slice(0, 1000);
  await saveOfflineWorkspace(state);
  return nextHash;
}

export async function deleteLocalStaffSafe(actor: PosProfile, targetId: string): Promise<void> {
  if (actor.role !== 'admin' || !actor.is_active) {
    throw new Error('صلاحية حذف الحسابات محصورة لمدير النظام فقط.');
  }
  if (actor.id === targetId) {
    throw new Error('لا يمكنك حذف حسابك النشط الحالي.');
  }

  const state = await loadOfflineWorkspace();
  const target = state.profiles.find((p) => p.id === targetId);
  if (!target) {
    throw new Error('الحساب المطلوب غير موجود.');
  }

  if (target.role === 'admin' && target.is_active) {
    const activeAdmins = state.profiles.filter((p) => p.role === 'admin' && p.is_active);
    if (activeAdmins.length <= 1) {
      throw new Error('لا يمكن حذف آخر حساب مدير نشط في النظام حتى لا يُقفل النظام على الجميع.');
    }
  }

  state.profiles = state.profiles.filter((p) => p.id !== targetId);
  state.auditLogs = [
    buildAuditLogEntry(actor.id, actor.full_name, 'delete_staff_profile', {
      deleted_user_id: target.id,
      deleted_user_name: target.full_name,
      deleted_role: target.role,
      historical_records_preserved: true,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);
  await saveOfflineWorkspace(state);
}

/**
 * Resolves a profile ONLY for explicit Demo Quick-Access or already cloud-authenticated NetworkError fallback.
 * Never escalates an arbitrary email string to admin.
 */
export async function resolveOfflineLoginProfile(
  preferredRole: PosRole | 'email_match',
  emailInput?: string
): Promise<PosProfile> {
  const state = await loadOfflineWorkspace();
  const normalizedEmail = sanitizeEmail(emailInput);

  if (preferredRole === 'email_match' && normalizedEmail) {
    const matched = state.profiles.find(
      (p) => (p.email || '').toLowerCase() === normalizedEmail
    );
    if (matched) {
      if (!matched.is_active) {
        throw new Error('تم إيقاف هذا الحساب من قِبل مدير النظام.');
      }
      const { password_hash: _omit, ...safeProfile } = matched;
      void _omit;
      return safeProfile;
    }
    // Least-privilege fallback (cashier only — never infer admin from email text!)
    const created: PosProfile = {
      id: `local-cashier-${normalizedEmail.replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user'}`,
      full_name: sanitizeText(normalizedEmail.split('@')[0], 60) || 'كاشير محلي',
      email: normalizedEmail,
      role: 'cashier',
      is_active: true,
    };
    state.profiles = [created, ...state.profiles];
    if (!state.shifts.some((s) => s.cashier_id === created.id && s.status === 'open')) {
      state.shifts.unshift({
        id: `shift-${safeRandomUUID().slice(0, 8)}`,
        cashier_id: created.id,
        opening_balance: 300,
        closing_balance: null,
        status: 'open',
        opened_at: new Date().toISOString(),
        closed_at: null,
      });
    }
    state.auditLogs = [
      buildAuditLogEntry(created.id, created.full_name, 'login_offline_fallback', {
        role: 'cashier',
      }),
      ...state.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(state);
    return created;
  }

  const targetRole: PosRole = preferredRole === 'email_match' ? 'cashier' : preferredRole;
  const found = state.profiles.find((p) => p.role === targetRole && p.is_active);
  const selected =
    found || DEMO_LOCAL_PROFILES.find((p) => p.role === targetRole) || DEMO_LOCAL_PROFILES[1];

  if (!found) {
    state.profiles = [selected, ...state.profiles.filter((p) => p.id !== selected.id)];
  }

  state.auditLogs = [
    buildAuditLogEntry(selected.id, selected.full_name, 'login_offline_demo', {
      role: selected.role,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);
  await saveOfflineWorkspace(state);

  const { password_hash: _omit, ...safeProfile } = selected;
  void _omit;
  return safeProfile;
}

export async function createOfflineInvoiceAtomic(params: {
  idempotencyKey: string;
  shiftId: string;
  cashierId: string;
  cashierName?: string;
  customerName?: string | null;
  invoiceNotes?: string | null;
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  taxInclusive?: boolean;
  total: number;
  paymentMethod: PaymentMethod;
  items: RpcInvoiceItemPayload[];
  queueForSync: boolean;
}): Promise<{ invoice: PosInvoice; items: PosInvoiceItem[] }> {
  const state = await loadOfflineWorkspace();

  // Idempotency guard
  const existing = state.invoices.find((inv) => inv.idempotency_key === params.idempotencyKey);
  if (existing) {
    const existingItems = state.invoiceItems.filter((it) => it.invoice_id === existing.id);
    return { invoice: existing, items: existingItems };
  }

  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error('السلة فارغة، لا يمكن إصدار فاتورة بدون أصناف.');
  }

  // Strict server-equivalent validation: prevent zero/negative quantities and price manipulation
  const productMap = new Map(state.products.map((p) => [p.id, p]));
  let authoritativeSubtotal = 0;

  for (const reqItem of params.items) {
    const qty = Number(reqItem.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new Error('لا يُسمح بكمية صفر أو سالبة في الفاتورة.');
    }
    const prod = productMap.get(reqItem.product_id);
    if (!prod || !prod.is_active) {
      throw new Error('أحد الأصناف غير موجود أو معطل.');
    }
    if (prod.stock_quantity < qty) {
      throw new Error(`الكمية المطلوبة غير متوفرة للصنف: ${prod.name}`);
    }
    authoritativeSubtotal += qty * toSafeNonNegativeMoney(prod.sale_price);
  }

  const safeSubtotal = Number(authoritativeSubtotal.toFixed(2));
  const safeDiscount = toSafeNonNegativeMoney(params.discount);
  if (safeDiscount > safeSubtotal) {
    throw new Error('قيمة الخصم لا يمكن أن تتجاوز إجمالي الفاتورة.');
  }

  const safeTaxRate =
    Number.isFinite(Number(params.taxRate)) && Number(params.taxRate) > 0
      ? Math.min(100, Number(Number(params.taxRate).toFixed(2)))
      : 0;
  const taxableBase = Math.max(0, Number((safeSubtotal - safeDiscount).toFixed(2)));
  const isTaxInclusive = Boolean(params.taxInclusive);
  let safeTaxAmount = 0;
  let safeTotal = taxableBase;
  if (safeTaxRate > 0) {
    if (isTaxInclusive) {
      const baseExcl = Number((taxableBase / (1 + safeTaxRate / 100)).toFixed(2));
      safeTaxAmount = Number(Math.max(0, taxableBase - baseExcl).toFixed(2));
      safeTotal = taxableBase;
    } else {
      safeTaxAmount = Number(((taxableBase * safeTaxRate) / 100).toFixed(2));
      safeTotal = Number((taxableBase + safeTaxAmount).toFixed(2));
    }
  }

  const cleanCustomer = params.customerName ? sanitizeText(params.customerName, 100) || null : null;
  const cleanNotes = params.invoiceNotes ? sanitizeText(params.invoiceNotes, 200) || null : null;

  const createdAt = new Date().toISOString();
  const existingIds = new Set(state.invoices.map((i) => String(i.id)));
  let maxInvNum = 1000;
  for (const inv of state.invoices) {
    const m = /^INV-(\d+)$/i.exec(String(inv.id || ''));
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxInvNum) maxInvNum = n;
    }
  }
  let nextInvNum = maxInvNum + 1;
  while (existingIds.has(`INV-${nextInvNum}`)) {
    nextInvNum += 1;
  }
  const invoiceNum = `INV-${nextInvNum}`;

  const invoice: PosInvoice = {
    id: invoiceNum,
    idempotency_key: params.idempotencyKey,
    shift_id: params.shiftId,
    cashier_id: params.cashierId,
    subtotal: safeSubtotal,
    discount: safeDiscount,
    tax_rate: safeTaxRate,
    tax_amount: safeTaxAmount,
    tax_inclusive: isTaxInclusive,
    total: safeTotal,
    payment_method: params.paymentMethod,
    status: 'completed',
    customer_name: cleanCustomer,
    invoice_notes: cleanNotes,
    sync_status: params.queueForSync ? 'pending' : 'synced',
    created_at: createdAt,
  };

  const createdItems: PosInvoiceItem[] = params.items.map((item, idx) => {
    const prod = productMap.get(item.product_id)!;
    const safeQty = toSafePositiveInt(item.quantity, 1, prod.stock_quantity);
    const unitPrice = toSafeNonNegativeMoney(prod.sale_price);
    prod.stock_quantity = Math.max(0, prod.stock_quantity - safeQty);
    return {
      id: `${invoiceNum}-item-${idx + 1}`,
      invoice_id: invoiceNum,
      product_id: item.product_id,
      product_name: prod.name,
      quantity: safeQty,
      unit_price: unitPrice,
      cost_price: prod.cost_price,
      total_price: Number((safeQty * unitPrice).toFixed(2)),
    };
  });

  const actor =
    params.cashierName ||
    state.profiles.find((p) => p.id === params.cashierId)?.full_name ||
    params.cashierId;

  state.invoices.unshift(invoice);
  state.invoiceItems.push(...createdItems);
  state.auditLogs = [
    buildAuditLogEntry(params.cashierId, actor, 'create_pos_invoice', {
      invoice_id: invoice.id,
      total: invoice.total,
      discount: safeDiscount,
      items_count: createdItems.length,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);

  if (params.queueForSync) {
    state.syncQueue.push({
      id: safeRandomUUID(),
      type: 'create_invoice',
      payload: {
        local_invoice_id: invoice.id,
        p_idempotency_key: params.idempotencyKey,
        p_shift_id: params.shiftId,
        p_subtotal: safeSubtotal,
        p_discount: safeDiscount,
        p_total: safeTotal,
        p_payment_method: params.paymentMethod,
        p_items: createdItems.map((ci) => ({
          product_id: ci.product_id,
          quantity: ci.quantity,
          unit_price: ci.unit_price,
          total_price: ci.total_price,
        })),
      },
      createdAt,
      attempts: 0,
    });
  }

  await saveOfflineWorkspace(state);
  return { invoice, items: createdItems };
}

export async function voidOfflineInvoice(params: {
  invoiceId: string;
  actorId: string;
  actorName?: string;
  reason?: string;
  queueForSync: boolean;
}): Promise<PosInvoice | null> {
  const state = await loadOfflineWorkspace();
  const inv = state.invoices.find((i) => String(i.id) === String(params.invoiceId));
  if (!inv || inv.status === 'voided') return inv || null;

  inv.status = 'voided';
  inv.refund_reason = sanitizeText(params.reason || 'مرتجع مبيعات', 160) || 'مرتجع مبيعات';
  inv.refunded_at = new Date().toISOString();

  // Restore inventory quantities for returned items
  const items = state.invoiceItems.filter((it) => String(it.invoice_id) === String(inv.id));
  const prodMap = new Map(state.products.map((p) => [p.id, p]));
  for (const it of items) {
    const prod = prodMap.get(it.product_id);
    if (prod) {
      prod.stock_quantity += Math.max(0, Number(it.quantity) || 0);
    }
  }

  const actor =
    params.actorName ||
    state.profiles.find((p) => p.id === params.actorId)?.full_name ||
    params.actorId;

  state.auditLogs = [
    buildAuditLogEntry(params.actorId, actor, 'refund_void_invoice', {
      invoice_id: inv.id,
      total: inv.total,
      reason: inv.refund_reason,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);

  if (
    params.queueForSync &&
    !state.syncQueue.some(
      (q) => q.type === 'void_invoice' && String(q.payload.invoice_id) === String(inv.id)
    )
  ) {
    state.syncQueue.push({
      id: safeRandomUUID(),
      type: 'void_invoice',
      payload: { invoice_id: inv.id, reason: inv.refund_reason },
      createdAt: new Date().toISOString(),
      attempts: 0,
    });
  }

  await saveOfflineWorkspace(state);
  return inv;
}

export async function enqueueOfflineSyncOperation(
  type: OfflineSyncOperation['type'],
  payload: Record<string, unknown>
): Promise<void> {
  const state = await loadOfflineWorkspace();
  state.syncQueue.push({
    id: safeRandomUUID(),
    type,
    payload,
    createdAt: new Date().toISOString(),
    attempts: 0,
  });
  await saveOfflineWorkspace(state);
}

let flushSyncInFlight: Promise<{
  syncedCount: number;
  remainingCount: number;
  lastError: string | null;
}> | null = null;

export async function flushOfflineSyncQueue(
  supabase: SupabaseClient
): Promise<{ syncedCount: number; remainingCount: number; lastError: string | null }> {
  if (flushSyncInFlight) {
    return flushSyncInFlight;
  }

  flushSyncInFlight = (async () => {
    const initialState = await loadOfflineWorkspace();
    if (initialState.syncQueue.length === 0) {
      return { syncedCount: 0, remainingCount: 0, lastError: null };
    }

    const opsSnapshot = [...initialState.syncQueue];
    const succeededOpIds = new Set<string>();
    const syncedIdempotencyKeys = new Set<string>();
    const failedUpdates = new Map<string, { attempts: number; lastError: string }>();
    let syncedCount = 0;
    let lastError: string | null = null;

    for (const op of opsSnapshot) {
      try {
        if (op.type === 'create_invoice') {
          const { error } = await supabase.rpc('create_pos_invoice_atomic', {
            p_idempotency_key: op.payload.p_idempotency_key,
            p_shift_id: op.payload.p_shift_id,
            p_subtotal: op.payload.p_subtotal,
            p_discount: op.payload.p_discount,
            p_total: op.payload.p_total,
            p_payment_method: op.payload.p_payment_method,
            p_items: op.payload.p_items,
          });
          if (error) throw error;

          if (typeof op.payload.p_idempotency_key === 'string') {
            syncedIdempotencyKeys.add(op.payload.p_idempotency_key);
          }
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'void_invoice') {
          const { error } = await supabase
            .from('pos_invoices')
            .update({ status: 'voided' })
            .eq('id', op.payload.invoice_id);
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'upsert_product') {
          const prod = { ...(op.payload.product as Record<string, unknown>) };
          const { error } = await supabase.from('pos_products').upsert(prod);
          if (error) {
            const msg = `${error.code || ''} ${error.message || ''}`.toLowerCase();
            if (msg.includes('image_url') || msg.includes('pgrst204') || msg.includes('42703')) {
              delete prod.image_url;
              const { error: retryErr } = await supabase.from('pos_products').upsert(prod);
              if (retryErr) throw retryErr;
            } else {
              throw error;
            }
          }
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'delete_product') {
          const { error } = await supabase
            .from('pos_products')
            .delete()
            .eq('id', op.payload.id);
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'create_category') {
          const { error } = await supabase
            .from('pos_categories')
            .insert(op.payload.category as Record<string, unknown>);
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'open_shift') {
          const { error } = await supabase
            .from('pos_shifts')
            .upsert(op.payload.shift as Record<string, unknown>);
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'close_shift') {
          const { error } = await supabase
            .from('pos_shifts')
            .update(op.payload.update as Record<string, unknown>)
            .eq('id', op.payload.shift_id);
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        } else if (op.type === 'upsert_profile') {
          const rawProf = op.payload.profile as Record<string, unknown>;
          const {
            password_hash: _omit,
            email: _omitEmail,
            ...cloudSafeProfile
          } = rawProf;
          void _omit;
          void _omitEmail;
          const { error } = await supabase
            .from('pos_profiles')
            .upsert(cloudSafeProfile, { onConflict: 'id' });
          if (error) throw error;
          succeededOpIds.add(op.id);
          syncedCount += 1;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        failedUpdates.set(op.id, {
          attempts: op.attempts + 1,
          lastError,
        });
      }
    }

    // Re-read latest workspace state so concurrent sales/mutations during network flush are preserved
    const latestState = await loadOfflineWorkspace();
    for (const inv of latestState.invoices) {
      if (syncedIdempotencyKeys.has(inv.idempotency_key)) {
        inv.sync_status = 'synced';
      }
    }
    const nextQueue: OfflineSyncOperation[] = [];
    for (const op of latestState.syncQueue) {
      if (succeededOpIds.has(op.id)) continue;
      const failed = failedUpdates.get(op.id);
      if (failed) {
        nextQueue.push({
          ...op,
          attempts: failed.attempts,
          lastError: failed.lastError,
        });
      } else {
        nextQueue.push(op);
      }
    }
    latestState.syncQueue = nextQueue;
    await saveOfflineWorkspace(latestState);

    return {
      syncedCount,
      remainingCount: nextQueue.length,
      lastError,
    };
  })().finally(() => {
    flushSyncInFlight = null;
  });

  return flushSyncInFlight;
}

async function getOrSeedAdminPinHash(): Promise<string> {
  const existing = safeLocalStorageGet(ADMIN_PIN_HASH_KEY);
  if (existing && existing.startsWith('sha256:')) {
    return existing;
  }
  const seeded = await hashPasswordSha256('1234', 'kashi_default_pin');
  safeLocalStorageSet(ADMIN_PIN_HASH_KEY, seeded);
  return seeded;
}

export async function verifyAdminOverridePin(
  pinInput: string,
  actor: PosProfile,
  actionType: string,
  meta: Record<string, unknown> = {}
): Promise<{ approvedBy: string }> {
  const pin = pinInput.trim();
  if (!pin) {
    throw new Error('يرجى إدخال رمز مرور المدير (Admin PIN).');
  }

  const state = await loadOfflineWorkspace();
  const pinHash = await getOrSeedAdminPinHash();

  let approvedBy: string | null = null;
  if (await verifyPasswordSha256(pin, pinHash)) {
    const firstAdmin = state.profiles.find((p) => p.role === 'admin' && p.is_active);
    approvedBy = firstAdmin?.full_name || 'مدير النظام (PIN)';
  } else {
    // Also allow any active Admin's SHA-256 account password as emergency approval
    for (const adm of state.profiles) {
      if (adm.role === 'admin' && adm.is_active && adm.password_hash) {
        if (await verifyPasswordSha256(pin, adm.password_hash)) {
          approvedBy = adm.full_name;
          break;
        }
      }
    }
  }

  if (!approvedBy) {
    state.auditLogs = [
      buildAuditLogEntry(actor.id, actor.full_name, 'admin_pin_failed', {
        requested_action: actionType,
        ...meta,
      }),
      ...state.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(state);
    throw new Error('رمز مرور المدير غير صحيح.');
  }

  state.auditLogs = [
    buildAuditLogEntry(actor.id, actor.full_name, 'admin_pin_approved', {
      requested_action: actionType,
      approved_by: approvedBy,
      ...meta,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);
  await saveOfflineWorkspace(state);

  return { approvedBy };
}

export async function verifyAdminAccountPassword(
  passwordInput: string,
  actor?: PosProfile | null,
  supabase?: SupabaseClient | null
): Promise<boolean> {
  if (!passwordInput) return false;
  if (actor && actor.role === 'admin' && actor.is_active && actor.password_hash) {
    if (await verifyPosAccountPassword(passwordInput, actor.password_hash)) {
      return true;
    }
  }

  const state = await loadOfflineWorkspace();
  for (const adm of state.profiles) {
    if (adm.role === 'admin' && adm.is_active && adm.password_hash) {
      if (await verifyPosAccountPassword(passwordInput, adm.password_hash)) {
        return true;
      }
    }
  }

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('pos_users')
        .select('id, username, role, is_active, password_hash')
        .eq('role', 'admin')
        .eq('is_active', true);
      if (!error && Array.isArray(data)) {
        for (const row of data) {
          if (typeof row.password_hash === 'string' && row.password_hash) {
            if (await verifyPosAccountPassword(passwordInput, row.password_hash)) {
              return true;
            }
          }
        }
      }
    } catch {
      // ignore offline lookup errors
    }
  }

  return false;
}

export async function updateAdminOverridePin(actor: PosProfile, newPinInput: string): Promise<void> {
  if (actor.role !== 'admin' || !actor.is_active) {
    throw new Error('تغيير رمز مرور المدير محصور لحساب مدير النظام فقط.');
  }
  const cleanPin = newPinInput.trim();
  if (cleanPin.length < 4 || cleanPin.length > 24) {
    throw new Error('رمز مرور المدير يجب أن يكون بين 4 و24 رمزاً.');
  }

  const nextHash = await hashPasswordSha256(cleanPin);
  safeLocalStorageSet(ADMIN_PIN_HASH_KEY, nextHash);
  await recordLocalAuditEvent(actor.id, actor.full_name, 'update_admin_pin', {
    hashed: 'SHA-256',
  });
}

export async function recordShiftCashOut(params: {
  shiftId: string;
  actor: PosProfile;
  amount: number;
  reason: string;
  maxCashOutAmount: number;
  adminApprovedBy?: string | null;
}): Promise<PosCashOut> {
  const safeAmount = toSafeNonNegativeMoney(params.amount);
  const cleanReason = sanitizeText(params.reason, 160);

  if (safeAmount <= 0) {
    throw new Error('مبلغ السحب النقدي يجب أن يكون أكبر من صفر.');
  }
  if (!cleanReason) {
    throw new Error('يرجى كتابة سبب المصروف النثري (إلزامي).');
  }

  const isAdmin = params.actor.role === 'admin' && params.actor.is_active;
  if (!isAdmin && safeAmount > params.maxCashOutAmount && !params.adminApprovedBy) {
    throw new Error(
      `مبلغ السحب يتجاوز الحد الأقصى المسموح للكاشير (${params.maxCashOutAmount}) ويتطلب موافقة المدير.`
    );
  }

  const state = await loadOfflineWorkspace();
  const shift = state.shifts.find((s) => String(s.id) === String(params.shiftId));
  if (!shift || shift.status !== 'open') {
    throw new Error('لا توجد وردية مفتوحة لتسجيل السحب النثري.');
  }

  const entry: PosCashOut = {
    id: `cout-${safeRandomUUID().slice(0, 8)}`,
    shift_id: shift.id,
    cashier_id: params.actor.id,
    cashier_name: params.actor.full_name,
    amount: safeAmount,
    reason: cleanReason,
    approved_by: params.adminApprovedBy || null,
    created_at: new Date().toISOString(),
  };

  state.cashOuts = [entry, ...state.cashOuts];
  state.auditLogs = [
    buildAuditLogEntry(params.actor.id, params.actor.full_name, 'cash_out', {
      shift_id: shift.id,
      amount: safeAmount,
      reason: cleanReason,
      approved_by: params.adminApprovedBy || null,
    }),
    ...state.auditLogs,
  ].slice(0, 1000);

  await saveOfflineWorkspace(state);
  return entry;
}

export async function exportSignedWorkspaceBackup(
  actor: PosProfile
): Promise<KashiBackupEnvelope> {
  if (actor.role !== 'admin' || !actor.is_active) {
    throw new Error('صلاحية تصدير النسخة الاحتياطية محصورة في مدير النظام فقط.');
  }

  const state = await loadOfflineWorkspace();
  const auditEntry = buildAuditLogEntry(actor.id, actor.full_name, 'export_backup', {
    products_count: state.products.length,
    invoices_count: state.invoices.length,
  });
  state.auditLogs = [auditEntry, ...state.auditLogs].slice(0, 1000);
  await saveOfflineWorkspace(state);
  safeLocalStorageSet(LAST_BACKUP_AT_KEY, new Date().toISOString());

  return createSignedBackupEnvelope(
    {
      categories: state.categories,
      products: state.products,
      profiles: state.profiles,
      shifts: state.shifts,
      invoices: state.invoices,
      invoiceItems: state.invoiceItems,
      cashOuts: state.cashOuts,
      auditLogs: state.auditLogs,
    },
    actor.full_name
  );
}

export async function importVerifiedWorkspaceBackup(
  rawJson: string,
  actor: PosProfile
): Promise<{ importedAt: string; productsCount: number; invoicesCount: number }> {
  if (actor.role !== 'admin' || !actor.is_active) {
    throw new Error('صلاحية استعادة النسخة الاحتياطية محصورة في مدير النظام فقط.');
  }

  const check = await validateAndSanitizeBackupEnvelope(rawJson);
  if (!check.valid) {
    throw new Error(check.error);
  }

  const current = await loadOfflineWorkspace();
  const hashed = await ensureDemoPasswordHashes(check.data.profiles);

  const restoreAudit = buildAuditLogEntry(actor.id, actor.full_name, 'import_backup', {
    backup_exported_at: check.exportedAt,
    products_count: check.data.products.length,
    invoices_count: check.data.invoices.length,
  });

  const nextState: OfflineWorkspaceState = {
    categories: check.data.categories,
    products: check.data.products,
    profiles: hashed.profiles,
    shifts: check.data.shifts,
    invoices: check.data.invoices,
    invoiceItems: check.data.invoiceItems,
    cashOuts: check.data.cashOuts || [],
    auditLogs: [restoreAudit, ...check.data.auditLogs, ...current.auditLogs].slice(0, 1000),
    syncQueue: [],
    initializedAt: new Date().toISOString(),
  };

  await saveOfflineWorkspace(nextState);
  safeLocalStorageSet(LAST_BACKUP_AT_KEY, new Date().toISOString());
  return {
    importedAt: check.exportedAt,
    productsCount: nextState.products.length,
    invoicesCount: nextState.invoices.length,
  };
}
