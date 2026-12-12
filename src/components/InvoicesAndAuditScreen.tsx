import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Ban,
  CheckCircle2,
  ChevronLeft,
  Download,
  Eye,
  EyeOff,
  FileText,
  History,
  KeyRound,
  Lock,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce';
import { logPosAudit } from '../lib/audit';
import {
  cacheCloudSnapshotToLocal,
  loadOfflineWorkspace,
  recordLocalAuditEvent,
  verifyAdminAccountPassword,
  voidOfflineInvoice,
} from '../lib/offlineDb';
import { sanitizeSearchQuery, sanitizeText } from '../lib/security';
import { AdminPinModal } from './AdminPinModal';
import {
  INVOICE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  extractRawErrorMessage,
  formatDateTime,
  formatMoney,
  isCloudFallbackError,
  shortId,
  translatePosError,
  type CompletedReceipt,
  type ConnectionMode,
  type PosAuditLog,
  type PosInvoice,
  type PosInvoiceItem,
  type PosProduct,
  type PosProfile,
  type PosShift,
} from '../types/pos';

interface InvoicesAndAuditScreenProps {
  supabase: SupabaseClient;
  connectionMode: ConnectionMode;
  profile: PosProfile;
  products: PosProduct[];
  activeShift: PosShift | null;
  currency: string;
  onInvoicesUpdated?: () => Promise<void> | void;
  onReprintReceipt?: (receipt: CompletedReceipt) => void;
  onAutoSwitchOffline: (reason: string) => void;
}

type SubView = 'invoices' | 'audit';
type InvoiceFilter = 'all' | 'today' | 'completed' | 'voided';

