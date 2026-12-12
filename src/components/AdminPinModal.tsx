import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, ShieldCheck, X } from 'lucide-react';
import { verifyAdminOverridePin } from '../lib/offlineDb';
import { extractRawErrorMessage, type PosProfile } from '../types/pos';

interface AdminPinModalProps {
  actor: PosProfile;
  title?: string;
  description: string;
  actionType: string;
  meta?: Record<string, unknown>;
  onApproved: (approvedBy: string) => Promise<void> | void;
  onCancel: () => void;
}

export const AdminPinModal: React.FC<AdminPinModalProps> = ({
  actor,
  title = 'موافقة مدير النظام (Admin PIN)',
  description,
  actionType,
  meta,
  onApproved,
  onCancel,
}) => {
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying) return;
    setErrorMsg(null);
    setVerifying(true);
    try {
      const { approvedBy } = await verifyAdminOverridePin(pin, actor, actionType, meta);
      await onApproved(approvedBy);
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
      onClick={onCancel}
    >
      <div
        className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] p-5 sm:p-6 space-y-4 animate-pos-sheet pb-safe shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">{title}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                يتطلب صلاحية أو رمز مرور المدير
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="إغلاق"
            className="min-h-[38px] min-w-[38px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-[#E2E8F0] text-xs text-slate-700 leading-relaxed">
          {description}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="admin-override-pin"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              رمز مرور المدير (Admin PIN)
            </label>
            <div className="relative">
              <input
                id="admin-override-pin"
                type={showPin ? 'text' : 'password'}
                dir="ltr"
                autoFocus
                required
                autoComplete="off"
                placeholder="••••"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="w-full min-h-[46px] pl-11 pr-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-base font-mono-num tracking-widest focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                aria-label={showPin ? 'إخفاء الرمز' : 'إظهار الرمز'}
                className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={verifying || !pin.trim()}
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 touch-press"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{verifying ? 'جاري التحقق...' : 'اعتماد وتنفيذ'}</span>
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[46px] px-4 rounded-xl border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
