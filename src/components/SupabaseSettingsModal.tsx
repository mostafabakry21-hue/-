import React, { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  exportSignedWorkspaceBackup,
  importVerifiedWorkspaceBackup,
  updateAdminOverridePin,
  updateOwnPasswordLocal,
  verifyAdminAccountPassword,
} from '../lib/offlineDb';
import { sanitizeText } from '../lib/security';
import {
  POS_SETTINGS_SQL,
  saveStoreSettingsToSupabase,
  type ResolvedStoreSettings,
} from '../lib/storeSettings';
import {
  clearLocalSupabaseConfig,
  getStoredConfig,
  saveLocalSupabaseConfig,
  SUPABASE_URL,
  testSupabaseConnection,
} from '../lib/supabase';
import { cleanSupabaseUrl } from '../lib/supabaseClient';
import { upsertSupabasePosUser } from '../lib/supabaseAccounts';
import { extractRawErrorMessage, type ConnectionMode, type PosProfile } from '../types/pos';

interface SupabaseSettingsModalProps {
  isStandalone?: boolean;
  supabase?: SupabaseClient | null;
  connectionMode?: ConnectionMode;
  profile?: PosProfile | null;
  storeSettings?: ResolvedStoreSettings;
  onClose?: () => void;
  onSaved: (nextStoreSettings?: ResolvedStoreSettings) => void;
  onBackupRestored?: () => Promise<void> | void;
}

