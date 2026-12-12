import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Archive,
  Check,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  Database,
  Eye,
  EyeOff,
  Keyboard,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Store,
} from 'lucide-react';
import {
  authenticateOfflineWithPassword,
  getLoginSystemStatus,
  hasLocalPasswordAccount,
  type LoginSystemStatusSummary,
} from '../lib/offlineDb';
import {
  readSafeStorageJSON,
  safeLocalStorageSet,
  sanitizeEmail,
} from '../lib/security';
import { getStoredConfig } from '../lib/supabase';
import {
  ensureSupabaseDefaultUsers,
  signInWithSupabasePosUsers,
} from '../lib/supabaseAccounts';
import { pingSupabaseCloud } from '../lib/supabaseClient';
import {
  formatDateTime,
  isNetworkError,
  ROLE_LABELS,
  type PosProfile,
} from '../types/pos';

const APP_VERSION = '2.4.0';
const RATE_LIMIT_STORAGE_KEY = 'kashi_login_rate_limit_v1';
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 30_000;
const UNIFIED_AUTH_ERROR = 'اسم المستخدم أو كلمة المرور غير صحيحة';

interface RateLimitState {
  failedAttempts: number;
  lockUntil: number | null;
}

function readRateLimitState(): RateLimitState {
  const parsed = readSafeStorageJSON<RateLimitState>(
    RATE_LIMIT_STORAGE_KEY,
    { failedAttempts: 0, lockUntil: null },
    (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const obj = raw as Partial<RateLimitState>;
      const lockUntil = typeof obj.lockUntil === 'number' && Number.isFinite(obj.lockUntil)
        ? obj.lockUntil
        : null;
      if (lockUntil && lockUntil <= Date.now()) {
        return { failedAttempts: 0, lockUntil: null };
      }
      return {
        failedAttempts:
          typeof obj.failedAttempts === 'number' && obj.failedAttempts >= 0
            ? Math.floor(obj.failedAttempts)
            : 0,
        lockUntil,
      };
    },
    true
  );

  if (parsed.lockUntil && parsed.lockUntil <= Date.now()) {
    const reset = { failedAttempts: 0, lockUntil: null };
    safeLocalStorageSet(RATE_LIMIT_STORAGE_KEY, JSON.stringify(reset));
    return reset;
  }
  return parsed;
}

function writeRateLimitState(next: RateLimitState): void {
  safeLocalStorageSet(RATE_LIMIT_STORAGE_KEY, JSON.stringify(next));
}

