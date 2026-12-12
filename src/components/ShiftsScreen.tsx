import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  EyeOff,
  KeyRound,
  Lock,
  Play,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import { logPosAudit } from '../lib/audit';
import {
  buildAuditLogEntry,
  enqueueOfflineSyncOperation,
  loadOfflineWorkspace,
  recordShiftCashOut,
  saveOfflineWorkspace,
} from '../lib/offlineDb';
import { triggerNativePrintWithDetection } from '../lib/receiptPrint';
import { safeRandomUUID, sanitizeText, toSafeNonNegativeMoney } from '../lib/security';
import { AdminPinModal } from './AdminPinModal';
import {
  SHIFT_STATUS_LABELS,
  extractRawErrorMessage,
  formatDateTime,
  formatMoney,
  isCloudFallbackError,
  shortId,
  translatePosError,
  type ConnectionMode,
  type PosCashOut,
  type PosInvoice,
  type PosProfile,
  type PosShift,
} from '../types/pos';

interface ShiftsScreenProps {
  supabase: SupabaseClient;
  connectionMode: ConnectionMode;
  profile: PosProfile;
  activeShift: PosShift | null;
  currency: string;
  maxCashOutAmount?: number;
  onShiftChanged: () => Promise<void> | void;
  onAutoSwitchOffline: (reason: string) => void;
}

interface ClosedShiftReport {
  shift: PosShift;
  cashierName: string;
  openingBalance: number;
  cashSales: number;
  cardSales: number;
  bankSales: number;
  cashOutsTotal: number;
  cashOutsList: PosCashOut[];
  totalSales: number;
  expectedDrawer: number;
  actualClosing: number;
  variance: number;
  completedCount: number;
  voidedCount: number;
}