export const SupabaseSettingsModal: React.FC<SupabaseSettingsModalProps> = ({
  isStandalone = false,
  supabase = null,
  connectionMode = 'cloud',
  profile = null,
  storeSettings,
  onClose,
  onSaved,
  onBackupRestored,
}) => {
  const current = getStoredConfig();
  const isAdmin = Boolean(profile && profile.role === 'admin' && profile.is_active);
  const canEditStoreSettings = !profile || isAdmin;

  const [url, setUrl] = useState(current.url || SUPABASE_URL);
  const [key, setKey] = useState(current.key);
  const [storeName, setStoreName] = useState(storeSettings?.storeName || current.storeName);
  const [currency, setCurrency] = useState(storeSettings?.currency || current.currency);
  const [taxEnabled, setTaxEnabled] = useState<boolean>(
    Boolean(storeSettings?.taxEnabled ?? current.taxEnabled)
  );
  const [taxRate, setTaxRate] = useState(String(storeSettings?.taxRate ?? current.taxRate ?? 0));
  const [taxInclusive, setTaxInclusive] = useState<boolean>(
    Boolean(storeSettings?.taxInclusive ?? current.taxInclusive)
  );
  const [receiptFooter, setReceiptFooter] = useState(
    storeSettings?.receiptFooter || current.receiptFooter
  );
  const [maxDiscountPct, setMaxDiscountPct] = useState(
    String(storeSettings?.maxCashierDiscountPercent ?? current.maxCashierDiscountPercent)
  );
  const [maxCashOut, setMaxCashOut] = useState(
    String(storeSettings?.maxCashOutAmount ?? current.maxCashOutAmount)
  );
  const [showKey, setShowKey] = useState(false);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showSqlHelp, setShowSqlHelp] = useState(Boolean(storeSettings?.tableMissing));
  const [copiedSql, setCopiedSql] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [showPwdFields, setShowPwdFields] = useState(false);
  const [updatingPwd, setUpdatingPwd] = useState(false);
  const [newAdminPin, setNewAdminPin] = useState('');
  const [updatingPin, setUpdatingPin] = useState(false);

  // Sensitive cloud credentials & security controls stay hidden until Admin enters their password
  const [sensitiveUnlocked, setSensitiveUnlocked] = useState(false);
  const [vaultPassword, setVaultPassword] = useState('');
  const [showVaultPassword, setShowVaultPassword] = useState(false);
  const [unlockingVault, setUnlockingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const copiedTimerRef = useRef<number | null>(null);
  const revokeTimerRef = useRef<number | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const backdropPointerDownRef = useRef(false);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (revokeTimerRef.current !== null) window.clearTimeout(revokeTimerRef.current);
    };
  }, []);

  const handleTest = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const cleaned = cleanSupabaseUrl(url);
      if (!cleaned) {
        setErrorMsg('رابط المشروع يجب أن يبدأ بـ https:// بدون أقواس.');
        return;
      }
      if (!key.trim()) {
        setErrorMsg('يرجى إدخال مفتاح Supabase (Anon Key) أولاً.');
        return;
      }
      setTesting(true);
      await testSupabaseConnection(key, cleaned);
      setSuccessMsg('تم الاتصال بخادم Supabase بنجاح.');
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(POS_SETTINGS_SQL);
      setCopiedSql(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedSql(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleExportBackup = async () => {
    if (!profile || !isAdmin || backupBusy) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBackupBusy(true);
    try {
      const envelope = await exportSignedWorkspaceBackup(profile);
      const jsonString = JSON.stringify(envelope, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8;' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `kashi-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (revokeTimerRef.current !== null) window.clearTimeout(revokeTimerRef.current);
      revokeTimerRef.current = window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
      setSuccessMsg('تم تصدير النسخة الاحتياطية الموقّعة ببصمة التحقق SHA-256 بنجاح.');
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !profile || !isAdmin || backupBusy) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setBackupBusy(true);
    try {
      const rawText = await file.text();
      const res = await importVerifiedWorkspaceBackup(rawText, profile);
      if (onBackupRestored) {
        await onBackupRestored();
      }
      setSuccessMsg(
        `تمت استعادة النسخة الاحتياطية بنجاح بعد التحقق من السلامة (${res.productsCount} منتج، ${res.invoicesCount} فاتورة).`
      );
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleChangeOwnPassword = async () => {
    if (!profile || !isAdmin || updatingPwd) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!newPwd || newPwd.length < 6) {
      setErrorMsg('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
      return;
    }
    setUpdatingPwd(true);
    try {
      const nextHash = await updateOwnPasswordLocal(profile, currentPwd, newPwd);
      let syncedToCloud = false;
      if (connectionMode === 'cloud' && supabase) {
        const res = await upsertSupabasePosUser(supabase, {
          id: profile.id,
          username: profile.username || 'mostafa 1234',
          email: profile.email || null,
          password_hash: nextHash,
          role: profile.role,
          full_name: profile.full_name,
          is_active: profile.is_active,
        });
        syncedToCloud = res.saved;
      }
      setCurrentPwd('');
      setNewPwd('');
      setShowPwdFields(false);
      setSuccessMsg(
        syncedToCloud
          ? 'تم تحديث كلمة مرور المدير ومزامنتها سحابياً بتشفير SHA-256 بنجاح.'
          : 'تم تحديث كلمة مرور المدير محلياً بتشفير SHA-256 بنجاح.'
      );
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setUpdatingPwd(false);
    }
  };

  const handleUpdateAdminPin = async () => {
    if (!profile || !isAdmin || updatingPin) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    const trimmed = newAdminPin.trim();
    if (trimmed.length < 4 || trimmed.length > 24) {
      setErrorMsg('رمز مرور المدير (Admin PIN) يجب أن يكون بين 4 و24 رمزاً.');
      return;
    }
    setUpdatingPin(true);
    try {
      await updateAdminOverridePin(profile, trimmed);
      setNewAdminPin('');
      setSuccessMsg('تم تحديث رمز مرور المدير (Admin PIN) وتشفيره بنجاح.');
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setUpdatingPin(false);
    }
  };

  const handleUnlockSensitiveVault = async () => {
    if (!isAdmin || !profile || unlockingVault) return;
    setVaultError(null);
    if (!vaultPassword) {
      setVaultError('يرجى إدخال كلمة مرور المدير أولاً.');
      return;
    }
    setUnlockingVault(true);
    try {
      const ok = await verifyAdminAccountPassword(vaultPassword, profile, supabase);
      if (!ok) {
        setVaultError('كلمة مرور المدير غير صحيحة.');
        return;
      }
      setSensitiveUnlocked(true);
      setVaultPassword('');
      setVaultError(null);
    } catch (err) {
      setVaultError(extractRawErrorMessage(err));
    } finally {
      setUnlockingVault(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      const cleanedUrl = cleanSupabaseUrl(url) || SUPABASE_URL;
      const safeStoreName = sanitizeText(storeName, 80) || 'كاشي KASHI POS';
      const safeCurrency = sanitizeText(currency, 16) || 'ر.س';
      const safeFooter =
        sanitizeText(receiptFooter, 160) || 'شكراً لتسوقكم معنا — نتطلع لخدمتكم مجدداً';
      const parsedTax = Number.parseFloat(taxRate);
      const rawTax =
        Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 100
          ? Number(parsedTax.toFixed(2))
          : 0;
      const safeTax = taxEnabled ? rawTax : 0;
      const safeTaxInclusive = taxEnabled ? Boolean(taxInclusive) : false;
      const parsedMaxDiscount = Number.parseFloat(maxDiscountPct);
      const safeMaxDiscount =
        Number.isFinite(parsedMaxDiscount) && parsedMaxDiscount >= 0 && parsedMaxDiscount <= 100
          ? Number(parsedMaxDiscount.toFixed(2))
          : 10;
      const parsedMaxCashOut = Number.parseFloat(maxCashOut);
      const safeMaxCashOut =
        Number.isFinite(parsedMaxCashOut) && parsedMaxCashOut >= 0
          ? Number(parsedMaxCashOut.toFixed(2))
          : 200;

      setStoreName(safeStoreName);
      setCurrency(safeCurrency);
      setReceiptFooter(safeFooter);
      setTaxRate(String(safeTax));
      setTaxInclusive(safeTaxInclusive);
      setMaxDiscountPct(String(safeMaxDiscount));
      setMaxCashOut(String(safeMaxCashOut));

      saveLocalSupabaseConfig({
        url: cleanedUrl,
        key,
        storeName: safeStoreName,
        currency: safeCurrency,
        taxEnabled,
        taxRate: safeTax,
        taxInclusive: safeTaxInclusive,
        receiptFooter: safeFooter,
        maxCashierDiscountPercent: safeMaxDiscount,
        maxCashOutAmount: safeMaxCashOut,
      });

      const saved = await saveStoreSettingsToSupabase(
        connectionMode === 'cloud' ? supabase : null,
        profile?.id || 'local-admin',
        safeStoreName,
        safeCurrency,
        safeTax,
        safeFooter,
        safeMaxDiscount,
        safeMaxCashOut,
        taxEnabled,
        safeTaxInclusive
      );

      if (saved.tableMissing) {
        setShowSqlHelp(true);
        setSuccessMsg('تم حفظ الإعدادات محلياً؛ يمكنك إنشاء جدول pos_settings لمزامنتها سحابياً.');
      } else if (connectionMode === 'cloud' && supabase && profile && isAdmin) {
        setSuccessMsg('تم حفظ إعدادات المتجر والضريبة وصلاحيات الكاشير في السحابة ومحلياً بنجاح.');
      } else {
        setSuccessMsg('تم حفظ إعدادات المتجر وصلاحيات الكاشير محلياً بنجاح.');
      }

      onSaved(saved);
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetLocal = () => {
    clearLocalSupabaseConfig();
    const next = getStoredConfig();
    setUrl(next.url);
    setKey(next.key);
    setSuccessMsg('تمت استعادة رابط ومفتاح المشروع الافتراضيين.');
    setErrorMsg(null);
  };

  const cardContent = (
    <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-7 shadow-sm animate-pos-view">
      <div className="flex items-start justify-between gap-4 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              إعدادات المتجر والربط السحابي
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              إعدادات نقاط البيع، الضريبة، وتفاصيل الاتصال مع Supabase
            </p>
          </div>
        </div>
        {!isStandalone && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الإعدادات"
            className="min-h-[44px] min-w-[44px] rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center touch-press"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {storeSettings && (
        <div className="mb-4 p-3 rounded-xl bg-slate-50 border border-[#E2E8F0] text-xs text-slate-600 flex items-start gap-2">
          <Info className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          <span>
            {storeSettings.source === 'supabase'
              ? 'إعدادات المتجر مقروءة ومحفوظة مركزياً في Supabase مع نسخة محلية.'
              : 'إعدادات المتجر محفوظة محلياً وجاهزة للعمل أوفلاين.'}
          </span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">
              إعدادات المتجر والفواتير والضريبة
            </span>
            {profile && !isAdmin && (
              <span className="text-[11px] text-slate-500">
                للقراءة فقط (للمدير التعديل)
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="store-name" className="block text-xs font-medium text-slate-700 mb-1">
                اسم المتجر
              </label>
              <input
                id="store-name"
                type="text"
                disabled={!canEditStoreSettings}
                placeholder="كاشي KASHI POS"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
              />
            </div>
            <div>
              <label htmlFor="store-currency" className="block text-xs font-medium text-slate-700 mb-1">
                العملة
              </label>
              <input
                id="store-currency"
                type="text"
                disabled={!canEditStoreSettings}
                placeholder="ر.س"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
              />
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-xs font-bold text-slate-800">
                  تفعيل ضريبة القيمة المضافة (VAT)
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {taxEnabled
                    ? 'تُطبق الضريبة على الفواتير وفق النسبة ونمط الاحتساب المحدد'
                    : 'معطلة (0% — لا تُحتسب ضريبة ولا يظهر سطر الضريبة في الإيصال)'}
                </div>
              </div>
              <input
                id="store-tax-enabled"
                type="checkbox"
                disabled={!canEditStoreSettings}
                checked={taxEnabled}
                onChange={(e) => {
                  const next = e.target.checked;
                  setTaxEnabled(next);
                  if (!next) {
                    setTaxRate('0');
                    setTaxInclusive(false);
                  }
                }}
                className="w-5 h-5 accent-emerald-700 rounded cursor-pointer disabled:opacity-50 shrink-0"
              />
            </label>

            {taxEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-200/80">
                <div>
                  <label htmlFor="store-tax" className="block text-xs font-medium text-slate-700 mb-1">
                    نسبة الضريبة (%)
                  </label>
                  <input
                    id="store-tax"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    max="100"
                    step="0.5"
                    disabled={!canEditStoreSettings}
                    value={taxRate}
                    onChange={(e) => setTaxRate(e.target.value)}
                    className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
                <div className="sm:col-span-2">
                  <span className="block text-xs font-medium text-slate-700 mb-1">
                    طريقة احتساب الضريبة
                  </span>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-200/70 rounded-xl min-h-[42px]">
                    <button
                      type="button"
                      disabled={!canEditStoreSettings}
                      onClick={() => setTaxInclusive(false)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors disabled:opacity-50 ${
                        !taxInclusive
                          ? 'bg-white text-emerald-800 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      تُضاف على الفاتورة
                    </button>
                    <button
                      type="button"
                      disabled={!canEditStoreSettings}
                      onClick={() => setTaxInclusive(true)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors disabled:opacity-50 ${
                        taxInclusive
                          ? 'bg-white text-emerald-800 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      الأسعار شاملة الضريبة
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="store-footer" className="block text-xs font-medium text-slate-700 mb-1">
              عبارة تذييل الإيصال
            </label>
            <input
              id="store-footer"
              type="text"
              disabled={!canEditStoreSettings}
              value={receiptFooter}
              onChange={(e) => setReceiptFooter(e.target.value)}
              className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label htmlFor="store-max-disc" className="block text-xs font-medium text-slate-700 mb-1">
                الحد الأقصى لخصم الكاشير (%)
              </label>
              <input
                id="store-max-disc"
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="1"
                disabled={!canEditStoreSettings}
                value={maxDiscountPct}
                onChange={(e) => setMaxDiscountPct(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
              />
              <span className="block text-[11px] text-slate-500 mt-1">
                ما يتجاوز هذا الحد يتطلب رمز مرور المدير (Admin PIN)
              </span>
            </div>
            <div>
              <label htmlFor="store-max-cout" className="block text-xs font-medium text-slate-700 mb-1">
                الحد الأقصى للمصروف النثري ({currency || 'ر.س'})
              </label>
              <input
                id="store-max-cout"
                type="number"
                inputMode="decimal"
                min="0"
                step="10"
                disabled={!canEditStoreSettings}
                value={maxCashOut}
                onChange={(e) => setMaxCashOut(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white disabled:bg-slate-100 text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
              />
              <span className="block text-[11px] text-slate-500 mt-1">
                الحد المسموح للكاشير بسحبه من الدرج بدون موافقة المدير
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2">
          <button
            type="submit"
            disabled={saving}
            className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 touch-press whitespace-nowrap"
          >
            {saving ? 'جاري الحفظ...' : 'حفظ إعدادات المتجر'}
          </button>
        </div>
      </form>

      {errorMsg && (
        <div
          role="alert"
          dir="auto"
          className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm leading-relaxed break-words select-text"
        >
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {isAdmin && profile && !sensitiveUnlocked && (
        <div className="mt-5 p-4 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs sm:text-sm font-bold text-slate-900">
                بيانات الربط السحابي وأمان المدير (مخفية للحماية)
              </div>
              <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                روابط قاعدة البيانات، مفاتيح الربط، تغيير كلمات المرور والنسخ الاحتياطي مخفية تماماً ولا تظهر إلا للمدير بعد إدخال كلمة مرور المدير.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <input
                type={showVaultPassword ? 'text' : 'password'}
                dir="ltr"
                autoComplete="current-password"
                placeholder="أدخل كلمة مرور المدير للعرض"
                value={vaultPassword}
                onChange={(e) => {
                  setVaultError(null);
                  setVaultPassword(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleUnlockSensitiveVault();
                  }
                }}
                className="w-full min-h-[42px] pl-10 pr-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-emerald-700"
              />
              <button
                type="button"
                onClick={() => setShowVaultPassword((v) => !v)}
                aria-label={showVaultPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
              >
                {showVaultPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              type="button"
              onClick={handleUnlockSensitiveVault}
              disabled={unlockingVault || !vaultPassword}
              className="min-h-[42px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 touch-press whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{unlockingVault ? 'جاري التحقق...' : 'فتح الإعدادات الحساسة'}</span>
            </button>
          </div>

          {vaultError && (
            <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
              {vaultError}
            </div>
          )}
        </div>
      )}

      {isAdmin && profile && sensitiveUnlocked && (
        <div className="mt-5 space-y-4">
          <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>تم التحقق — وضع عرض الإعدادات الحساسة للمدير</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSensitiveUnlocked(false);
                setShowKey(false);
                setShowPwdFields(false);
                setCurrentPwd('');
                setNewPwd('');
                setNewAdminPin('');
              }}
              className="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 text-[11px] font-semibold hover:bg-emerald-100 touch-press shrink-0"
            >
              إخفاء وقفل القسم
            </button>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
            <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Database className="w-4 h-4 text-emerald-700" />
              <span>بيانات الربط السحابي (Supabase — للمدير فقط)</span>
            </div>

            <div>
              <label htmlFor="sb-url" className="block text-xs font-medium text-slate-700 mb-1">
                Supabase Project URL
              </label>
              <input
                id="sb-url"
                type="url"
                dir="ltr"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs sm:text-sm font-mono-num focus:outline-none focus:border-emerald-700"
              />
            </div>

            <div>
              <label htmlFor="sb-key" className="block text-xs font-medium text-slate-700 mb-1">
                Supabase Anon Key
              </label>
              <div className="relative">
                <input
                  id="sb-key"
                  type={showKey ? 'text' : 'password'}
                  dir="ltr"
                  placeholder="أدخل مفتاح الربط السحابي"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  className="w-full min-h-[42px] pl-12 pr-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs sm:text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? 'إخفاء المفتاح' : 'إظهار المفتاح'}
                  className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleTest}
                disabled={testing}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-medium text-xs flex items-center justify-center gap-1.5 disabled:opacity-60 touch-press"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                <span>اختبار الاتصال</span>
              </button>
              <button
                type="button"
                onClick={handleResetLocal}
                className="min-h-[40px] px-3.5 rounded-xl border border-[#E2E8F0] bg-white text-slate-600 hover:text-red-700 hover:border-red-200 hover:bg-red-50 text-xs font-medium flex items-center gap-1.5 touch-press"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>استعادة الربط الافتراضي</span>
              </button>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <KeyRound className="w-4 h-4 text-emerald-700" />
                <span>أمان المدير: كلمة المرور ورمز الاعتماد (Admin PIN)</span>
              </div>
              <button
                type="button"
                onClick={() => setShowPwdFields((v) => !v)}
                className="text-[11px] font-semibold text-emerald-800 hover:underline"
              >
                {showPwdFields ? 'إخفاء' : 'إظهار الحقول'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type={showPwdFields ? 'text' : 'password'}
                dir="ltr"
                placeholder="كلمة المرور الحالية"
                value={currentPwd}
                onChange={(e) => setCurrentPwd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleChangeOwnPassword();
                  }
                }}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-emerald-700"
              />
              <input
                type={showPwdFields ? 'text' : 'password'}
                dir="ltr"
                placeholder="كلمة المرور الجديدة (6+ أحرف)"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleChangeOwnPassword();
                  }
                }}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs focus:outline-none focus:border-emerald-700"
              />
            </div>
            <button
              type="button"
              onClick={handleChangeOwnPassword}
              disabled={updatingPwd || !newPwd}
              className="w-full sm:w-auto min-h-[40px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50 touch-press"
            >
              {updatingPwd ? 'جاري التحديث...' : 'تحديث كلمة مرور المدير الآن'}
            </button>

            <div className="pt-2.5 border-t border-slate-200/80 space-y-2">
              <div className="text-[11px] font-semibold text-slate-700">
                رمز مرور المدير الفوري (Admin PIN) للموافقات السريعة
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type={showPwdFields ? 'text' : 'password'}
                  dir="ltr"
                  placeholder="رمز PIN جديد (4+ أرقام أو حروف)"
                  value={newAdminPin}
                  onChange={(e) => setNewAdminPin(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleUpdateAdminPin();
                    }
                  }}
                  className="flex-1 min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs font-mono-num focus:outline-none focus:border-emerald-700"
                />
                <button
                  type="button"
                  onClick={handleUpdateAdminPin}
                  disabled={updatingPin || newAdminPin.trim().length < 4}
                  className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-xs font-semibold disabled:opacity-50 touch-press whitespace-nowrap"
                >
                  {updatingPin ? 'جاري التحديث...' : 'تغيير Admin PIN'}
                </button>
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>النسخ الاحتياطي والاستعادة المنظمة (JSON + SHA-256)</span>
              </div>
              <span className="text-[11px] text-slate-500">للمدير فقط</span>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              تصدير بيانات المتجر مع بصمة تحقق رقمية، والتحقق من سلامة البنية قبل أي استعادة لمنع تلف البيانات.
            </p>
            <input
              ref={backupFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportBackupFile}
              className="hidden"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleExportBackup}
                disabled={backupBusy}
                className="min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 touch-press"
              >
                <Download className="w-4 h-4 text-emerald-700" />
                <span>تصدير نسخة احتياطية</span>
              </button>
              <button
                type="button"
                onClick={() => backupFileInputRef.current?.click()}
                disabled={backupBusy}
                className="min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 touch-press"
              >
                <Upload className="w-4 h-4 text-slate-700" />
                <span>استعادة من ملف JSON</span>
              </button>
            </div>
          </div>

          {showSqlHelp && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-amber-900 font-medium">
                <span>لإنشاء جدول إعدادات المتجر (pos_settings) في Supabase:</span>
                <button
                  type="button"
                  onClick={handleCopySql}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 text-[11px] font-semibold shrink-0"
                >
                  {copiedSql ? (
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedSql ? 'تم النسخ' : 'نسخ SQL'}</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="text-[11px] font-mono-num bg-white border border-amber-200 rounded-lg p-2.5 overflow-x-auto text-slate-700 max-h-32"
              >
                {POS_SETTINGS_SQL}
              </pre>
            </div>
          )}
        </div>
      )}

      {!isStandalone && onClose && (
        <div className="mt-4 pt-3 border-t border-slate-100 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto min-h-[42px] px-5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold touch-press"
          >
            العودة للنظام
          </button>
        </div>
      )}
    </div>
  );

  if (isStandalone) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-4">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-bold text-slate-900">
            {storeName || 'كاشي KASHI POS'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">نظام نقاط البيع المتكامل</p>
        </div>
        {cardContent}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-stretch sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropPointerDownRef.current && e.target === e.currentTarget && onClose) {
          onClose();
        }
        backdropPointerDownRef.current = false;
      }}
    >
      <div
        className="w-full h-[100dvh] sm:h-auto sm:max-w-lg sm:max-h-[92vh] overflow-y-auto rounded-none sm:rounded-2xl bg-white"
        onClick={(e) => e.stopPropagation()}
      >
        {cardContent}
      </div>
    </div>
  );
};