interface LoginScreenProps {
  supabase: SupabaseClient;
  storeNameOverride?: string;
  onLoginSuccess: (signedInUser: User | null) => void;
  onCloudPosUserSuccess: (profile: PosProfile) => void;
  onOfflinePasswordSuccess: (profile: PosProfile, reason?: string) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  supabase,
  storeNameOverride,
  onLoginSuccess,
  onCloudPosUserSuccess,
  onOfflinePasswordSuccess,
}) => {
  const storedConfig = getStoredConfig();
  const displayStoreName = (storeNameOverride || storedConfig.storeName || 'كاشي KASHI POS').trim();
  const { url, key } = storedConfig;

  // Credentials start strictly empty — no prefilled accounts or exposed hints
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cloudStatus, setCloudStatus] = useState<'checking' | 'online' | 'offline'>('checking');

  // Persistent Brute-Force Rate Limiter (5 consecutive failures -> 30s lockout)
  const [rateLimit, setRateLimit] = useState<RateLimitState>(() => readRateLimitState());
  const [remainingLockSec, setRemainingLockSec] = useState<number>(() => {
    const initial = readRateLimitState();
    return initial.lockUntil && initial.lockUntil > Date.now()
      ? Math.ceil((initial.lockUntil - Date.now()) / 1000)
      : 0;
  });

  // Live Arabic Clock
  const [now, setNow] = useState<Date>(() => new Date());

  // Real System Status (IndexedDB, Open Shift, Last Backup)
  const [sysStatus, setSysStatus] = useState<LoginSystemStatusSummary>({
    storageHealthy: true,
    openShift: null,
    lastBackupAt: null,
  });

  const identifierInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkCloud = useCallback(async () => {
    if (!mountedRef.current) return;
    setCloudStatus('checking');
    const res = await pingSupabaseCloud(url, key, 6000);
    if (mountedRef.current) {
      setCloudStatus(res.reachable ? 'online' : 'offline');
    }
    if (res.reachable) {
      void ensureSupabaseDefaultUsers(supabase);
    }
  }, [url, key, supabase]);

  // Live clock tick every second
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Countdown tick while rate-limit lockout is active
  useEffect(() => {
    if (!rateLimit.lockUntil) {
      setRemainingLockSec(0);
      return;
    }

    const updateRemaining = () => {
      const lockTarget = rateLimit.lockUntil;
      if (!lockTarget || lockTarget <= Date.now()) {
        const cleared: RateLimitState = { failedAttempts: 0, lockUntil: null };
        setRateLimit(cleared);
        writeRateLimitState(cleared);
        setRemainingLockSec(0);
        setErrorMsg(null);
        return;
      }
      setRemainingLockSec(Math.ceil((lockTarget - Date.now()) / 1000));
    };

    updateRemaining();
    const timer = window.setInterval(updateRemaining, 250);
    return () => window.clearInterval(timer);
  }, [rateLimit.lockUntil]);

  // Load real local status + cloud check
  useEffect(() => {
    let active = true;
    checkCloud();
    getLoginSystemStatus()
      .then((status) => {
        if (active) setSysStatus(status);
      })
      .catch(() => undefined);

    const handleOnline = () => checkCloud();
    const handleOffline = () => {
      if (active) setCloudStatus('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [checkCloud]);

  // Immediate auto-focus on identifier input on mount
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      identifierInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const recordFailedAttempt = (): boolean => {
    const current = readRateLimitState();
    const nextCount = current.failedAttempts + 1;
    if (nextCount >= MAX_FAILED_ATTEMPTS) {
      const nextState: RateLimitState = {
        failedAttempts: nextCount,
        lockUntil: Date.now() + LOCKOUT_DURATION_MS,
      };
      setRateLimit(nextState);
      writeRateLimitState(nextState);
      setRemainingLockSec(30);
      return true;
    }
    const nextState: RateLimitState = {
      failedAttempts: nextCount,
      lockUntil: null,
    };
    setRateLimit(nextState);
    writeRateLimitState(nextState);
    return false;
  };

  const resetRateLimit = () => {
    const clean: RateLimitState = { failedAttempts: 0, lockUntil: null };
    setRateLimit(clean);
    writeRateLimitState(clean);
    setRemainingLockSec(0);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const latestLimit = readRateLimitState();
    if (latestLimit.lockUntil && latestLimit.lockUntil > Date.now()) {
      setRateLimit(latestLimit);
      setRemainingLockSec(Math.ceil((latestLimit.lockUntil - Date.now()) / 1000));
      setErrorMsg(UNIFIED_AUTH_ERROR);
      return;
    }

    setErrorMsg(null);
    // Preserve internal spaces (e.g. "mostafa 1234"); trim only outer whitespace
    const normalizedIdentifier = identifier.replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '').trim();
    const hasEmailSyntax = normalizedIdentifier.includes('@');
    const cleanEmail = hasEmailSyntax ? sanitizeEmail(normalizedIdentifier) : '';

    if (!normalizedIdentifier || !password) {
      setErrorMsg('يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور.');
      return;
    }

    setLoading(true);
    try {
      // 1. If device appears online, authenticate directly against Supabase pos_users first (auto-seeding defaults if missing)
      if (cloudStatus !== 'offline') {
        const cloudRes = await signInWithSupabasePosUsers(
          supabase,
          normalizedIdentifier,
          password
        );

        if (cloudRes.status === 'authenticated') {
          resetRateLimit();
          onCloudPosUserSuccess(cloudRes.profile);
          return;
        }

        if (cloudRes.status === 'invalid_credentials') {
          // Also check Supabase Auth if identifier is an external email account
          if (hasEmailSyntax && !cleanEmail.endsWith('@kashi.local')) {
            const { data, error } = await supabase.auth.signInWithPassword({
              email: cleanEmail,
              password,
            });
            if (!error && data.user) {
              resetRateLimit();
              onLoginSuccess(data.user);
              return;
            }
          }
          recordFailedAttempt();
          setErrorMsg(UNIFIED_AUTH_ERROR);
          return;
        }

        // cloudRes.status === 'unavailable' (network unreachable or pos_users table not created yet) -> fall through to local mirror
      }

      // 2. Local mirror authentication (IndexedDB / LocalStorage SHA-256) when offline or cloud unavailable
      const hasLocal = await hasLocalPasswordAccount(normalizedIdentifier);
      if (hasLocal) {
        const verifiedProfile = await authenticateOfflineWithPassword(
          normalizedIdentifier,
          password
        );
        resetRateLimit();
        onOfflinePasswordSuccess(
          verifiedProfile,
          'وضع محلي / بانتظار المزامنة — تم التحقق من السجل المحلي بنجاح.'
        );
        return;
      }

      // 3. Last-resort Supabase Auth check for online external email accounts
      if (hasEmailSyntax && !cleanEmail.endsWith('@kashi.local')) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (!error && data.user) {
          resetRateLimit();
          onLoginSuccess(data.user);
          return;
        }
      }

      recordFailedAttempt();
      setErrorMsg(UNIFIED_AUTH_ERROR);
    } catch (err) {
      if (isNetworkError(err)) {
        try {
          const hasLocal = await hasLocalPasswordAccount(normalizedIdentifier);
          if (hasLocal) {
            const verifiedProfile = await authenticateOfflineWithPassword(
              normalizedIdentifier,
              password
            );
            resetRateLimit();
            onOfflinePasswordSuccess(
              verifiedProfile,
              'وضع محلي / بانتظار المزامنة — تعذر الاتصال بالشبكة وتم التحقق محلياً بنجاح.'
            );
            return;
          }
        } catch {
          // fall through to unified error + rate limit
        }
      }
      recordFailedAttempt();
      setErrorMsg(UNIFIED_AUTH_ERROR);
    } finally {
      setLoading(false);
    }
  };

  const formattedTime = now.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  const formattedArabicDate = now.toLocaleDateString('ar-SA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const isLocked = remainingLockSec > 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900">
      {/* Split-Screen Main Container (Right in RTL = Col 1, Left in RTL = Col 2) */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* RIGHT SIDE (RTL Col 1): Clean Secure Login Workspace */}
        <section className="lg:col-span-7 flex flex-col justify-between p-4 sm:p-6 lg:p-10 bg-[#F8FAFC]">
          {/* Corner Utility Bar (Cloud Status) */}
          <div className="w-full max-w-[460px] mx-auto flex items-center justify-between gap-2 pb-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={checkCloud}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                title="فحص حالة الاتصال بالسحابة"
              >
                {cloudStatus === 'online' ? (
                  <>
                    <Cloud className="w-4 h-4 text-emerald-700" />
                    <span className="text-emerald-800">متصل سحابياً</span>
                  </>
                ) : cloudStatus === 'offline' ? (
                  <>
                    <CloudOff className="w-4 h-4 text-amber-600" />
                    <span className="text-amber-800">وضع محلي</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 text-slate-500 animate-spin" />
                    <span className="text-slate-600">جاري الفحص...</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Centered Clean White Card */}
          <div className="w-full max-w-[440px] mx-auto my-auto">
            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-8 shadow-sm animate-pos-view space-y-6">
              {/* Mobile Brand Summary */}
              <div className="flex items-center justify-between gap-3 pb-1 lg:hidden">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#064E3B] to-[#0F766E] text-white flex items-center justify-center shrink-0">
                    <Store className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 truncate">
                      {displayStoreName}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      نظام نقاط البيع كاشي KASHI POS
                    </div>
                  </div>
                </div>
                <span className="text-xs font-mono-num text-slate-500 shrink-0" dir="ltr">
                  {formattedTime}
                </span>
              </div>

              <div className="space-y-1.5">
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  تسجيل الدخول للنظام
                </h1>
                <p className="text-xs sm:text-sm text-slate-500">
                  أدخل اسم المستخدم أو البريد الإلكتروني وكلمة المرور للمتابعة
                </p>
              </div>

              {/* Standard Secure Login Form Only */}
              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-identifier"
                    className="block text-xs sm:text-sm font-semibold text-slate-700 mb-1.5"
                  >
                    اسم المستخدم أو البريد الإلكتروني
                  </label>
                  <input
                    ref={identifierInputRef}
                    id="login-identifier"
                    type="text"
                    dir="ltr"
                    required
                    autoFocus
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={isLocked || loading}
                    autoComplete="username"
                    placeholder="اسم المستخدم أو البريد الإلكتروني"
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setIdentifier('');
                        setPassword('');
                        setErrorMsg(null);
                      }
                    }}
                    className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 disabled:opacity-60"
                  />
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-xs sm:text-sm font-semibold text-slate-700 mb-1.5"
                  >
                    كلمة المرور
                  </label>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      dir="ltr"
                      required
                      disabled={isLocked || loading}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      autoComplete="current-password"
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setPassword('');
                          setErrorMsg(null);
                        }
                      }}
                      className="w-full min-h-[48px] pl-12 pr-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {isLocked && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs leading-relaxed flex items-start gap-2.5"
                  >
                    <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      تم قفل محاولات الدخول مؤقتاً بعد 5 محاولات خاطئة متتالية. يرجى الانتظار{' '}
                      <strong className="font-mono-num">{remainingLockSec}</strong> ثانية قبل
                      المحاولة مجدداً.
                    </span>
                  </div>
                )}

                {errorMsg && !isLocked && (
                  <div
                    role="alert"
                    dir="auto"
                    className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs leading-relaxed break-words select-text"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || isLocked}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-55 touch-press shadow-xs"
                >
                  <LogIn className="w-4 h-4" />
                  <span>
                    {isLocked
                      ? `مقفل مؤقتاً (${remainingLockSec}ث)`
                      : loading
                        ? 'جاري التحقق والدخول...'
                        : 'تسجيل الدخول'}
                  </span>
                </button>
              </form>
            </div>
          </div>

            <div className="h-2 lg:h-4" aria-hidden="true" />
          </section>

          {/* LEFT SIDE (RTL Col 2): Emerald Identity & Live System Status Panel */}
          <aside className="lg:col-span-5 relative overflow-hidden bg-gradient-to-br from-[#064E3B] via-[#065F46] to-[#0F766E] text-white p-6 sm:p-8 lg:p-10 flex flex-col justify-between gap-8">
            {/* Subtle Modern Geometric Lattice Overlay */}
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 w-full h-full opacity-[0.07]"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <pattern id="kashi-geo-grid" width="56" height="56" patternUnits="userSpaceOnUse">
                  <path
                    d="M28 0L56 28L28 56L0 28Z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1"
                  />
                  <circle cx="28" cy="28" r="4" fill="none" stroke="currentColor" strokeWidth="1" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill="url(#kashi-geo-grid)" />
            </svg>

            {/* Soft Ambient Highlight */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-emerald-300/15 blur-3xl"
            />

            {/* Top Brand Identity */}
            <div className="relative z-10 space-y-5">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-md border border-white/20 flex items-center justify-center shrink-0">
                  <Store className="w-6 h-6 text-white" />
                </div>
                <div className="min-w-0">
                  <div className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
                    كاشي KASHI POS
                  </div>
                  <div className="text-xs sm:text-sm text-emerald-100/90 font-medium truncate">
                    {displayStoreName}
                  </div>
                </div>
              </div>

              {/* Live Clock & Arabic Date */}
              <div className="pt-2 space-y-1">
                <div
                  dir="ltr"
                  className="text-3xl sm:text-4xl font-extrabold font-mono-num tracking-tight text-white tabular-nums text-right"
                >
                  {formattedTime}
                </div>
                <div className="text-sm text-emerald-100/90 font-medium">{formattedArabicDate}</div>
              </div>
            </div>

            {/* Glassmorphism System Status Cards */}
            <div className="relative z-10 space-y-3">
              <div className="text-xs font-semibold text-emerald-100/80">
                مؤشرات جاهزية نقطة البيع
              </div>

              {/* Card 1: Local Storage & Encryption */}
              <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl p-4 flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                  <Database className="w-4 h-4 text-emerald-100" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-emerald-100/80">حالة التخزين المحلي والأمان</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    {sysStatus.storageHealthy
                      ? 'آمن ونشط · IndexedDB + SHA-256'
                      : 'يعمل بوضع الذاكرة الاحتياطية'}
                  </div>
                  <div className="text-[11px] text-emerald-100/75 mt-0.5">
                    {cloudStatus === 'online'
                      ? 'السحابة متاحة للمزامنة الفورية'
                      : 'حفظ محلي مستمر مع مزامنة تلقائية عند عودة الشبكة'}
                  </div>
                </div>
              </div>

              {/* Card 2: Current Shift Status */}
              <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl p-4 flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4 text-emerald-100" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-emerald-100/80">حالة الوردية الحالية</div>
                  {sysStatus.openShift ? (
                    <>
                      <div className="text-sm font-bold text-white mt-0.5 truncate">
                        مفتوحة · {sysStatus.openShift.cashierName}
                      </div>
                      <div className="text-[11px] text-emerald-100/75 font-mono-num mt-0.5">
                        بدأت في: {formatDateTime(sysStatus.openShift.openedAt)}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="text-sm font-bold text-white mt-0.5">مغلقة حالياً</div>
                      <div className="text-[11px] text-emerald-100/75 mt-0.5">
                        يمكن للكاشير فتح وردية جديدة بعد تسجيل الدخول
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Card 3: Last Backup Date */}
              <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl p-4 flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                  <Archive className="w-4 h-4 text-emerald-100" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-emerald-100/80">تاريخ آخر نسخة احتياطية</div>
                  <div className="text-sm font-bold text-white mt-0.5 font-mono-num">
                    {sysStatus.lastBackupAt
                      ? formatDateTime(sysStatus.lastBackupAt)
                      : 'لم يتم أخذ نسخة احتياطية بعد'}
                  </div>
                  <div className="text-[11px] text-emerald-100/75 mt-0.5">
                    نسخ JSON موقّعة رقمياً ببصمة سلامة SHA-256
                  </div>
                </div>
              </div>
            </div>
          </aside>
        </div>

        {/* Bottom Footer with Version & Quick Keyboard Shortcuts */}
        <footer className="border-t border-[#E2E8F0] bg-white/90 px-4 sm:px-8 py-3">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex items-center gap-2 font-medium">
              <span className="font-bold text-slate-700">كاشي KASHI POS</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num">الإصدار {APP_VERSION}</span>
            </div>

            <div className="flex items-center gap-2 flex-wrap justify-center">
              <Keyboard className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>
                <strong className="font-mono-num text-slate-700">Enter</strong>{' '}
                للدخول المباشر
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="font-mono-num text-slate-700">Esc</strong> لمسح
                الحقل
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="font-mono-num text-slate-700">/</strong> أو{' '}
                <strong className="font-mono-num text-slate-700">F2</strong> للبحث
                بالكاشير
              </span>
            </div>
          </div>
        </footer>
    </div>
  );
};

interface MissingProfileScreenProps {
  user: User;
  profile: PosProfile | null;
  profileError: string | null;
  onRetry: () => void;
  onSignOut: () => void;
}

export const MissingProfileScreen: React.FC<MissingProfileScreenProps> = ({
  user,
  profile,
  profileError,
  onRetry,
  onSignOut,
}) => {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(user.id);
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };

  const isInactive = profile && !profile.is_active;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-8 shadow-sm animate-pos-view">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
            {isInactive ? <ShieldAlert className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              {isInactive ? 'تم تعطيل هذا الحساب مؤقتاً' : 'الحساب غير مسجل في صلاحيات الكاشير'}
            </h1>
            <p className="text-sm text-slate-600 mt-1 leading-relaxed">
              {isInactive
                ? `حسابك (${profile.full_name} · ${ROLE_LABELS[profile.role]}) غير نشط حالياً. يرجى مراجعة مدير النظام لتفعيل الصلاحية.`
                : 'تم تسجيل الدخول بنجاح، ولكن لا يوجد سجل مرتبط بك في جدول pos_profiles بعد. أرسل المعرّف أدناه لمدير النظام لإضافتك وتحديد دورك.'}
            </p>
          </div>
        </div>

        <div className="bg-slate-50 border border-[#E2E8F0] rounded-xl p-4 space-y-2.5 mb-5">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <span>البريد الإلكتروني</span>
            <span dir="ltr" className="font-mono-num text-slate-900 font-medium truncate">
              {user.email}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <span>معرّف المستخدم (UUID)</span>
            <button
              type="button"
              onClick={handleCopyId}
              className="inline-flex items-center gap-1.5 font-mono-num text-slate-900 bg-white border border-[#E2E8F0] px-2.5 py-1.5 rounded-lg hover:bg-slate-100 touch-press"
            >
              <span dir="ltr" className="truncate max-w-[190px] sm:max-w-[260px]">
                {user.id}
              </span>
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {profileError && (
          <div
            role="alert"
            dir="auto"
            className="mb-5 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs leading-relaxed break-words select-text"
          >
            {profileError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onRetry}
            className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white font-semibold text-sm flex items-center justify-center gap-2 touch-press whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4" />
            <span>إعادة التحقق</span>
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[46px] px-3.5 py-2.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-medium text-sm flex items-center justify-center gap-1.5 touch-press whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            <span>خروج</span>
          </button>
        </div>
      </div>
    </div>
  );
};