export const InvoicesAndAuditScreen: React.FC<InvoicesAndAuditScreenProps> = ({
  supabase,
  connectionMode,
  profile,
  products,
  activeShift,
  currency,
  onInvoicesUpdated,
  onReprintReceipt,
  onAutoSwitchOffline,
}) => {
  const isAdmin = profile.role === 'admin' && profile.is_active;
  const [subView, setSubView] = useState<SubView>('invoices');
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 180);

  const [invoices, setInvoices] = useState<PosInvoice[]>([]);
  const [offlineItemsCache, setOfflineItemsCache] = useState<PosInvoiceItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<PosAuditLog[]>([]);
  const [staffProfiles, setStaffProfiles] = useState<PosProfile[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Security Audit Log requires explicit Admin Password entry to view
  const [auditUnlocked, setAuditUnlocked] = useState(false);
  const [auditPwd, setAuditPwd] = useState('');
  const [showAuditPwd, setShowAuditPwd] = useState(false);
  const [unlockingAudit, setUnlockingAudit] = useState(false);
  const [auditUnlockError, setAuditUnlockError] = useState<string | null>(null);

  // Selected invoice detail modal
  const [selectedInvoice, setSelectedInvoice] = useState<PosInvoice | null>(null);
  const [invoiceItems, setInvoiceItems] = useState<PosInvoiceItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [refundPinModalOpen, setRefundPinModalOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);

  const revokeTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const onAutoSwitchOfflineRef = useRef(onAutoSwitchOffline);
  const supabaseRef = useRef(supabase);
  const loadInFlightRef = useRef(false);

  useEffect(() => {
    onAutoSwitchOfflineRef.current = onAutoSwitchOffline;
  }, [onAutoSwitchOffline]);

  useEffect(() => {
    supabaseRef.current = supabase;
  }, [supabase]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (revokeTimerRef.current) window.clearTimeout(revokeTimerRef.current);
    };
  }, []);

  const safeProducts = products ?? [];

  const productMap = useMemo(() => {
    const map = new Map<string, PosProduct>();
    for (const p of safeProducts) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [safeProducts]);

  const staffMap = useMemo(() => {
    const map = new Map<string, PosProfile>();
    for (const s of staffProfiles ?? []) {
      if (s?.id) map.set(s.id, s);
    }
    return map;
  }, [staffProfiles]);

  const loadFromOffline = useCallback(async () => {
    const ws = await loadOfflineWorkspace();
    if (!mountedRef.current) return;
    const rawInvoices = ws.invoices ?? [];
    const list = isAdmin
      ? rawInvoices
      : rawInvoices.filter((i) => i?.cashier_id === profile.id);
    const sorted = [...list].sort(
      (a, b) => new Date(b?.created_at || 0).getTime() - new Date(a?.created_at || 0).getTime()
    );
    setInvoices(sorted);
    setOfflineItemsCache(ws.invoiceItems ?? []);
    setAuditLogs(isAdmin ? (ws.auditLogs ?? []) : []);
    setStaffProfiles(ws.profiles ?? []);
  }, [isAdmin, profile.id]);

  const loadData = useCallback(async () => {
    if (!mountedRef.current || loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    setLoading(true);
    setErrorMsg(null);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await loadFromOffline();
        return;
      }

      let invQuery = client
        .from('pos_invoices')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (!isAdmin) {
        invQuery = invQuery.eq('cashier_id', profile.id);
      }

      const { data: invData, error: invErr } = await invQuery;
      if (invErr) throw invErr;
      if (!mountedRef.current) return;
      const cloudInvoices = (invData || []) as PosInvoice[];
      setInvoices(cloudInvoices);

      const ws = await loadOfflineWorkspace();
      if (!mountedRef.current) return;
      setOfflineItemsCache(ws.invoiceItems ?? []);
      await cacheCloudSnapshotToLocal({ invoices: cloudInvoices });

      if (isAdmin) {
        const [logsRes, staffRes] = await Promise.allSettled([
          client
            .from('pos_audit_logs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100),
          client.from('pos_profiles').select('*').order('full_name', { ascending: true }),
        ]);
        if (!mountedRef.current) return;

        if (logsRes.status === 'fulfilled' && !logsRes.value.error) {
          const cloudLogs = (logsRes.value.data || []) as PosAuditLog[];
          const mergedLogs = [...cloudLogs, ...(ws.auditLogs ?? [])].sort(
            (a, b) => new Date(b?.created_at || 0).getTime() - new Date(a?.created_at || 0).getTime()
          );
          const seen = new Set<string>();
          setAuditLogs(
            mergedLogs.filter((l) => {
              if (!l?.id || seen.has(l.id)) return false;
              seen.add(l.id);
              return true;
            })
          );
        } else {
          setAuditLogs(ws.auditLogs ?? []);
        }

        if (staffRes.status === 'fulfilled' && !staffRes.value.error) {
          setStaffProfiles((staffRes.value.data || []) as PosProfile[]);
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isCloudFallbackError(err)) {
        onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
        await loadFromOffline();
      } else {
        setErrorMsg(translatePosError(err));
      }
    } finally {
      loadInFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [connectionMode, isAdmin, profile.id, loadFromOffline]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openInvoiceDetail = async (inv: PosInvoice) => {
    setSelectedInvoice(inv);
    setRefundReason('');
    setDrawerError(null);
    setRefundPinModalOpen(false);
    setInvoiceItems([]);
    setItemsError(null);
    setLoadingItems(true);
    try {
      const localMatches = offlineItemsCache.filter(
        (it) => String(it.invoice_id) === String(inv.id)
      );
      if (connectionMode === 'offline' || localMatches.length > 0) {
        setInvoiceItems(localMatches);
        setLoadingItems(false);
        return;
      }

      const { data, error } = await supabaseRef.current
        .from('pos_invoice_items')
        .select('*')
        .eq('invoice_id', inv.id);
      if (error) throw error;
      setInvoiceItems((data || []) as PosInvoiceItem[]);
    } catch (err) {
      if (isCloudFallbackError(err)) {
        const ws = await loadOfflineWorkspace();
        setInvoiceItems(ws.invoiceItems.filter((it) => String(it.invoice_id) === String(inv.id)));
      } else {
        setItemsError(translatePosError(err));
      }
    } finally {
      setLoadingItems(false);
    }
  };

  const executeVoidInvoice = async (
    inv: PosInvoice,
    cleanReason: string,
    approvedByAdmin?: string | null
  ) => {
    if (voiding || inv.status === 'voided') return;
    setVoiding(true);
    setErrorMsg(null);
    setDrawerError(null);

    const reasonWithApproval = approvedByAdmin
      ? sanitizeText(`${cleanReason} (اعتماد: ${approvedByAdmin})`, 160)
      : cleanReason;

    try {
      if (connectionMode === 'offline') {
        await voidOfflineInvoice({
          invoiceId: inv.id,
          actorId: profile.id,
          actorName: profile.full_name,
          reason: reasonWithApproval,
          queueForSync: true,
        });
      } else {
        try {
          const { error } = await supabase
            .from('pos_invoices')
            .update({ status: 'voided' })
            .eq('id', inv.id);
          if (error) throw error;

          await logPosAudit(supabase, profile.id, 'refund_void_invoice', {
            invoice_id: inv.id,
            total: inv.total,
            reason: reasonWithApproval,
            approved_by: approvedByAdmin || null,
          });
          await voidOfflineInvoice({
            invoiceId: inv.id,
            actorId: profile.id,
            actorName: profile.full_name,
            reason: reasonWithApproval,
            queueForSync: false,
          });
        } catch (err) {
          if (isCloudFallbackError(err)) {
            onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
            await voidOfflineInvoice({
              invoiceId: inv.id,
              actorId: profile.id,
              actorName: profile.full_name,
              reason: reasonWithApproval,
              queueForSync: true,
            });
          } else {
            throw err;
          }
        }
      }

      if (approvedByAdmin) {
        recordLocalAuditEvent(profile.id, profile.full_name, 'refund_old_invoice_approved', {
          invoice_id: inv.id,
          approved_by: approvedByAdmin,
          reason: cleanReason,
        }).catch(() => undefined);
      }

      setSelectedInvoice({ ...inv, status: 'voided', refund_reason: reasonWithApproval });
      setSuccessMsg('تم تسجيل مرتجع المبيعات وإرجاع الكميات للمخزون بنجاح.');
      await loadData();
      if (onInvoicesUpdated) await onInvoicesUpdated();
    } catch (err) {
      setDrawerError(translatePosError(err));
    } finally {
      setVoiding(false);
    }
  };

  const handleRequestVoidInvoice = async (inv: PosInvoice) => {
    if (voiding || inv.status === 'voided') return;
    setDrawerError(null);

    const sanitizedReason = sanitizeText(refundReason, 160);
    if (!isAdmin && !sanitizedReason) {
      setDrawerError('يرجى كتابة سبب المرتجع (إلزامي للكاشير).');
      return;
    }

    const finalReason = sanitizedReason || 'مرتجع مبيعات';

    if (isAdmin) {
      await executeVoidInvoice(inv, finalReason);
      return;
    }

    if (inv.cashier_id !== profile.id) {
      setDrawerError('لا يمكنك استرجاع فاتورة صادرة من مستخدم آخر بدون صلاحية المدير.');
      return;
    }

    const isCurrentShiftInvoice = Boolean(
      activeShift &&
        activeShift.status === 'open' &&
        String(inv.shift_id) === String(activeShift.id)
    );

    if (isCurrentShiftInvoice) {
      await executeVoidInvoice(inv, finalReason);
      return;
    }

    setRefundPinModalOpen(true);
  };

  const handleReprint = () => {
    if (!selectedInvoice || !onReprintReceipt) return;
    const cashierName =
      selectedInvoice.cashier_id === profile.id
        ? profile.full_name
        : staffMap.get(selectedInvoice.cashier_id)?.full_name || shortId(selectedInvoice.cashier_id);

    onReprintReceipt({
      invoiceId: selectedInvoice.id,
      idempotencyKey: selectedInvoice.idempotency_key || selectedInvoice.id,
      createdAt: selectedInvoice.created_at,
      cashierName,
      paymentMethod: selectedInvoice.payment_method,
      customerName: selectedInvoice.customer_name,
      invoiceNotes: selectedInvoice.invoice_notes,
      subtotal: Number(selectedInvoice.subtotal) || 0,
      discount: Number(selectedInvoice.discount) || 0,
      taxRate: Number(selectedInvoice.tax_rate) || 0,
      taxAmount: Number(selectedInvoice.tax_amount) || 0,
      taxInclusive: Boolean(selectedInvoice.tax_inclusive),
      total: Number(selectedInvoice.total) || 0,
      paidAmount: Number(selectedInvoice.total) || 0,
      changeAmount: 0,
      offlinePendingSync: selectedInvoice.sync_status === 'pending',
      items: (invoiceItems ?? []).map((it) => ({
        name: it?.product_name || productMap.get(it?.product_id)?.name || shortId(it?.product_id),
        quantity: Number(it?.quantity) || 1,
        unitPrice: Number(it?.unit_price) || 0,
        totalPrice: Number(it?.total_price) || 0,
      })),
    });
  };

  const filteredInvoices = useMemo(() => {
    const toLocalDateKey = (dateVal: Date | string) => {
      const d = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const todayKey = toLocalDateKey(new Date());
    const q = sanitizeSearchQuery(debouncedSearch).toLowerCase();

    return (invoices ?? []).filter((inv) => {
      if (!inv) return false;
      const createdDate = typeof inv.created_at === 'string' ? toLocalDateKey(inv.created_at) : '';
      if (invoiceFilter === 'today' && createdDate !== todayKey) return false;
      if (invoiceFilter === 'completed' && inv.status !== 'completed') return false;
      if (invoiceFilter === 'voided' && inv.status !== 'voided') return false;

      if (!q) return true;
      const cashierName = inv.cashier_id ? staffMap.get(inv.cashier_id)?.full_name || '' : '';
      const methodLabel =
        PAYMENT_METHOD_LABELS[inv.payment_method] || String(inv.payment_method || '');
      return (
        String(inv.id ?? '')
          .toLowerCase()
          .includes(q) ||
        methodLabel.toLowerCase().includes(q) ||
        cashierName.toLowerCase().includes(q) ||
        (inv.customer_name || '').toLowerCase().includes(q)
      );
    });
  }, [invoices, invoiceFilter, debouncedSearch, staffMap]);

  const summaryStats = useMemo(() => {
    let completedTotal = 0;
    let completedCount = 0;
    let voidedCount = 0;
    for (const inv of filteredInvoices) {
      if (inv.status === 'voided') {
        voidedCount += 1;
      } else {
        completedCount += 1;
        completedTotal += Number(inv.total) || 0;
      }
    }
    return { completedTotal, completedCount, voidedCount };
  }, [filteredInvoices]);

  const handleExportCsv = () => {
    if (!isAdmin) return;
    const escapeCell = (val: unknown) => {
      const s = String(val ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const headers = ['رقم الفاتورة', 'التاريخ', 'الكاشير', 'العميل', 'طريقة الدفع', 'المجموع الفرعي', 'الخصم', 'الضريبة', 'الإجمالي', 'الحالة'];
    const rows = filteredInvoices.map((inv) => {
      const cashierName =
        inv.cashier_id === profile.id
          ? profile.full_name
          : staffMap.get(inv.cashier_id)?.full_name || inv.cashier_id;
      return [
        inv.id,
        formatDateTime(inv.created_at),
        cashierName,
        inv.customer_name || '',
        PAYMENT_METHOD_LABELS[inv.payment_method] || inv.payment_method,
        (Number(inv.subtotal) || 0).toFixed(2),
        (Number(inv.discount) || 0).toFixed(2),
        (Number(inv.tax_amount) || 0).toFixed(2),
        (Number(inv.total) || 0).toFixed(2),
        INVOICE_STATUS_LABELS[inv.status] || inv.status,
      ]
        .map(escapeCell)
        .join(',');
    });

    const csv = `\uFEFF${[headers.map(escapeCell).join(','), ...rows].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kashi-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (revokeTimerRef.current) window.clearTimeout(revokeTimerRef.current);
    revokeTimerRef.current = window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSuccessMsg(`تم تصدير ${filteredInvoices.length} فاتورة إلى ملف CSV بنجاح.`);
  };

  const AUDIT_ACTION_LABELS: Record<string, string> = {
    login_cloud_pos_user: 'تسجيل دخول للنظام',
    login_offline_password: 'تسجيل دخول (وضع محلي)',
    sign_out: 'تسجيل خروج',
    switch_user: 'تبديل المستخدم',
    open_shift: 'فتح وردية',
    close_shift: 'إغلاق وجرد وردية',
    cash_in: 'إيداع نقدي بالدرج',
    cash_out: 'مصروف نثري / سحب نقدي',
    create_pos_invoice: 'إصدار فاتورة مبيعات',
    refund_void_invoice: 'مرتجع / إلغاء فاتورة',
    refund_old_invoice_approved: 'اعتماد مرتجع فاتورة سابقة',
    create_product: 'إضافة صنف جديد',
    update_product: 'تحديث بيانات صنف',
    delete_product: 'حذف صنف',
    create_category: 'إضافة تصنيف جديد',
    create_staff_profile: 'إضافة حساب موظف',
    update_staff_profile: 'تحديث صلاحيات أو بيانات موظف',
    delete_staff_profile: 'حذف حساب موظف',
    change_own_password: 'تغيير كلمة مرور الحساب',
    update_admin_pin: 'تحديث رمز موافقة المدير',
    admin_pin_approved: 'اعتماد عملية برمز المدير',
    admin_pin_failed: 'محاولة فاشلة لرمز المدير',
    export_backup: 'تصدير نسخة احتياطية',
    import_backup: 'استعادة نسخة احتياطية',
  };

  const formatAuditDetailsArabic = useCallback(
    (log: PosAuditLog): string => {
      const d =
        log.details && typeof log.details === 'object' && !Array.isArray(log.details)
          ? (log.details as Record<string, unknown>)
          : null;
      if (!d) return '';

      const parts: string[] = [];
      if (typeof d.invoice_id === 'string' && d.invoice_id) {
        parts.push(`رقم الفاتورة: #${shortId(d.invoice_id, 12)}`);
      }
      if (typeof d.name === 'string' && d.name) {
        parts.push(`الصنف: ${d.name}`);
      }
      if (typeof d.target_name === 'string' && d.target_name) {
        parts.push(`الموظف: ${d.target_name}`);
      }
      if (typeof d.total === 'number' && Number.isFinite(d.total)) {
        parts.push(`الإجمالي: ${formatMoney(d.total, currency)}`);
      }
      if (typeof d.amount === 'number' && Number.isFinite(d.amount)) {
        parts.push(`المبلغ: ${formatMoney(d.amount, currency)}`);
      }
      if (typeof d.opening_balance === 'number' && Number.isFinite(d.opening_balance)) {
        parts.push(`الرصيد الافتتاحي: ${formatMoney(d.opening_balance, currency)}`);
      }
      if (typeof d.closing_balance === 'number' && Number.isFinite(d.closing_balance)) {
        parts.push(`رصيد الإغلاق: ${formatMoney(d.closing_balance, currency)}`);
      }
      if (typeof d.expected_cash === 'number' && Number.isFinite(d.expected_cash)) {
        parts.push(`النقد المتوقع: ${formatMoney(d.expected_cash, currency)}`);
      }
      if (typeof d.variance === 'number' && Number.isFinite(d.variance) && d.variance !== 0) {
        parts.push(`الفرق: ${formatMoney(d.variance, currency)}`);
      }
      if (typeof d.new_stock === 'number' && Number.isFinite(d.new_stock)) {
        parts.push(`المخزون: ${d.new_stock}`);
      }
      if (typeof d.reason === 'string' && d.reason) {
        parts.push(`السبب: ${d.reason}`);
      }
      if (typeof d.approved_by === 'string' && d.approved_by) {
        parts.push(`اعتماد: ${d.approved_by}`);
      }
      if (typeof d.role === 'string' && d.role) {
        parts.push(`الصلاحية: ${d.role === 'admin' ? 'مدير النظام' : d.role === 'cashier' ? 'كاشير' : d.role}`);
      }
      return parts.join(' · ');
    },
    [currency]
  );

  const handleUnlockAuditLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || unlockingAudit) return;
    setAuditUnlockError(null);
    if (!auditPwd) {
      setAuditUnlockError('يرجى إدخال كلمة مرور المدير.');
      return;
    }
    setUnlockingAudit(true);
    try {
      const ok = await verifyAdminAccountPassword(auditPwd, profile, supabaseRef.current);
      if (!ok) {
        setAuditUnlockError('كلمة مرور المدير غير صحيحة.');
        return;
      }
      setAuditUnlocked(true);
      setAuditPwd('');
    } catch (err) {
      setAuditUnlockError(extractRawErrorMessage(err));
    } finally {
      setUnlockingAudit(false);
    }
  };

  const visibleAuditLogs = useMemo(
    () => (auditLogs ?? []).filter((l) => l && l.action !== 'init_kashi_offline_store'),
    [auditLogs]
  );

  const filteredLogs = useMemo(() => {
    const q = sanitizeSearchQuery(debouncedSearch).toLowerCase();
    const list = visibleAuditLogs;
    if (!q) return list;
    return list.filter((log) => {
      if (!log) return false;
      const actor =
        log.actor_name || (log.user_id ? staffMap.get(log.user_id)?.full_name || '' : '');
      const actionLabel = AUDIT_ACTION_LABELS[log.action] || log.action || '';
      const readableDetails = formatAuditDetailsArabic(log);
      return (
        String(actionLabel).toLowerCase().includes(q) ||
        String(actor).toLowerCase().includes(q) ||
        readableDetails.toLowerCase().includes(q)
      );
    });
  }, [visibleAuditLogs, debouncedSearch, staffMap, formatAuditDetailsArabic]);

  return (
    <div className="animate-pos-view space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {isAdmin ? 'التقارير والفواتير وسجل التدقيق' : 'فواتيري'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            {isAdmin
              ? 'سجل الفواتير الكامل، مرتجع المبيعات، تصدير التقارير، وسجل التدقيق الأمني غير القابل للتعديل'
              : 'عرض فواتيرك، إعادة الطباعة، ومرتجع فواتير الوردية الحالية (أو الفواتير القديمة بموافقة المدير)'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isAdmin && subView === 'invoices' && filteredInvoices.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-800 text-xs sm:text-sm font-semibold flex items-center gap-2 touch-press whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-emerald-700" />
              <span>تصدير CSV</span>
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            aria-label="تحديث البيانات"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {isAdmin && (
        <div className="flex items-center gap-1.5 p-1 bg-slate-200/70 rounded-xl w-full sm:w-fit overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setSubView('invoices');
              setAuditUnlocked(false);
              setAuditPwd('');
              setAuditUnlockError(null);
            }}
            className={`min-h-[40px] px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap transition-colors ${
              subView === 'invoices'
                ? 'bg-white text-emerald-900 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>الفواتير ({invoices.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubView('audit')}
            className={`min-h-[40px] px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap transition-colors ${
              subView === 'audit'
                ? 'bg-white text-emerald-900 shadow-xs'
                : 'text-slate-600'
            }`}
          >
            <History className="w-4 h-4" />
            <span>سجل التدقيق الأمني</span>
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm"
        >
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-xs underline">
            إخفاء
          </button>
        </div>
      )}

      {/* Search + Quick Filters */}
      {(subView === 'invoices' || auditUnlocked) && (
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={
                subView === 'invoices'
                  ? 'بحث برقم الفاتورة، العميل، أو طريقة الدفع...'
                  : 'بحث في سجل التدقيق الأمني...'
              }
              className="w-full min-h-[44px] pr-10 pl-3.5 rounded-xl border border-[#E2E8F0] bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
            />
          </div>

        {subView === 'invoices' && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {(
              [
                ['all', 'الكل'],
                ['today', 'اليوم'],
                ['completed', 'مكتملة'],
                ['voided', 'مرتجع / ملغاة'],
              ] as Array<[InvoiceFilter, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setInvoiceFilter(val)}
                className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-semibold whitespace-nowrap transition-colors ${
                  invoiceFilter === val
                    ? 'bg-gradient-to-r from-[#064E3B] to-[#0F766E] border-emerald-800 text-white'
                    : 'bg-white border-[#E2E8F0] text-slate-700 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        </div>
      )}

      {/* Summary Bar */}
      {subView === 'invoices' && (
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-3">
            <div className="text-[11px] text-slate-500">صافي المبيعات</div>
            <div className="text-sm sm:text-base font-bold text-emerald-800 font-mono-num mt-0.5">
              {formatMoney(summaryStats.completedTotal, currency)}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-3">
            <div className="text-[11px] text-slate-500">فواتير مكتملة</div>
            <div className="text-sm sm:text-base font-bold text-slate-900 font-mono-num mt-0.5">
              {summaryStats.completedCount}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-3">
            <div className="text-[11px] text-slate-500">المرتجعات</div>
            <div className="text-sm sm:text-base font-bold text-red-700 font-mono-num mt-0.5">
              {summaryStats.voidedCount}
            </div>
          </div>
        </div>
      )}

      {/* INVOICES VIEW */}
      {subView === 'invoices' && (
        <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs">
          {loading && invoices.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              جاري تحميل الفواتير...
            </div>
          ) : filteredInvoices.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              لا توجد فواتير لعرضها.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredInvoices.map((inv) => {
                const cashierName =
                  inv.cashier_id === profile.id
                    ? profile.full_name
                    : (inv.cashier_id ? staffMap.get(inv.cashier_id)?.full_name : undefined) ||
                      `${shortId(inv.cashier_id)}...`;
                const isVoided = inv.status === 'voided';
                const statusLabel = INVOICE_STATUS_LABELS[inv.status] || String(inv.status || '');
                const methodLabel =
                  PAYMENT_METHOD_LABELS[inv.payment_method] || String(inv.payment_method || '');
                return (
                  <button
                    key={String(inv.id)}
                    type="button"
                    onClick={() => openInvoiceDetail(inv)}
                    className="w-full text-right px-4 sm:px-5 py-3.5 hover:bg-slate-50 transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                        <span dir="ltr" className="font-mono-num">
                          #{shortId(inv.id, 12)}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span
                          className={
                            isVoided
                              ? 'text-red-700 text-xs'
                              : 'text-emerald-700 text-xs'
                          }
                        >
                          {statusLabel}
                        </span>
                        {inv.sync_status === 'pending' && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="text-amber-700 text-[11px]">
                              محلي بانتظار المزامنة
                            </span>
                          </>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                        <span>{cashierName}</span>
                        {inv.customer_name && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{inv.customer_name}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{methodLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">{formatDateTime(inv.created_at)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-sm sm:text-base font-bold font-mono-num ${
                          isVoided
                            ? 'text-slate-400 line-through'
                            : 'text-slate-900'
                        }`}
                      >
                        {formatMoney(inv.total, currency)}
                      </span>
                      <ChevronLeft className="w-4 h-4 text-slate-400" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* IMMUTABLE AUDIT LOGS VIEW (ADMIN ONLY + PASSWORD PROTECTED) */}
      {isAdmin && subView === 'audit' && !auditUnlocked && (
        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-8 max-w-md mx-auto shadow-xs space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                سجل التدقيق الأمني محمي بكلمة مرور المدير
              </h2>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                للحفاظ على سرية عمليات النظام والصندوق، يرجى إدخال كلمة مرور المدير لعرض السجل.
              </p>
            </div>
          </div>

          <form onSubmit={handleUnlockAuditLog} className="space-y-3">
            <div className="relative">
              <input
                type={showAuditPwd ? 'text' : 'password'}
                dir="ltr"
                autoComplete="current-password"
                placeholder="أدخل كلمة مرور المدير"
                value={auditPwd}
                onChange={(e) => {
                  setAuditUnlockError(null);
                  setAuditPwd(e.target.value);
                }}
                className="w-full min-h-[44px] pl-11 pr-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
              <button
                type="button"
                onClick={() => setShowAuditPwd((v) => !v)}
                aria-label={showAuditPwd ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
              >
                {showAuditPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {auditUnlockError && (
              <div role="alert" className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs">
                {auditUnlockError}
              </div>
            )}

            <button
              type="submit"
              disabled={unlockingAudit || !auditPwd}
              className="w-full min-h-[44px] rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50 touch-press"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{unlockingAudit ? 'جاري التحقق...' : 'فتح سجل التدقيق الأمني'}</span>
            </button>
          </form>
        </div>
      )}

      {isAdmin && subView === 'audit' && auditUnlocked && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-slate-100 border border-[#E2E8F0] text-xs text-slate-700 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-800 shrink-0" />
              <span>سجل التدقيق الأمني محمي للإضافة فقط (Append-Only) ولا يمكن تعديله أو مسحه من الواجهة.</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setAuditUnlocked(false);
                setAuditPwd('');
              }}
              className="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-[11px] font-semibold hover:bg-slate-50 shrink-0"
            >
              قفل السجل
            </button>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs">
            {filteredLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                لا توجد سجلات عمليات.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredLogs.map((log) => {
                  const actor =
                    log.actor_name ||
                    (log.user_id
                      ? staffMap.get(log.user_id)?.full_name || 'موظف'
                      : 'النظام');
                  const actionLabel = AUDIT_ACTION_LABELS[log.action] || 'عملية نظام';
                  const detailsReadable = formatAuditDetailsArabic(log);
                  return (
                    <div key={log.id} className="px-4 sm:px-5 py-3.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          <span className="text-emerald-800">{actionLabel}</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="text-xs font-medium text-slate-600">
                            {actor}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500 font-mono-num shrink-0">
                          {formatDateTime(log.created_at)}
                        </span>
                      </div>
                      {detailsReadable && (
                        <div className="text-xs text-slate-600 bg-slate-50 rounded-lg px-2.5 py-1.5">
                          {detailsReadable}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* INVOICE DETAIL DRAWER */}
      {selectedInvoice && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setSelectedInvoice(null)}
        >
          <div
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] max-h-[90vh] flex flex-col overflow-hidden animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  تفاصيل الفاتورة{' '}
                  <span dir="ltr" className="font-mono-num">
                    #{shortId(selectedInvoice.id, 12)}
                  </span>
                </h2>
                <div className="text-xs text-slate-500 mt-0.5">
                  {formatDateTime(selectedInvoice.created_at)} ·{' '}
                  {PAYMENT_METHOD_LABELS[selectedInvoice.payment_method] ||
                    String(selectedInvoice.payment_method || '')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                aria-label="إغلاق"
                className="min-h-[44px] min-w-[44px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {(selectedInvoice.customer_name || selectedInvoice.invoice_notes) && (
                <div className="p-3 rounded-xl bg-slate-50 border border-[#E2E8F0] text-xs text-slate-700 space-y-1">
                  {selectedInvoice.customer_name && (
                    <div>العميل: {selectedInvoice.customer_name}</div>
                  )}
                  {selectedInvoice.invoice_notes && (
                    <div>ملاحظات: {selectedInvoice.invoice_notes}</div>
                  )}
                </div>
              )}

              {loadingItems ? (
                <div className="py-6 text-center text-sm text-slate-500">
                  جاري تحميل الأصناف...
                </div>
              ) : itemsError ? (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center justify-between gap-2">
                  <span>{itemsError}</span>
                  <button
                    type="button"
                    onClick={() => openInvoiceDetail(selectedInvoice)}
                    className="px-2.5 py-1 rounded-lg bg-red-700 text-white font-semibold shrink-0"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : invoiceItems.length === 0 ? (
                <div className="py-6 text-center text-sm text-slate-500">
                  لا توجد بنود مسجلة لهذه الفاتورة.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {invoiceItems.map((item) => {
                    const prod = productMap.get(item.product_id);
                    return (
                      <div key={String(item.id)} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 truncate">
                            {item.product_name || prod?.name || `صنف (${shortId(item.product_id, 6)})`}
                          </div>
                          <div className="text-xs text-slate-500 font-mono-num">
                            {item.quantity} × {formatMoney(item.unit_price, currency)}
                          </div>
                        </div>
                        <div className="font-mono-num font-semibold text-slate-900 shrink-0">
                          {formatMoney(item.total_price, currency)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="border-t border-[#E2E8F0] pt-3 space-y-1.5 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>المجموع الفرعي</span>
                  <span className="font-mono-num">{formatMoney(selectedInvoice.subtotal, currency)}</span>
                </div>
                {Number(selectedInvoice.discount) > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>الخصم</span>
                    <span className="font-mono-num">
                      -{formatMoney(selectedInvoice.discount, currency)}
                    </span>
                  </div>
                )}
                {(Number(selectedInvoice.tax_rate) || 0) > 0 &&
                  (Number(selectedInvoice.tax_amount) || 0) > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>
                        الضريبة ({Number(selectedInvoice.tax_rate) || 0}%
                        {selectedInvoice.tax_inclusive ? ' شاملة' : ''})
                      </span>
                      <span className="font-mono-num">
                        {formatMoney(selectedInvoice.tax_amount, currency)}
                      </span>
                    </div>
                  )}
                <div className="flex justify-between text-base font-bold text-slate-900 pt-1">
                  <span>الإجمالي</span>
                  <span className="font-mono-num">{formatMoney(selectedInvoice.total, currency)}</span>
                </div>
              </div>

              {selectedInvoice.status === 'voided' && selectedInvoice.refund_reason && (
                <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs">
                  سبب المرتجع: {selectedInvoice.refund_reason}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-[#E2E8F0] bg-slate-50 space-y-2.5">
              {onReprintReceipt && !loadingItems && (
                <button
                  type="button"
                  onClick={handleReprint}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-sm font-semibold flex items-center justify-center gap-2 touch-press"
                >
                  <Printer className="w-4 h-4" />
                  <span>عرض وطباعة الإيصال (80mm)</span>
                </button>
              )}

              {selectedInvoice.status !== 'voided' &&
                (isAdmin || selectedInvoice.cashier_id === profile.id) && (() => {
                  const isCurrentShiftInv = Boolean(
                    activeShift &&
                      activeShift.status === 'open' &&
                      String(selectedInvoice.shift_id) === String(activeShift.id)
                  );
                  const needsPin = !isAdmin && !isCurrentShiftInv;
                  return (
                    <div className="space-y-2">
                      {!isAdmin && (
                        <div className="text-[11px] text-slate-600 flex items-center justify-between gap-2">
                          <span>
                            {isCurrentShiftInv
                              ? 'فاتورة ضمن ورديتك المفتوحة (يتطلب كتابة السبب)'
                              : 'فاتورة من وردية سابقة — يتطلب رمز مرور المدير (Admin PIN)'}
                          </span>
                        </div>
                      )}
                      <input
                        type="text"
                        maxLength={160}
                        placeholder={
                          isAdmin
                            ? 'سبب الاسترجاع / الإلغاء (اختياري)'
                            : 'سبب المرتجع (إلزامي للكاشير)'
                        }
                        value={refundReason}
                        onChange={(e) => {
                          setDrawerError(null);
                          setRefundReason(e.target.value);
                        }}
                        className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-red-600"
                      />
                      {drawerError && (
                        <div
                          role="alert"
                          className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs"
                        >
                          {drawerError}
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={voiding}
                        onClick={() => handleRequestVoidInvoice(selectedInvoice)}
                        className={`w-full min-h-[46px] rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 touch-press ${
                          needsPin
                            ? 'border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900'
                            : 'border-red-200 bg-red-50 hover:bg-red-100 text-red-700'
                        }`}
                      >
                        {needsPin ? <KeyRound className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
                        <span>
                          {voiding
                            ? 'جاري تسجيل المرتجع...'
                            : needsPin
                              ? 'استرجاع / إلغاء بموافقة المدير (Admin PIN)'
                              : 'استرجاع الفاتورة (مرتجع مبيعات)'}
                        </span>
                      </button>
                    </div>
                  );
                })()}
            </div>
          </div>
        </div>
      )}

      {refundPinModalOpen && selectedInvoice && (
        <AdminPinModal
          actor={profile}
          title="اعتماد مرتجع فاتورة قديمة"
          description={`استرجاع الفاتورة #${shortId(selectedInvoice.id, 12)} بمبلغ ${formatMoney(selectedInvoice.total, currency)} من وردية سابقة يتطلب إدخال رمز مرور المدير.`}
          actionType="refund_old_invoice"
          meta={{
            invoice_id: selectedInvoice.id,
            invoice_shift_id: selectedInvoice.shift_id,
            total: selectedInvoice.total,
            reason: sanitizeText(refundReason, 160),
          }}
          onCancel={() => setRefundPinModalOpen(false)}
          onApproved={async (approvedBy) => {
            const cleanReason = sanitizeText(refundReason, 160) || 'مرتجع بموافقة المدير';
            setRefundPinModalOpen(false);
            await executeVoidInvoice(selectedInvoice, cleanReason, approvedBy);
          }}
        />
      )}
    </div>
  );
};
