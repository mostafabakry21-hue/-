import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  Clock,
  Cloud,
  CloudOff,
  FileText,
  LayoutDashboard,
  Lock,
  LogOut,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Store,
  Users,
} from 'lucide-react';
import { DashboardScreen } from './components/DashboardScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InventoryScreen } from './components/InventoryScreen';
import { InvoicesAndAuditScreen } from './components/InvoicesAndAuditScreen';
import { LoginScreen, MissingProfileScreen } from './components/LoginScreen';
import { PosScreen } from './components/PosScreen';
import { ReceiptModal } from './components/ReceiptModal';
import { ShiftsScreen } from './components/ShiftsScreen';
import { SupabaseSettingsModal } from './components/SupabaseSettingsModal';
import { UsersScreen } from './components/UsersScreen';
import {
  cacheCloudSnapshotToLocal,
  flushOfflineSyncQueue,
  getSavedOfflineSession,
  loadOfflineWorkspace,
  recordLocalAuditEvent,
  resolveOfflineLoginProfile,
  saveOfflineSession,
} from './lib/offlineDb';
import {
  loadLocalProductImageMap,
  sanitizeImageUrlInput,
} from './lib/productThumbnails';
import {
  readSafeStorageJSON,
  safeLocalStorageRemove,
  safeLocalStorageSet,
  sanitizeText,
  toSafeNonNegativeMoney,
  toSafePositiveInt,
} from './lib/security';
import {
  fetchStoreSettingsFromSupabase,
  type ResolvedStoreSettings,
} from './lib/storeSettings';
import { getStoredConfig, getSupabaseClient } from './lib/supabase';
import { pingSupabaseCloud } from './lib/supabaseClient';
import {
  extractRawErrorMessage,
  formatDateTime,
  formatMoney,
  isNetworkError,
  ROLE_LABELS,
  type AppTab,
  type CartItem,
  type CompletedReceipt,
  type ConnectionMode,
  type PosCategory,
  type PosInvoice,
  type PosInvoiceItem,
  type PosProduct,
  type PosProfile,
  type PosRole,
  type PosShift,
} from './types/pos';

interface NavTabConfig {
  id: AppTab;
  label: string;
  icon: typeof ShoppingCart;
  roles: PosRole[];
}

const ALL_TABS: NavTabConfig[] = [
  { id: 'dashboard', label: 'الرئيسية', icon: LayoutDashboard, roles: ['admin'] },
  { id: 'pos', label: 'الكاشير', icon: ShoppingCart, roles: ['admin', 'cashier'] },
  { id: 'shifts', label: 'الورديات', icon: Clock, roles: ['admin', 'cashier'] },
  { id: 'inventory', label: 'المخزون', icon: Boxes, roles: ['admin', 'inventory'] },
  { id: 'invoices', label: 'الفواتير', icon: FileText, roles: ['admin', 'cashier'] },
  { id: 'users', label: 'المستخدمون', icon: Users, roles: ['admin'] },
];

function getDefaultTabForRole(role: PosRole): AppTab {
  if (role === 'admin') return 'dashboard';
  if (role === 'inventory') return 'inventory';
  return 'pos';
}

const CART_STORAGE_KEY = 'kashi_pos_cart_v1';

function readSavedCart(): CartItem[] {
  return readSafeStorageJSON<CartItem[]>(
    CART_STORAGE_KEY,
    [],
    (parsed) => {
      if (!Array.isArray(parsed)) return [];
      const repaired: CartItem[] = [];
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const item = entry as Partial<CartItem>;
        const prod = item.product as Partial<PosProduct> | undefined;
        if (!prod || typeof prod !== 'object' || typeof prod.id !== 'string' || !prod.id) continue;
        const maxStock = Math.max(1, Math.floor(Number(prod.stock_quantity) || 0));
        repaired.push({
          product: {
            id: String(prod.id),
            barcode: typeof prod.barcode === 'string' ? prod.barcode : null,
            name: typeof prod.name === 'string' && prod.name.trim() ? prod.name : 'صنف',
            cost_price: toSafeNonNegativeMoney(prod.cost_price ?? 0),
            sale_price: toSafeNonNegativeMoney(prod.sale_price ?? 0),
            stock_quantity: maxStock,
            min_stock_alert: Math.max(0, Math.floor(Number(prod.min_stock_alert) || 0)),
          category_id: typeof prod.category_id === 'string' ? prod.category_id : null,
          image_url: sanitizeImageUrlInput(prod.image_url),
          is_active: prod.is_active !== false,
        },
        quantity: toSafePositiveInt(item.quantity ?? 1, 1, maxStock),
      });
    }
    return repaired;
  },
  true
  );
}