export const ShiftsScreen: React.FC<ShiftsScreenProps> = ({
  supabase,
  connectionMode,
  profile,
  activeShift,
  currency,
  maxCashOutAmount = 200,
  onShiftChanged,
  onAutoSwitchOffline,
}) => {
  const isAdmin = profile.role === 'admin' && profile.is_active;
  const [openingBalance, setOpeningBalance] = useState('0');
  const [closingBalance, setClosingBalance] = useState('');
  const [shiftInvoices, setShiftInvoices] = useState<PosInvoice[]>([]);
  const [allInvoices, setAllInvoices] = useState<PosInvoice[]>([]);
  const [shiftCashOuts, setShiftCashOuts] = useState<PosCashOut[]>([]);
  const [allCashOuts, setAllCashOuts] = useState<PosCashOut[]>([]);
  const [historyShifts, setHistoryShifts] = useState<PosShift[]>([]);
  const [profilesMap, setProfilesMap] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [reportModal, setReportModal] = useState<ClosedShiftReport | null>(null);
  const [reportPrintBlocked, setReportPrintBlocked] = useState(false);
  const [reportPortalEl, setReportPortalEl] = useState<HTMLElement | null>(null);

  const [cashOutAmount, setCashOutAmount] = useState('');
  const [cashOutReason, setCashOutReason] = useState('');
  const [cashOutSubmitting, setCashOutSubmitting] = useState(false);
  const [cashOutPinPending, setCashOutPinPending] = useState<{
    amount: number;
    reason: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const activeShiftRef = useRef<PosShift | null>(activeShift);
  const onAutoSwitchOfflineRef = useRef(onAutoSwitchOffline);
  const supabaseRef = useRef(supabase);
  const shiftLoadInFlightRef = useRef(false);

  useEffect(() => {
    activeShiftRef.current = activeShift;
  }, [activeShift]);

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
    };
  }, []);

  useEffect(() => {
    if (!reportModal || typeof document === 'undefined') {
      setReportPrintBlocked(false);
      setReportPortalEl(null);
      return;
    }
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
    setReportPortalEl(el);
    return () => {
      document.body.classList.remove('kashi-has-print-portal');
      if (created && el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
      setReportPortalEl(null);
    };
  }, [reportModal]);

  const activeShiftId = activeShift?.id ?? null;
  const activeShiftStatus = activeShift?.status ?? null;

  const loadFromOffline = useCallback(async () => {
    const ws = await loadOfflineWorkspace();
    if (!mountedRef.current) return;
    const allShifts = ws.shifts ?? [];
    const filteredShifts =
      profile.role === 'admin'
        ? allShifts
        : allShifts.filter((s) => s?.cashier_id === profile.id);

    const sortedShifts = [...filteredShifts].sort(
      (a, b) => new Date(b?.opened_at || 0).getTime() - new Date(a?.opened_at || 0).getTime()
    );
    setHistoryShifts(sortedShifts.slice(0, 25));

    const map = new Map<string, string>();
    for (const p of ws.profiles ?? []) {
      if (p?.id) map.set(p.id, p.full_name || 'موظف');
    }
    setProfilesMap(map);

    const allInvs = ws.invoices ?? [];
    const allOuts = ws.cashOuts ?? [];
    setAllInvoices(allInvs);
    setAllCashOuts(allOuts);
    if (activeShiftId) {
      setShiftInvoices(allInvs.filter((inv) => String(inv?.shift_id) === String(activeShiftId)));
      setShiftCashOuts(allOuts.filter((co) => String(co?.shift_id) === String(activeShiftId)));
    } else {
      setShiftInvoices([]);
      setShiftCashOuts([]);
    }
  }, [profile.id, profile.role, activeShiftId]);

  const loadShiftData = useCallback(async () => {
    if (!mountedRef.current || shiftLoadInFlightRef.current) return;
    shiftLoadInFlightRef.current = true;
    setLoading(true);
    setErrorMsg(null);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await loadFromOffline();
        return;
      }

      let shiftsQuery = client
        .from('pos_shifts')
        .select('*')
        .order('opened_at', { ascending: false })
        .limit(25);

      if (profile.role !== 'admin') {
        shiftsQuery = shiftsQuery.eq('cashier_id', profile.id);
      }

      const { data: shiftsData, error: shiftsErr } = await shiftsQuery;
      if (shiftsErr) throw shiftsErr;
      if (!mountedRef.current) return;
      setHistoryShifts((shiftsData || []) as PosShift[]);

      if (profile.role === 'admin') {
        const { data: profData } = await client.from('pos_profiles').select('id, full_name');
        if (profData && mountedRef.current) {
          const map = new Map<string, string>();
          for (const p of profData as Array<{ id: string; full_name: string }>) {
            if (p?.id) map.set(p.id, p.full_name || 'موظف');
          }
          setProfilesMap(map);
        }
      }

      const wsLocal = await loadOfflineWorkspace();
      if (!mountedRef.current) return;
      setAllCashOuts(wsLocal.cashOuts || []);

      if (activeShiftId) {
        const { data: invData, error: invErr } = await client
          .from('pos_invoices')
          .select('*')
          .eq('shift_id', activeShiftId)
          .order('created_at', { ascending: false });
        if (invErr) throw invErr;
        if (!mountedRef.current) return;
        const list = (invData || []) as PosInvoice[];
        setShiftInvoices(list);
        setAllInvoices(list);
        setShiftCashOuts(
          (wsLocal.cashOuts || []).filter((co) => String(co?.shift_id) === String(activeShiftId))
        );
      } else {
        setShiftInvoices([]);
        setShiftCashOuts([]);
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
      shiftLoadInFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [connectionMode, profile.id, profile.role, activeShiftId, activeShiftStatus, loadFromOffline]);

  useEffect(() => {
    void loadShiftData();
  }, [loadShiftData]);

  const shiftStats = useMemo(() => {
    let completedCount = 0;
    let voidedCount = 0;
    let totalSales = 0;
    let cashSales = 0;
    let cardSales = 0;
    let bankSales = 0;

    for (const inv of shiftInvoices) {
      if (inv.status === 'voided') {
        voidedCount += 1;
        continue;
      }
      completedCount += 1;
      const amt = Number(inv.total) || 0;
      totalSales += amt;
      if (inv.payment_method === 'cash') cashSales += amt;
      else if (inv.payment_method === 'card') cardSales += amt;
      else if (inv.payment_method === 'bank_transfer') bankSales += amt;
    }

    const cashOutsTotal = Number(
      shiftCashOuts.reduce((sum, co) => sum + (Number(co.amount) || 0), 0).toFixed(2)
    );
    const expectedDrawer = Number(
      ((activeShift ? Number(activeShift.opening_balance) || 0 : 0) + cashSales - cashOutsTotal).toFixed(2)
    );
    return {
      completedCount,
      voidedCount,
      totalSales,
      cashSales,
      cardSales,
      bankSales,
      cashOutsTotal,
      expectedDrawer,
    };
  }, [shiftInvoices, shiftCashOuts, activeShift]);

  const openShiftLocally = async (amount: number, queueSync: boolean): Promise<PosShift> => {
    const ws = await loadOfflineWorkspace();
    const safeAmount = toSafeNonNegativeMoney(amount);
    const newShift: PosShift = {
      id: `shift-${safeRandomUUID().slice(0, 8)}`,
      cashier_id: profile.id,
      opening_balance: safeAmount,
      closing_balance: null,
      status: 'open',
      opened_at: new Date().toISOString(),
      closed_at: null,
    };
    ws.shifts.unshift(newShift);
    ws.auditLogs = [
      buildAuditLogEntry(profile.id, profile.full_name, 'open_shift', {
        shift_id: newShift.id,
        opening_balance: newShift.opening_balance,
      }),
      ...ws.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(ws);
    if (queueSync) {
      await enqueueOfflineSyncOperation('open_shift', { shift: newShift });
    }
    return newShift;
  };

  const closeShiftLocally = async (shift: PosShift, amount: number, queueSync: boolean): Promise<PosShift> => {
    const ws = await loadOfflineWorkspace();
    const closedAt = new Date().toISOString();
    const safeAmount = toSafeNonNegativeMoney(amount);
    const target = ws.shifts.find((s) => String(s.id) === String(shift.id));
    if (target) {
      target.closing_balance = safeAmount;
      target.status = 'closed';
      target.closed_at = closedAt;
    }
    const varianceAmount = Number((safeAmount - shiftStats.expectedDrawer).toFixed(2));
    ws.auditLogs = [
      buildAuditLogEntry(profile.id, profile.full_name, 'close_shift', {
        shift_id: shift.id,
        opening_balance: Number(shift.opening_balance) || 0,
        closing_balance: safeAmount,
        expected_cash: shiftStats.expectedDrawer,
        cash_outs_total: shiftStats.cashOutsTotal,
        total_sales: shiftStats.totalSales,
        variance: varianceAmount,
      }),
      ...ws.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(ws);
    if (queueSync) {
      await enqueueOfflineSyncOperation('close_shift', {
        shift_id: shift.id,
        update: {
          closing_balance: safeAmount,
          status: 'closed',
          closed_at: closedAt,
        },
      });
    }
    return {
      ...shift,
      closing_balance: safeAmount,
      status: 'closed',
      closed_at: closedAt,
    };
  };

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const amount = Number.parseFloat(openingBalance);
    if (!Number.isFinite(amount) || amount < 0) {
      setErrorMsg('يرجى إدخال رصيد افتتاحي صحيح (0 أو أكثر).');
      return;
    }

    setSubmitting(true);
    try {
      if (connectionMode === 'offline') {
        await openShiftLocally(amount, true);
        setSuccessMsg('تم فتح الوردية محلياً بنجاح.');
      } else {
        try {
          const { data, error } = await supabase
            .from('pos_shifts')
            .insert({
              cashier_id: profile.id,
              opening_balance: Number(amount.toFixed(2)),
              status: 'open',
              opened_at: new Date().toISOString(),
            })
            .select('*')
            .single();

          if (error) throw error;

          await logPosAudit(supabase, profile.id, 'open_shift', {
            shift_id: data?.id,
            opening_balance: amount,
          });
          setSuccessMsg('تم فتح الوردية بنجاح.');
        } catch (err) {
          if (isCloudFallbackError(err)) {
            onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
            await openShiftLocally(amount, true);
            setSuccessMsg('تم فتح الوردية في الوضع المحلي وستُزامن تلقائياً.');
          } else {
            throw err;
          }
        }
      }

      setOpeningBalance('0');
      await onShiftChanged();
      await loadShiftData();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const buildReport = (closedShift: PosShift, actualClosing: number): ClosedShiftReport => {
    const opening = Number(closedShift.opening_balance) || 0;
    const expected = opening + shiftStats.cashSales - shiftStats.cashOutsTotal;
    return {
      shift: closedShift,
      cashierName:
        closedShift.cashier_id === profile.id
          ? profile.full_name
          : profilesMap.get(closedShift.cashier_id) || shortId(closedShift.cashier_id),
      openingBalance: opening,
      cashSales: shiftStats.cashSales,
      cardSales: shiftStats.cardSales,
      bankSales: shiftStats.bankSales,
      cashOutsTotal: shiftStats.cashOutsTotal,
      cashOutsList: shiftCashOuts,
      totalSales: shiftStats.totalSales,
      expectedDrawer: expected,
      actualClosing,
      variance: actualClosing - expected,
      completedCount: shiftStats.completedCount,
      voidedCount: shiftStats.voidedCount,
    };
  };

  const executeCashOut = async (
    amount: number,
    cleanReason: string,
    adminApprovedBy?: string | null
  ) => {
    if (!activeShift || cashOutSubmitting) return;
    setCashOutSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const entry = await recordShiftCashOut({
        shiftId: activeShift.id,
        actor: profile,
        amount,
        reason: cleanReason,
        maxCashOutAmount,
        adminApprovedBy,
      });

      if (connectionMode === 'cloud') {
        logPosAudit(supabase, profile.id, 'cash_out', {
          shift_id: activeShift.id,
          amount: entry.amount,
          reason: entry.reason,
          approved_by: adminApprovedBy || null,
        }).catch(() => undefined);
      }

      setShiftCashOuts((prev) => [entry, ...prev]);
      setAllCashOuts((prev) => [entry, ...prev]);
      setCashOutAmount('');
      setCashOutReason('');
      setSuccessMsg(`تم تسجيل مصروف نثري بمبلغ ${formatMoney(entry.amount, currency)} بنجاح.`);
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setCashOutSubmitting(false);
    }
  };

  const handleCashOutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift || cashOutSubmitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const parsedAmount = Number.parseFloat(cashOutAmount);
    const cleanReason = sanitizeText(cashOutReason, 160);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg('يرجى إدخال مبلغ سحب نقدي صحيح أكبر من صفر.');
      return;
    }
    if (!cleanReason) {
      setErrorMsg('يرجى كتابة سبب السحب النثري (إلزامي).');
      return;
    }

    if (!isAdmin && parsedAmount > maxCashOutAmount) {
      setCashOutPinPending({ amount: parsedAmount, reason: cleanReason });
      return;
    }

    await executeCashOut(parsedAmount, cleanReason);
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !activeShift) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const amount = Number.parseFloat(closingBalance);
    if (!Number.isFinite(amount) || amount < 0) {
      setErrorMsg('يرجى إدخال الرصيد الختامي الفعلي في الصندوق.');
      return;
    }

    if (!confirmClose) {
      setConfirmClose(true);
      return;
    }

    setSubmitting(true);
    try {
      let closedShiftRecord: PosShift;
      const safeClosing = Number(amount.toFixed(2));
      const varianceAmount = Number((safeClosing - shiftStats.expectedDrawer).toFixed(2));

      if (connectionMode === 'offline') {
        closedShiftRecord = await closeShiftLocally(activeShift, safeClosing, true);
        setSuccessMsg('تم إغلاق الوردية محلياً وإصدار تقرير الجرد.');
      } else {
        try {
          const closedAt = new Date().toISOString();
          const { error } = await supabase
            .from('pos_shifts')
            .update({
              closing_balance: safeClosing,
              status: 'closed',
              closed_at: closedAt,
            })
            .eq('id', activeShift.id);

          if (error) throw error;

          await logPosAudit(supabase, profile.id, 'close_shift', {
            shift_id: activeShift.id,
            opening_balance: Number(activeShift.opening_balance) || 0,
            closing_balance: safeClosing,
            expected_cash: shiftStats.expectedDrawer,
            cash_outs_total: shiftStats.cashOutsTotal,
            total_sales: shiftStats.totalSales,
            variance: varianceAmount,
          });
          await closeShiftLocally(activeShift, safeClosing, false);
          closedShiftRecord = {
            ...activeShift,
            closing_balance: safeClosing,
            status: 'closed',
            closed_at: closedAt,
          };
          setSuccessMsg('تم إغلاق الوردية بنجاح وإصدار تقرير الجرد.');
        } catch (err) {
          if (isCloudFallbackError(err)) {
            onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
            closedShiftRecord = await closeShiftLocally(activeShift, safeClosing, true);
            setSuccessMsg('تم إغلاق الوردية محلياً وستُزامن عند عودة الاتصال.');
          } else {
            throw err;
          }
        }
      }

      setReportModal(buildReport(closedShiftRecord, safeClosing));
      setConfirmClose(false);
      setClosingBalance('');
      await onShiftChanged();
      await loadShiftData();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenHistoryReport = async (sh: PosShift) => {
    let relatedInvoices = allInvoices.filter((inv) => String(inv.shift_id) === String(sh.id));
    if (relatedInvoices.length === 0 && connectionMode === 'cloud') {
      try {
        const { data } = await supabase
          .from('pos_invoices')
          .select('*')
          .eq('shift_id', sh.id);
        if (data) relatedInvoices = data as PosInvoice[];
      } catch {
        // fallback to offline workspace
      }
    }
    const ws = await loadOfflineWorkspace();
    if (relatedInvoices.length === 0) {
      relatedInvoices = ws.invoices.filter((inv) => String(inv.shift_id) === String(sh.id));
    }
    const relatedCashOuts = (allCashOuts.length > 0 ? allCashOuts : ws.cashOuts || []).filter(
      (co) => String(co.shift_id) === String(sh.id)
    );

    let completedCount = 0;
    let voidedCount = 0;
    let totalSales = 0;
    let cashSales = 0;
    let cardSales = 0;
    let bankSales = 0;
    for (const inv of relatedInvoices) {
      if (inv.status === 'voided') {
        voidedCount += 1;
        continue;
      }
      completedCount += 1;
      const amt = Number(inv.total) || 0;
      totalSales += amt;
      if (inv.payment_method === 'cash') cashSales += amt;
      else if (inv.payment_method === 'card') cardSales += amt;
      else if (inv.payment_method === 'bank_transfer') bankSales += amt;
    }

    const cashOutsTotal = Number(
      relatedCashOuts.reduce((sum, co) => sum + (Number(co.amount) || 0), 0).toFixed(2)
    );
    const opening = Number(sh.opening_balance) || 0;
    const expected = opening + cashSales - cashOutsTotal;
    const actual = sh.closing_balance !== null ? Number(sh.closing_balance) : expected;

    setReportModal({
      shift: sh,
      cashierName:
        sh.cashier_id === profile.id
          ? profile.full_name
          : profilesMap.get(sh.cashier_id) || shortId(sh.cashier_id),
      openingBalance: opening,
      cashSales,
      cardSales,
      bankSales,
      cashOutsTotal,
      cashOutsList: relatedCashOuts,
      totalSales,
      expectedDrawer: expected,
      actualClosing: actual,
      variance: sh.closing_balance !== null ? actual - expected : 0,
      completedCount,
      voidedCount,
    });
  };

  return (
    <div className="animate-pos-view space-y-5 pb-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">إدارة الورديات</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            فتح وردية برصيد افتتاحي، تتبع المبيعات النقدية والشبكية، وإغلاق الوردية بتقرير جرد مفصل
          </p>
        </div>
        <button
          type="button"
          onClick={loadShiftData}
          aria-label="تحديث الورديات"
          className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Active Shift or Open Shift Form */}
        <section className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-2xl p-5 space-y-5 shadow-xs">
          {!activeShift ? (
            <>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                  <Play className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">فتح وردية جديدة</h2>
                  <p className="text-xs text-slate-500">
                    أدخل الرصيد النقدي الابتدائي في الدرج
                  </p>
                </div>
              </div>

              <form onSubmit={handleOpenShift} className="space-y-4">
                <div>
                  <label
                    htmlFor="opening-balance"
                    className="block text-sm font-medium text-slate-700 mb-1.5"
                  >
                    الرصيد الافتتاحي ({currency})
                  </label>
                  <input
                    id="opening-balance"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.5"
                    required
                    value={openingBalance}
                    onChange={(e) => setOpeningBalance(e.target.value)}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-base font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 touch-press"
                >
                  <Play className="w-4 h-4" />
                  <span>{submitting ? 'جاري فتح الوردية...' : 'بدء الوردية الآن'}</span>
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    الوردية الحالية مفتوحة
                  </h2>
                  <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>بدأت: {formatDateTime(activeShift.opened_at)}</span>
                  </div>
                </div>
                <span className="text-xs font-semibold text-emerald-700">
                  نشطة
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                <EyeOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <div className="font-bold">إغلاق الوردية الأعمى مفعّل</div>
                  <div>
                    أدخل النقدية الفعلية المعدودة في الدرج أولاً وإغلق الوردية، وسيتم كشف إجمالي المبيعات المتوقعة وفارق العجز أو الزيادة فوراً في التقرير وسجل التدقيق.
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 text-xs text-slate-600 pt-1 border-b border-slate-100 pb-4">
                <div className="flex justify-between">
                  <span>الرصيد الافتتاحي</span>
                  <span className="font-mono-num text-slate-900">
                    {formatMoney(activeShift.opening_balance, currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>إجمالي المصروفات النثرية المسحوبة</span>
                  <span className="font-mono-num font-semibold text-amber-800">
                    -{formatMoney(shiftStats.cashOutsTotal, currency)}
                  </span>
                </div>
                <div className="flex justify-between pt-1">
                  <span>عدد الفواتير المسجلة</span>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {shiftStats.completedCount}
                    {shiftStats.voidedCount > 0 ? ` (مرتجع: ${shiftStats.voidedCount})` : ''}
                  </span>
                </div>
              </div>

              {/* Petty Cash Out (المصروفات النثرية للدرج) */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <ArrowUpCircle className="w-4 h-4 text-amber-700" />
                    <span>مصروف نثري / سحب نقدي من الدرج (Cash Out)</span>
                  </div>
                  {!isAdmin && (
                    <span className="text-[11px] text-slate-500 font-mono-num">
                      الحد: {formatMoney(maxCashOutAmount, currency)}
                    </span>
                  )}
                </div>

                <form onSubmit={handleCashOutSubmit} className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0.5"
                      step="0.5"
                      placeholder={`المبلغ (${currency})`}
                      value={cashOutAmount}
                      onChange={(e) => setCashOutAmount(e.target.value)}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs font-mono-num focus:outline-none focus:border-emerald-700"
                    />
                    <input
                      type="text"
                      maxLength={160}
                      placeholder="سبب السحب النقدي (إلزامي)"
                      value={cashOutReason}
                      onChange={(e) => setCashOutReason(e.target.value)}
                      className="sm:col-span-2 min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-emerald-700"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={cashOutSubmitting}
                    className="w-full min-h-[40px] px-3 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 touch-press"
                  >
                    {!isAdmin &&
                    Number.parseFloat(cashOutAmount) > maxCashOutAmount ? (
                      <KeyRound className="w-3.5 h-3.5" />
                    ) : (
                      <ArrowUpCircle className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {cashOutSubmitting
                        ? 'جاري تسجيل السحب...'
                        : !isAdmin && Number.parseFloat(cashOutAmount) > maxCashOutAmount
                          ? 'تسجيل سحب بموافقة المدير (Admin PIN)'
                          : 'تسجيل سحب نثري من الدرج'}
                    </span>
                  </button>
                </form>

                {shiftCashOuts.length > 0 && (
                  <div className="pt-2 border-t border-slate-200/80 space-y-1.5 max-h-36 overflow-y-auto">
                    {shiftCashOuts.map((co) => (
                      <div
                        key={co.id}
                        className="text-[11px] bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 truncate">
                            {co.reason}
                          </div>
                          <div className="text-slate-500">
                            {co.cashier_name} ·{' '}
                            <span className="font-mono-num">{formatDateTime(co.created_at)}</span>
                            {co.approved_by ? ` · موافقة: ${co.approved_by}` : ''}
                          </div>
                        </div>
                        <span className="font-mono-num font-bold text-amber-800 shrink-0">
                          -{formatMoney(co.amount, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <form onSubmit={handleCloseShift} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="closing-balance"
                    className="block text-sm font-medium text-slate-700 mb-1.5"
                  >
                    النقدية الفعلية بالدرج عند الجرد ({currency})
                  </label>
                  <input
                    id="closing-balance"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.5"
                    required
                    placeholder="أدخل المبلغ الفعلي المعدود في الدرج..."
                    value={closingBalance}
                    onChange={(e) => {
                      setClosingBalance(e.target.value);
                      setConfirmClose(false);
                    }}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-base font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className={`flex-1 min-h-[48px] px-4 py-3 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 touch-press ${
                      confirmClose
                        ? 'bg-red-700 hover:bg-red-800 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 text-white'
                    }`}
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      {submitting
                        ? 'جاري الإغلاق...'
                        : confirmClose
                          ? 'تأكيد الإغلاق وإظهار المبيعات والفرق'
                          : 'إغلاق الوردية وإصدار الجرد'}
                    </span>
                  </button>
                  {confirmClose && (
                    <button
                      type="button"
                      onClick={() => setConfirmClose(false)}
                      className="min-h-[48px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    >
                      تراجع
                    </button>
                  )}
                </div>
              </form>
            </>
          )}
        </section>

        {/* Shifts History */}
        <section className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">سجل الورديات الأخيرة</h2>
            <span className="text-xs text-slate-500 font-mono-num">
              {historyShifts.length} وردية
            </span>
          </div>

          {loading && historyShifts.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              جاري تحميل الورديات...
            </div>
          ) : historyShifts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              لا توجد ورديات مسجلة حتى الآن.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {historyShifts.map((sh) => {
                const cashierName =
                  sh.cashier_id === profile.id
                    ? profile.full_name
                    : profilesMap.get(sh.cashier_id) || `${shortId(sh.cashier_id)}...`;
                const isOpen = sh.status === 'open';
                return (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => handleOpenHistoryReport(sh)}
                    className="w-full text-right px-5 py-3.5 hover:bg-slate-50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                        <span className="truncate">{cashierName}</span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span
                          className={
                            isOpen
                              ? 'text-emerald-700 text-xs'
                              : 'text-slate-500 text-xs'
                          }
                        >
                          {SHIFT_STATUS_LABELS[sh.status]}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 mt-1 font-mono-num">
                        فتح: {formatDateTime(sh.opened_at)}
                        {sh.closed_at ? ` · إغلاق: ${formatDateTime(sh.closed_at)}` : ''}
                      </div>
                    </div>

                    <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1 text-xs shrink-0">
                      <div className="text-slate-600">
                        افتتاحي:{' '}
                        <span className="font-mono-num font-semibold text-slate-900">
                          {formatMoney(sh.opening_balance, currency)}
                        </span>
                      </div>
                      {sh.closing_balance !== null && (
                        <div className="text-slate-600">
                          ختامي:{' '}
                          <span className="font-mono-num font-semibold text-slate-900">
                            {formatMoney(sh.closing_balance, currency)}
                          </span>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Detailed Shift Inventory / Closing Report Modal */}
      {reportModal && (() => {
        const reportContent = (
          <div className="thermal-receipt-print-area p-5 space-y-4 bg-white text-slate-950">
            <div className="text-center border-b border-dashed border-slate-300 pb-3">
              <div className="text-base font-bold text-slate-900">تقرير إغلاق وجرد الوردية</div>
              <div className="text-xs text-slate-500 mt-1">الكاشير: {reportModal.cashierName}</div>
              <div className="text-[11px] text-slate-500 font-mono-num mt-0.5">
                فتح: {formatDateTime(reportModal.shift.opened_at)}
              </div>
              {reportModal.shift.closed_at && (
                <div className="text-[11px] text-slate-500 font-mono-num">
                  إغلاق: {formatDateTime(reportModal.shift.closed_at)}
                </div>
              )}
            </div>

            <div className="space-y-2 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>الرصيد الافتتاحي</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.openingBalance, currency)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>مبيعات نقدية (كاش)</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.cashSales, currency)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>مبيعات الشبكة / البطاقة</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.cardSales, currency)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>تحويلات بنكية</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.bankSales, currency)}
                </span>
              </div>
              {reportModal.cashOutsTotal > 0 && (
                <div className="flex justify-between text-amber-800">
                  <span>مصروفات نثرية مسحوبة ({reportModal.cashOutsList.length})</span>
                  <span className="font-mono-num font-semibold">
                    -{formatMoney(reportModal.cashOutsTotal, currency)}
                  </span>
                </div>
              )}
              <div className="flex justify-between font-bold text-slate-900 pt-2 border-t border-slate-200">
                <span>إجمالي مبيعات الوردية</span>
                <span className="font-mono-num">
                  {formatMoney(reportModal.totalSales, currency)}
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>النقد المتوقع بالدرج</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.expectedDrawer, currency)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>الرصيد الفعلي بالجرد</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(reportModal.actualClosing, currency)}
                </span>
              </div>
              <div
                className={`flex justify-between font-bold pt-1.5 border-t border-slate-200 ${
                  Math.abs(reportModal.variance) < 0.01
                    ? 'text-emerald-800'
                    : 'text-amber-700'
                }`}
              >
                <span>فارق الجرد (عجز / زيادة)</span>
                <span dir="ltr" className="font-mono-num">
                  {reportModal.variance > 0
                    ? `+${reportModal.variance.toFixed(2)}`
                    : reportModal.variance.toFixed(2)}{' '}
                  {currency}
                </span>
              </div>
            </div>

            <div className="text-xs text-slate-500 text-center font-mono-num">
              فواتير مكتملة: {reportModal.completedCount} · مرتجعات: {reportModal.voidedCount}
            </div>
          </div>
        );

        return (
          <>
            <div
              className="no-print fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
              onClick={() => setReportModal(null)}
            >
              <div
                className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] overflow-hidden animate-pos-sheet pb-safe shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ClipboardCheck className="w-5 h-5 text-emerald-700" />
                    <h2 className="text-base font-bold text-slate-900">
                      تقرير جرد الوردية المفصل
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReportModal(null)}
                    aria-label="إغلاق التقرير"
                    className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {reportContent}

                {reportPrintBlocked && (
                  <div className="mx-4 mb-3 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    نافذة المعاينة الحالية تمنع الطباعة المباشرة من المتصفح. افتح التطبيق في تبويب متصفح مستقل لتفعيل الطابعة.
                  </div>
                )}

                <div className="p-4 border-t border-[#E2E8F0] bg-slate-50 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setReportPrintBlocked(false);
                      triggerNativePrintWithDetection(() => setReportPrintBlocked(true));
                    }}
                    className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-sm font-semibold flex items-center gap-2 touch-press"
                  >
                    <Printer className="w-4 h-4" />
                    <span>طباعة التقرير</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportModal(null)}
                    className="flex-1 min-h-[44px] rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
            {reportPortalEl && createPortal(reportContent, reportPortalEl)}
          </>
        );
      })()}

      {cashOutPinPending && (
        <AdminPinModal
          actor={profile}
          title="موافقة المدير على السحب النثري"
          description={`المبلغ المطلوب (${formatMoney(cashOutPinPending.amount, currency)}) يتجاوز الحد المسموح للكاشير (${formatMoney(maxCashOutAmount, currency)}). أدخل رمز مرور المدير للاعتماد.`}
          actionType="cash_out_override"
          meta={{
            amount: cashOutPinPending.amount,
            reason: cashOutPinPending.reason,
            cashier_limit: maxCashOutAmount,
          }}
          onCancel={() => setCashOutPinPending(null)}
          onApproved={async (approvedBy) => {
            const pending = cashOutPinPending;
            setCashOutPinPending(null);
            await executeCashOut(pending.amount, pending.reason, approvedBy);
          }}
        />
      )}
    </div>
  );
};