export default function App() {
  const [configVersion, setConfigVersion] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Enforce Light Mode Only and clean up any legacy dark-mode flags
  useEffect(() => {
    document.documentElement.classList.remove('dark');
    safeLocalStorageRemove('kashi_theme_mode');
    safeLocalStorageRemove('kashi_login_theme');
  }, []);

  const appConfig = useMemo(() => getStoredConfig(), [configVersion]);
  const supabase = useMemo(() => getSupabaseClient(), [configVersion]);

  const [storeSettings, setStoreSettings] = useState<ResolvedStoreSettings>(() => ({
    storeName: sanitizeText(appConfig.storeName, 80) || 'كاشي KASHI POS',
    currency: sanitizeText(appConfig.currency, 16) || 'ر.س',
    taxEnabled: appConfig.taxEnabled,
    taxRate: appConfig.taxRate,
    taxInclusive: appConfig.taxInclusive,
    receiptFooter:
      sanitizeText(appConfig.receiptFooter, 160) || 'شكراً لتسوقكم معنا — نتطلع لخدمتكم مجدداً',
    maxCashierDiscountPercent: appConfig.maxCashierDiscountPercent,
    maxCashOutAmount: appConfig.maxCashOutAmount,
    source: 'local',
  }));

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<PosProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [connectionMode, setConnectionMode] = useState<ConnectionMode>(
    () => getSavedOfflineSession()?.mode || 'cloud'
  );
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    const saved = getSavedOfflineSession();
    return saved?.profile ? getDefaultTabForRole(saved.profile.role) : 'pos';
  });

  // Shared operational state
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [categories, setCategories] = useState<PosCategory[]>([]);
  const [activeShift, setActiveShift] = useState<PosShift | null>(null);
  const [invoices, setInvoices] = useState<PosInvoice[]>([]);
  const [invoiceItems, setInvoiceItems] = useState<PosInvoiceItem[]>([]);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Persistent cart across tab switches and crash recoveries
  const [cart, setCart] = useState<CartItem[]>(() => readSavedCart());
  const [completedReceipt, setCompletedReceipt] = useState<CompletedReceipt | null>(null);
  const [pendingExitAction, setPendingExitAction] = useState<'switch' | 'logout' | null>(null);

  const isExplicitSignOutRef = useRef(false);
  const authInitializedRef = useRef(false);
  const hasInitializedLandingTabRef = useRef(Boolean(getSavedOfflineSession()));
  const profileRef = useRef<PosProfile | null>(null);
  const connectionModeRef = useRef<ConnectionMode>(connectionMode);
  const supabaseRef = useRef(supabase);
  const workspaceFetchInFlightRef = useRef(false);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    connectionModeRef.current = connectionMode;
  }, [connectionMode]);

  useEffect(() => {
    supabaseRef.current = supabase;
  }, [supabase]);

  useEffect(() => {
    try {
      safeLocalStorageSet(CART_STORAGE_KEY, JSON.stringify(cart ?? []));
    } catch {
      // ignore serialization failure
    }
  }, [cart]);

  const initializeLandingTabOnce = useCallback((prof: PosProfile, forceLanding = false) => {
    if (forceLanding || !hasInitializedLandingTabRef.current) {
      hasInitializedLandingTabRef.current = true;
      setActiveTab(getDefaultTabForRole(prof.role));
    }
  }, []);

  const handleCloudPosUserSuccess = useCallback(
    (verifiedProfile: PosProfile) => {
      isExplicitSignOutRef.current = false;
      saveOfflineSession({
        mode: 'cloud',
        profile: verifiedProfile,
        email: verifiedProfile.email || `${verifiedProfile.role}@kashi.local`,
        activatedAt: new Date().toISOString(),
      });
      setConnectionMode('cloud');
      connectionModeRef.current = 'cloud';
      setOfflineBanner(null);
      setProfileError(null);
      setProfile(verifiedProfile);
      profileRef.current = verifiedProfile;
      setAuthReady(true);
      initializeLandingTabOnce(verifiedProfile, true);
      recordLocalAuditEvent(verifiedProfile.id, verifiedProfile.full_name, 'login_cloud_pos_user', {
        role: verifiedProfile.role,
        username: verifiedProfile.username || null,
      }).catch(() => undefined);
    },
    [initializeLandingTabOnce]
  );

  const handleOfflinePasswordSuccess = useCallback(
    (verifiedProfile: PosProfile, reason?: string) => {
      isExplicitSignOutRef.current = false;
      const offlineReason =
        reason || 'وضع محلي / بانتظار المزامنة — تم التحقق من السجل المحلي بنجاح.';
      saveOfflineSession({
        mode: 'offline',
        profile: verifiedProfile,
        email: verifiedProfile.email || `${verifiedProfile.role}@kashi.local`,
        activatedAt: new Date().toISOString(),
        reason: offlineReason,
      });
      setConnectionMode('offline');
      connectionModeRef.current = 'offline';
      setOfflineBanner(offlineReason);
      setProfileError(null);
      setProfile(verifiedProfile);
      profileRef.current = verifiedProfile;
      setAuthReady(true);
      initializeLandingTabOnce(verifiedProfile, true);
    },
    [initializeLandingTabOnce]
  );

  const handleEnterOfflineMode = useCallback(
    async (preferredRole: PosRole | 'email_match', emailInput?: string, reason?: string) => {
      const localProf = await resolveOfflineLoginProfile(preferredRole, emailInput);
      const offlineReason =
        reason || 'وضع محلي / بانتظار المزامنة — تم التبديل للوضع المحلي تلقائياً.';
      saveOfflineSession({
        mode: 'offline',
        profile: localProf,
        email: emailInput || localProf.email || `${localProf.role}@kashi.local`,
        activatedAt: new Date().toISOString(),
        reason: offlineReason,
      });
      setConnectionMode('offline');
      connectionModeRef.current = 'offline';
      setOfflineBanner(offlineReason);
      setProfileError(null);
      setProfile(localProf);
      profileRef.current = localProf;
      setAuthReady(true);
      initializeLandingTabOnce(localProf, false);
    },
    [initializeLandingTabOnce]
  );

  const handleAutoSwitchOffline = useCallback((reason: string) => {
    if (connectionModeRef.current === 'offline') return;
    connectionModeRef.current = 'offline';
    setConnectionMode('offline');
    setOfflineBanner(reason || 'وضع محلي / بانتظار المزامنة');
  }, []);

  const loadUserProfile = useCallback(
    async (currentUser: User, isExplicitLogin = false) => {
      setProfileLoading(true);
      setProfileError(null);
      try {
        const { data, error } = await supabase
          .from('pos_profiles')
          .select('*')
          .eq('id', currentUser.id)
          .maybeSingle();

        if (error) throw error;
        const rawProf = (data as PosProfile | null) || null;
        const prof: PosProfile | null = rawProf
          ? {
              id: rawProf.id,
              full_name: sanitizeText(rawProf.full_name, 100) || 'مستخدم',
              email: rawProf.email,
              role: String(rawProf.role || '').trim().toLowerCase() as PosRole,
              is_active: Boolean(rawProf.is_active),
            }
          : null;
        setProfile(prof);
        profileRef.current = prof;

        if (prof && prof.is_active) {
          saveOfflineSession(null);
          setConnectionMode('cloud');
          connectionModeRef.current = 'cloud';
          setOfflineBanner(null);
          initializeLandingTabOnce(prof, isExplicitLogin);
          recordLocalAuditEvent(prof.id, prof.full_name, 'login_cloud_success', {
            role: prof.role,
          }).catch(() => undefined);
        }
      } catch (err) {
        if (isNetworkError(err)) {
          await handleEnterOfflineMode(
            'email_match',
            currentUser.email || undefined,
            `وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`
          );
          return;
        }
        setProfileError(extractRawErrorMessage(err));
        setProfile(null);
        profileRef.current = null;
      } finally {
        setProfileLoading(false);
      }
    },
    [supabase, initializeLandingTabOnce, handleEnterOfflineMode]
  );

  // Auth listener (supports seamless pos_users Cloud/Offline sessions + Supabase Auth without infinite loops)
  useEffect(() => {
    let mounted = true;
    const savedSession = getSavedOfflineSession();

    if (savedSession) {
      setConnectionMode(savedSession.mode);
      connectionModeRef.current = savedSession.mode;
      setProfile(savedSession.profile);
      profileRef.current = savedSession.profile;
      setOfflineBanner(
        savedSession.mode === 'offline'
          ? savedSession.reason || 'وضع محلي / بانتظار المزامنة'
          : null
      );
      initializeLandingTabOnce(savedSession.profile, false);
      authInitializedRef.current = true;
      setAuthReady(true);
    } else if (!authInitializedRef.current) {
      setAuthReady(false);
    }

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        const sessionUser = data.session?.user ?? null;
        setUser(sessionUser);
        authInitializedRef.current = true;
        if (sessionUser && !getSavedOfflineSession()) {
          setAuthReady(true);
          void loadUserProfile(sessionUser, false);
        } else {
          setAuthReady(true);
        }
      })
      .catch(() => {
        if (!mounted) return;
        authInitializedRef.current = true;
        setAuthReady(true);
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      const nextUser = session?.user ?? null;
      setUser(nextUser);

      // Never overwrite an active pos_users (cloud or offline) session on background auth ticks
      if (getSavedOfflineSession()) {
        return;
      }

      if (nextUser) {
        isExplicitSignOutRef.current = false;
        if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
          void loadUserProfile(nextUser, false);
        }
      } else if (isExplicitSignOutRef.current) {
        isExplicitSignOutRef.current = false;
        setProfile(null);
        profileRef.current = null;
        setCart([]);
        setActiveShift(null);
      } else if (
        event === 'SIGNED_OUT' &&
        profileRef.current &&
        profileRef.current.is_active
      ) {
        void handleEnterOfflineMode(
          'email_match',
          profileRef.current.email,
          'وضع محلي / بانتظار المزامنة — تم الحفاظ على جلستك وسلة المبيعات تلقائياً.'
        );
      }
    });

    return () => {
      mounted = false;
      subscription.subscription.unsubscribe();
    };
  }, [supabase, loadUserProfile, initializeLandingTabOnce, handleEnterOfflineMode]);

  const hydrateFromOfflineWorkspace = useCallback(async (currentProfile: PosProfile) => {
    const ws = await loadOfflineWorkspace();
    setCategories(ws.categories);
    setProducts(ws.products);
    setInvoices(ws.invoices);
    setInvoiceItems(ws.invoiceItems);
    setPendingSyncCount(ws.syncQueue.length);

    const openShift =
      ws.shifts.find(
        (s) => String(s.cashier_id) === String(currentProfile.id) && s.status === 'open'
      ) ||
      (currentProfile.username === 'mostafa123'
        ? ws.shifts.find((s) => s.cashier_id === 'local-cashier-001' && s.status === 'open') || null
        : null) ||
      (currentProfile.role === 'admin' ? ws.shifts.find((s) => s.status === 'open') || null : null);
    setActiveShift((prev) => {
      if (
        prev &&
        openShift &&
        prev.id === openShift.id &&
        prev.status === openShift.status &&
        prev.opening_balance === openShift.opening_balance &&
        prev.closing_balance === openShift.closing_balance
      ) {
        return prev;
      }
      if (!prev && !openShift) return prev;
      return openShift;
    });
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    const currentProfile = profileRef.current;
    const currentMode = connectionModeRef.current;
    const client = supabaseRef.current;
    if (!currentProfile || !currentProfile.is_active || workspaceFetchInFlightRef.current) return;

    workspaceFetchInFlightRef.current = true;
    setLoadingWorkspace(true);
    setWorkspaceError(null);
    try {
      if (currentMode === 'offline') {
        await hydrateFromOfflineWorkspace(currentProfile);
        return;
      }

      const [
        { data: catData, error: catErr },
        { data: prodData, error: prodErr },
        { data: shiftData, error: shiftErr },
        { data: invData, error: invErr },
        itemsRes,
        resolvedStore,
      ] = await Promise.all([
        client.from('pos_categories').select('*').order('name', { ascending: true }),
        client.from('pos_products').select('*').order('name', { ascending: true }),
        client
          .from('pos_shifts')
          .select('*')
          .eq('cashier_id', currentProfile.id)
          .eq('status', 'open')
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        client
          .from('pos_invoices')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100),
        client.from('pos_invoice_items').select('*').limit(300),
        fetchStoreSettingsFromSupabase(client).catch(() => null),
      ]);

      if (catErr) throw catErr;
      if (prodErr) throw prodErr;
      if (shiftErr) throw shiftErr;
      if (invErr) throw invErr;

      const wsLocal = await loadOfflineWorkspace();
      const localImgMap = loadLocalProductImageMap();
      const cats = ((catData || []) as PosCategory[]).length > 0
        ? (catData as PosCategory[])
        : wsLocal.categories;
      const cloudProds = (prodData || []) as PosProduct[];
      const prods =
        cloudProds.length > 0
          ? cloudProds.map((p) => ({
              ...p,
              image_url: sanitizeImageUrlInput(p.image_url) || localImgMap[p.id] || null,
            }))
          : wsLocal.products;
      const shift = (shiftData as PosShift | null) || null;
      const invs = (invData || []) as PosInvoice[];
      const items = !itemsRes.error ? ((itemsRes.data || []) as PosInvoiceItem[]) : [];

      setCategories(cats);
      setProducts(prods);
      setActiveShift((prev) => {
        if (
          prev &&
          shift &&
          prev.id === shift.id &&
          prev.status === shift.status &&
          prev.opening_balance === shift.opening_balance &&
          prev.closing_balance === shift.closing_balance
        ) {
          return prev;
        }
        if (!prev && !shift) return prev;
        return shift;
      });
      setInvoices(invs);
      if (items.length > 0) setInvoiceItems(items);

      if (resolvedStore) {
        setStoreSettings({
          ...resolvedStore,
          storeName: sanitizeText(resolvedStore.storeName, 80) || 'كاشي KASHI POS',
          currency: sanitizeText(resolvedStore.currency, 16) || 'ر.س',
          receiptFooter:
            sanitizeText(resolvedStore.receiptFooter, 160) ||
            'شكراً لتسوقكم معنا — نتطلع لخدمتكم مجدداً',
        });
      }

      await cacheCloudSnapshotToLocal({
        categories: cats,
        products: prods,
        shifts: shift ? [shift] : undefined,
        invoices: invs,
        invoiceItems: items.length > 0 ? items : undefined,
      });

      const wsAfter = await loadOfflineWorkspace();
      setPendingSyncCount(wsAfter.syncQueue.length);
    } catch (err) {
      const rawMsg = extractRawErrorMessage(err).toLowerCase();
      const isRlsOrMissingTable =
        rawMsg.includes('permission denied') ||
        rawMsg.includes('row-level security') ||
        rawMsg.includes('does not exist') ||
        rawMsg.includes('pgrst205') ||
        rawMsg.includes('42501') ||
        rawMsg.includes('42p01');

      if (isNetworkError(err) || isRlsOrMissingTable) {
        handleAutoSwitchOffline(
          isNetworkError(err)
            ? `وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`
            : 'وضع محلي / بانتظار المزامنة — تم تحميل البيانات من السجل المحلي السريع.'
        );
        await hydrateFromOfflineWorkspace(currentProfile);
      } else {
        setWorkspaceError(extractRawErrorMessage(err));
      }
    } finally {
      workspaceFetchInFlightRef.current = false;
      setLoadingWorkspace(false);
    }
  }, [hydrateFromOfflineWorkspace, handleAutoSwitchOffline]);

  const activeProfileId = profile?.id ?? null;
  const activeProfileIsActive = Boolean(profile?.is_active);
  useEffect(() => {
    if (activeProfileId && activeProfileIsActive) {
      void loadWorkspaceData();
    }
  }, [activeProfileId, activeProfileIsActive, connectionMode, configVersion, loadWorkspaceData]);

  const handleSyncNow = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const cfg = getStoredConfig();
      const ping = await pingSupabaseCloud(cfg.url, cfg.key, 3500);
      if (!ping.reachable) {
        setConnectionMode('offline');
        setSyncMessage('السحابة غير متاحة حالياً — بياناتك محفوظة بأمان محلياً.');
        return;
      }

      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        setSyncMessage('الاتصال متاح! لتنفيذ المزامنة السحابية الآمنة، سجّل الدخول بحسابك السحابي.');
        return;
      }

      const res = await flushOfflineSyncQueue(supabase);
      setPendingSyncCount(res.remainingCount);
      setConnectionMode('cloud');
      setOfflineBanner(null);
      saveOfflineSession(null);

      if (res.syncedCount > 0) {
        setSyncMessage(`تمت مزامنة ${res.syncedCount} عملية مع السحابة بنجاح.`);
      } else if (res.remainingCount > 0 && res.lastError) {
        setSyncMessage(`تعذر مزامنة بعض العمليات: ${res.lastError}`);
      } else {
        setSyncMessage('تم الاتصال بقاعدة البيانات السحابية والبيانات محدثة.');
      }

      await loadWorkspaceData();
    } catch (err) {
      setSyncMessage(extractRawErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  }, [syncing, supabase, loadWorkspaceData]);

  const handleSyncNowRef = useRef(handleSyncNow);
  const pendingSyncCountRef = useRef(pendingSyncCount);
  const userRef = useRef(user);

  useEffect(() => {
    handleSyncNowRef.current = handleSyncNow;
  }, [handleSyncNow]);

  useEffect(() => {
    pendingSyncCountRef.current = pendingSyncCount;
  }, [pendingSyncCount]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Auto-sync queued items when internet connection comes back and user has a cloud session
  useEffect(() => {
    const onOnline = () => {
      if (pendingSyncCountRef.current > 0 && userRef.current) {
        void handleSyncNowRef.current();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  // Keep cart products synced with latest stock/price ONLY when item properties actually change
  useEffect(() => {
    const safeProducts = products ?? [];
    if (safeProducts.length === 0) return;
    const prodMap = new Map(safeProducts.map((p) => [p.id, p]));
    setCart((prev) => {
      if (!prev || prev.length === 0) return prev;
      let changed = false;
      const next: CartItem[] = [];
      for (const item of prev) {
        const prodId = item?.product?.id;
        if (!prodId) {
          changed = true;
          continue;
        }
        const latest = prodMap.get(prodId);
        if (!latest || !latest.is_active || (latest.stock_quantity ?? 0) <= 0) {
          changed = true;
          continue;
        }
        const nextQty = Math.min(Math.max(1, item.quantity || 1), latest.stock_quantity);
        if (
          nextQty !== item.quantity ||
          latest.sale_price !== item.product.sale_price ||
          latest.stock_quantity !== item.product.stock_quantity ||
          latest.name !== item.product.name
        ) {
          changed = true;
          next.push({ product: latest, quantity: nextQty });
        } else {
          next.push(item);
        }
      }
      return changed ? next : prev;
    });
  }, [products]);

  const handleAddToCart = useCallback((product: PosProduct) => {
    if (!product.is_active || product.stock_quantity <= 0) return;
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === product.id);
      if (idx === -1) {
        return [...prev, { product, quantity: 1 }];
      }
      const existing = prev[idx];
      if (existing.quantity >= product.stock_quantity) return prev;
      const next = [...prev];
      next[idx] = { ...existing, product, quantity: existing.quantity + 1 };
      return next;
    });
  }, []);

  const handleUpdateCartQty = useCallback((productId: string, nextQty: number) => {
    setCart((prev) => {
      if (nextQty <= 0) {
        return prev.filter((i) => i.product.id !== productId);
      }
      return prev.map((i) => {
        if (i.product.id !== productId) return i;
        const clamped = Math.min(nextQty, i.product.stock_quantity);
        return { ...i, quantity: clamped };
      });
    });
  }, []);

  const handleRemoveFromCart = useCallback((productId: string) => {
    setCart((prev) => prev.filter((i) => i.product.id !== productId));
  }, []);

  const handleClearCart = useCallback(() => {
    setCart([]);
  }, []);

  const performSignOut = async (actionType: 'switch' | 'logout', withOpenShift: boolean) => {
    if (profile) {
      recordLocalAuditEvent(
        profile.id,
        profile.full_name,
        actionType === 'switch' ? 'switch_user' : 'sign_out',
        {
          role: profile.role,
          open_shift_warning_acknowledged: withOpenShift,
          shift_id: activeShift?.id || null,
        }
      ).catch(() => undefined);
    }

    isExplicitSignOutRef.current = true;
    hasInitializedLandingTabRef.current = false;
    setPendingExitAction(null);
    saveOfflineSession(null);
    safeLocalStorageRemove(CART_STORAGE_KEY);
    setConnectionMode('cloud');
    connectionModeRef.current = 'cloud';
    setOfflineBanner(null);
    setProfile(null);
    profileRef.current = null;
    setUser(null);
    setCart([]);
    setActiveShift(null);
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore offline signOut errors
    }
  };

  const requestSessionExit = (actionType: 'switch' | 'logout') => {
    if (activeShift && activeShift.status === 'open') {
      setPendingExitAction(actionType);
      return;
    }
    void performSignOut(actionType, false);
  };

  const handleSignOut = () => requestSessionExit('logout');
  const handleSwitchUser = () => requestSessionExit('switch');

  const handleConfigSaved = (nextStoreSettings?: ResolvedStoreSettings) => {
    const refreshed = getStoredConfig();
    const nextSig = `${refreshed.url}::${refreshed.key}`;
    const currentSig = `${appConfig.url}::${appConfig.key}`;
    if (nextSig !== currentSig) {
      setConfigVersion((v) => v + 1);
    }

    if (nextStoreSettings) {
      setStoreSettings(nextStoreSettings);
    } else {
      setStoreSettings({
        storeName: refreshed.storeName,
        currency: refreshed.currency,
        taxEnabled: refreshed.taxEnabled,
        taxRate: refreshed.taxRate,
        taxInclusive: refreshed.taxInclusive,
        receiptFooter: refreshed.receiptFooter,
        maxCashierDiscountPercent: refreshed.maxCashierDiscountPercent,
        maxCashOutAmount: refreshed.maxCashOutAmount,
        source: 'local',
      });
    }
  };

  const handleSaleCompleted = (receipt: CompletedReceipt) => {
    setCompletedReceipt(receipt);
    loadWorkspaceData();
  };

  const allowedTabs = useMemo(() => {
    if (!profile || !profile.is_active) return [];
    return ALL_TABS.filter((t) => t.roles.includes(profile.role));
  }, [profile]);

  // 1. Auth initializing
  if (!authReady || (user && profileLoading && !profile)) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="text-sm font-semibold text-slate-600">
          جاري تهيئة نظام كاشي KASHI POS...
        </div>
      </div>
    );
  }

  // 2. Not logged in (neither Cloud nor Offline Session)
  if (!user && !profile) {
    return (
      <ErrorBoundary scope="page" sectionName="تسجيل الدخول">
        <LoginScreen
          supabase={supabase}
          storeNameOverride={storeSettings.storeName}
          onCloudPosUserSuccess={handleCloudPosUserSuccess}
          onOfflinePasswordSuccess={handleOfflinePasswordSuccess}
          onLoginSuccess={(signedInUser) => {
            isExplicitSignOutRef.current = false;
            saveOfflineSession(null);
            setConnectionMode('cloud');
            connectionModeRef.current = 'cloud';
            setOfflineBanner(null);
            if (signedInUser) {
              setUser(signedInUser);
              void loadUserProfile(signedInUser, true);
              return;
            }
            supabase.auth.getUser().then(({ data }) => {
              if (data.user) {
                setUser(data.user);
                void loadUserProfile(data.user, true);
              }
            });
          }}
        />
      </ErrorBoundary>
    );
  }

  // 3. Logged in via Cloud, but missing or deactivated pos_profiles row
  if (!profile || !profile.is_active) {
    return (
      <ErrorBoundary scope="page" sectionName="حالة الحساب">
        {user && (
          <MissingProfileScreen
            user={user}
            profile={profile}
            profileError={profileError}
            onRetry={() => loadUserProfile(user)}
            onSignOut={handleSignOut}
          />
        )}
      </ErrorBoundary>
    );
  }

  const isAdminUser = profile.role === 'admin' && profile.is_active;
  const activeTabConfig = ALL_TABS.find((t) => t.id === activeTab);
  const isAuthorizedForActiveTab = Boolean(
    activeTabConfig && activeTabConfig.roles.includes(profile.role)
  );
  const fallbackHomeTab = getDefaultTabForRole(profile.role);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
      {/* Desktop Deep Emerald Sidebar (#064E3B -> #0F766E) */}
      <aside className="no-print hidden md:flex md:w-64 lg:w-[272px] shrink-0 sticky top-0 h-screen flex-col justify-between relative overflow-hidden bg-gradient-to-b from-[#064E3B] via-[#065F46] to-[#0F766E] text-white border-l border-emerald-950/20">
        {/* Subtle Geometric Lattice Pattern matching Login */}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 w-full h-full opacity-[0.06]"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern id="kashi-sidebar-grid" width="56" height="56" patternUnits="userSpaceOnUse">
              <path d="M28 0L56 28L28 56L0 28Z" fill="none" stroke="currentColor" strokeWidth="1" />
              <circle cx="28" cy="28" r="4" fill="none" stroke="currentColor" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#kashi-sidebar-grid)" />
        </svg>

        <div className="relative z-10 flex flex-col gap-6 p-4 lg:p-5 overflow-y-auto">
          {/* Sidebar Brand Identity */}
          <div className="flex items-center gap-3 px-1">
            <div className="w-10 h-10 rounded-xl bg-white/15 backdrop-blur-md border border-white/20 flex items-center justify-center shrink-0">
              <Store className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="text-base font-extrabold tracking-tight text-white truncate">
                كاشي KASHI POS
              </div>
              <div className="text-xs text-emerald-100/85 font-medium truncate">
                {storeSettings.storeName}
              </div>
            </div>
          </div>

          {/* Vertical Navigation */}
          <nav className="space-y-1.5" aria-label="القائمة الرئيسية">
            {allowedTabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full min-h-[46px] px-3.5 rounded-xl text-sm font-semibold flex items-center gap-3 transition-colors touch-press whitespace-nowrap ${
                    active
                      ? 'bg-white/18 text-white border border-white/25 shadow-xs'
                      : 'text-emerald-100/85 hover:bg-white/10 hover:text-white border border-transparent'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Bottom User & Session Card */}
        <div className="relative z-10 p-4 lg:p-5 space-y-2.5">
          <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl p-3.5 space-y-2.5">
            <div className="min-w-0">
              <div className="text-sm font-bold text-white truncate">{profile.full_name}</div>
              <div className="text-[11px] text-emerald-100/85 mt-0.5 flex items-center gap-1.5">
                <span>{ROLE_LABELS[profile.role]}</span>
                <span aria-hidden="true">·</span>
                <span>{activeShift ? 'وردية مفتوحة' : 'بدون وردية مفتوحة'}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                onClick={handleSwitchUser}
                className="min-h-[36px] px-2.5 rounded-xl bg-white/12 hover:bg-white/20 border border-white/15 text-white text-xs font-semibold flex items-center justify-center gap-1.5 touch-press whitespace-nowrap"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span>تبديل</span>
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="min-h-[36px] px-2.5 rounded-xl bg-white/12 hover:bg-red-500/30 border border-white/15 text-white text-xs font-semibold flex items-center justify-center gap-1.5 touch-press whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>خروج</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Wrapper */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Sticky Top Header */}
        <header className="no-print sticky top-0 z-30 h-14 bg-white border-b border-[#E2E8F0] px-3 sm:px-6 flex items-center justify-between gap-3">
          {/* Brand on Mobile / Section Title on Desktop */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#064E3B] to-[#0F766E] text-white flex items-center justify-center shrink-0 md:hidden">
              <Store className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                <span className="md:hidden">{storeSettings.storeName}</span>
                <span className="hidden md:inline">{activeTabConfig?.label || storeSettings.storeName}</span>
              </div>
            </div>
          </div>

          {/* Header Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSyncNow}
              disabled={syncing}
              title="حالة الاتصال ومزامنة البيانات"
              className={`min-h-[38px] px-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 touch-press ${
                connectionMode === 'cloud'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {syncing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : connectionMode === 'cloud' ? (
                <Cloud className="w-3.5 h-3.5" />
              ) : (
                <CloudOff className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">
                {connectionMode === 'cloud' ? 'متصل سحابياً' : 'وضع محلي / بانتظار المزامنة'}
              </span>
              {pendingSyncCount > 0 && (
                <span className="font-mono-num text-[11px]">({pendingSyncCount})</span>
              )}
            </button>

            {isAdminUser && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="إعدادات المتجر والربط"
                title="إعدادات المتجر والربط"
                className="min-h-[38px] min-w-[38px] px-2.5 rounded-xl border border-[#E2E8F0] bg-white text-slate-700 hover:bg-slate-100 flex items-center justify-center gap-1.5 text-xs font-semibold touch-press"
              >
                <Settings className="w-4 h-4" />
                <span className="hidden xl:inline">الإعدادات</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleSwitchUser}
              aria-label="تبديل المستخدم"
              title="تبديل المستخدم"
              className="md:hidden min-h-[38px] px-2.5 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1.5 touch-press whitespace-nowrap shrink-0"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              aria-label="تسجيل الخروج"
              className="md:hidden min-h-[38px] px-2.5 rounded-xl text-slate-600 hover:text-red-700 hover:bg-red-50 text-xs font-semibold flex items-center gap-1.5 touch-press whitespace-nowrap shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Main Content Container */}
        <main className="no-print flex-1 w-full max-w-7xl mx-auto px-3 sm:px-6 pt-5 pb-24 md:pb-8">
          {syncMessage && (
            <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs sm:text-sm flex items-center justify-between gap-3">
              <span>{syncMessage}</span>
              <button
                type="button"
                onClick={() => setSyncMessage(null)}
                className="text-xs font-semibold underline shrink-0"
              >
                إخفاء
              </button>
            </div>
          )}

          {offlineBanner && connectionMode === 'offline' && (
            <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CloudOff className="w-4 h-4 text-amber-700 shrink-0" />
                <span className="truncate sm:whitespace-normal">{offlineBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setOfflineBanner(null)}
                className="text-xs font-semibold underline shrink-0"
              >
                إغلاق
              </button>
            </div>
          )}

          {workspaceError && (
            <div
              role="alert"
              className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm flex items-center justify-between gap-3"
            >
              <span>{workspaceError}</span>
              <button
                type="button"
                onClick={loadWorkspaceData}
                className="px-3 py-1.5 rounded-lg bg-red-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {!isAuthorizedForActiveTab ? (
            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center max-w-md mx-auto my-8 shadow-xs animate-pos-view space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-extrabold text-slate-900">
                  غير مصرح لك بالوصول لهذه الصفحة
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  قسم «{activeTabConfig?.label || 'هذه الصفحة'}» يتطلب صلاحية أعلى غير متوفرة لحسابك الحالي.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab(fallbackHomeTab)}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold touch-press"
              >
                العودة إلى الشاشة الرئيسية
              </button>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && isAdminUser && (
                <ErrorBoundary
                  scope="page"
                  sectionName="لوحة التحكم"
                  resetKey={activeTab}
                  onRecover={loadWorkspaceData}
                >
                  <DashboardScreen
                    profile={profile}
                    products={products ?? []}
                    invoices={invoices ?? []}
                    invoiceItems={invoiceItems ?? []}
                    activeShift={activeShift}
                    currency={storeSettings.currency}
                    connectionMode={connectionMode}
                    pendingSyncCount={pendingSyncCount}
                    syncing={syncing}
                    onSyncNow={handleSyncNow}
                    onNavigate={setActiveTab}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'pos' && (
                <ErrorBoundary
                  scope="page"
                  sectionName="شاشة الكاشير"
                  resetKey={activeTab}
                  onRecover={loadWorkspaceData}
                >
                  <PosScreen
                    supabase={supabase}
                    connectionMode={connectionMode}
                    profile={profile}
                    products={products ?? []}
                    categories={categories ?? []}
                    activeShift={activeShift}
                    loadingData={loadingWorkspace}
                    currency={storeSettings.currency}
                    taxEnabled={storeSettings.taxEnabled}
                    defaultTaxRate={storeSettings.taxRate}
                    taxInclusive={storeSettings.taxInclusive}
                    maxCashierDiscountPercent={storeSettings.maxCashierDiscountPercent}
                    cart={cart ?? []}
                    onAddToCart={handleAddToCart}
                    onUpdateQty={handleUpdateCartQty}
                    onRemoveFromCart={handleRemoveFromCart}
                    onClearCart={handleClearCart}
                    onGoToShifts={() => setActiveTab('shifts')}
                    onSaleCompleted={handleSaleCompleted}
                    onRefreshProducts={loadWorkspaceData}
                    onAutoSwitchOffline={handleAutoSwitchOffline}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'shifts' && (
                <ErrorBoundary
                  scope="page"
                  sectionName="إدارة الورديات"
                  resetKey={activeTab}
                  onRecover={loadWorkspaceData}
                >
                  <ShiftsScreen
                    supabase={supabase}
                    connectionMode={connectionMode}
                    profile={profile}
                    activeShift={activeShift}
                    currency={storeSettings.currency}
                    maxCashOutAmount={storeSettings.maxCashOutAmount}
                    onShiftChanged={loadWorkspaceData}
                    onAutoSwitchOffline={handleAutoSwitchOffline}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'inventory' &&
                (profile.role === 'admin' || profile.role === 'inventory') && (
                  <ErrorBoundary
                    scope="page"
                    sectionName="المخزون والمنتجات"
                    resetKey={activeTab}
                    onRecover={loadWorkspaceData}
                  >
                    <InventoryScreen
                      supabase={supabase}
                      connectionMode={connectionMode}
                      profile={profile}
                      products={products ?? []}
                      categories={categories ?? []}
                      loading={loadingWorkspace}
                      currency={storeSettings.currency}
                      onRefresh={loadWorkspaceData}
                    />
                  </ErrorBoundary>
                )}

              {activeTab === 'invoices' && (
                <ErrorBoundary
                  scope="page"
                  sectionName="الفواتير والتدقيق"
                  resetKey={activeTab}
                  onRecover={loadWorkspaceData}
                >
                  <InvoicesAndAuditScreen
                    supabase={supabase}
                    connectionMode={connectionMode}
                    profile={profile}
                    products={products ?? []}
                    activeShift={activeShift}
                    currency={storeSettings.currency}
                    onInvoicesUpdated={loadWorkspaceData}
                    onReprintReceipt={(receipt) => setCompletedReceipt(receipt)}
                    onAutoSwitchOffline={handleAutoSwitchOffline}
                  />
                </ErrorBoundary>
              )}

              {activeTab === 'users' && isAdminUser && (
                <ErrorBoundary
                  scope="page"
                  sectionName="إدارة المستخدمين"
                  resetKey={activeTab}
                  onRecover={loadWorkspaceData}
                >
                  <UsersScreen
                    supabase={supabase}
                    connectionMode={connectionMode}
                    profile={profile}
                    onAutoSwitchOffline={handleAutoSwitchOffline}
                  />
                </ErrorBoundary>
              )}
            </>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (56px height) */}
      {allowedTabs.length > 1 && (
        <nav
          aria-label="التنقل السفلي"
          className="no-print md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-[#E2E8F0] pb-safe"
        >
          <div
            className="grid h-[56px] items-center"
            style={{ gridTemplateColumns: `repeat(${allowedTabs.length}, minmax(0, 1fr))` }}
          >
            {allowedTabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`h-full flex flex-col items-center justify-center gap-0.5 touch-press transition-colors ${
                    active ? 'text-emerald-800' : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.2 : 1.8} />
                  <span className="text-[10px] font-semibold whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* 80mm Thermal Receipt Modal */}
      {completedReceipt && (
        <ErrorBoundary
          scope="page"
          sectionName="إيصال البيع"
          onRecover={() => setCompletedReceipt(null)}
        >
          <ReceiptModal
            receipt={completedReceipt}
            storeName={storeSettings.storeName}
            currency={storeSettings.currency}
            receiptFooter={storeSettings.receiptFooter}
            onClose={() => setCompletedReceipt(null)}
          />
        </ErrorBoundary>
      )}

      {/* Quick Store & Supabase Settings Modal (Admin Only) */}
      {settingsOpen && isAdminUser && (
        <ErrorBoundary
          scope="page"
          sectionName="الإعدادات"
          onRecover={() => setSettingsOpen(false)}
        >
          <SupabaseSettingsModal
            supabase={supabase}
            connectionMode={connectionMode}
            profile={profile}
            storeSettings={storeSettings}
            onClose={() => setSettingsOpen(false)}
            onSaved={handleConfigSaved}
            onBackupRestored={loadWorkspaceData}
          />
        </ErrorBoundary>
      )}

      {/* Open Shift Warning Modal on Switch User or Sign Out */}
      {pendingExitAction && activeShift && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setPendingExitAction(null)}
        >
          <div
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] p-5 sm:p-6 space-y-4 animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  تنبيه: الوردية الحالية ما زالت مفتوحة
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                  يُنصح بإغلاق وجرد الوردية قبل{' '}
                  {pendingExitAction === 'switch' ? 'تبديل المستخدم' : 'تسجيل الخروج'} لضمان مطابقة الصندوق النقدي.
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-1.5 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>المستخدم الحالي</span>
                <span className="font-semibold text-slate-900">
                  {profile.full_name} ({ROLE_LABELS[profile.role]})
                </span>
              </div>
              <div className="flex justify-between">
                <span>بداية الوردية</span>
                <span className="font-mono-num text-slate-900">
                  {formatDateTime(activeShift.opened_at)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>الرصيد الافتتاحي</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(activeShift.opening_balance, storeSettings.currency)}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  setPendingExitAction(null);
                  setActiveTab('shifts');
                }}
                className="w-full min-h-[46px] px-4 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center gap-2 touch-press"
              >
                <Lock className="w-4 h-4" />
                <span>الانتقال لإغلاق الوردية أولاً (مستحسن)</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => performSignOut(pendingExitAction, true)}
                  className="flex-1 min-h-[44px] px-3 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs sm:text-sm font-semibold"
                >
                  {pendingExitAction === 'switch'
                    ? 'تبديل المستخدم (مع إبقاء الوردية مفتوحة)'
                    : 'خروج مع إبقاء الوردية مفتوحة'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingExitAction(null)}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
