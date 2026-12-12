import type { SupabaseClient } from '@supabase/supabase-js';
import { logPosAudit } from './audit';
import { getStoredConfig, updateStorePreferences } from './supabase';

export interface ResolvedStoreSettings {
  storeName: string;
  currency: string;
  taxEnabled: boolean;
  taxRate: number;
  taxInclusive: boolean;
  receiptFooter: string;
  maxCashierDiscountPercent: number;
  maxCashOutAmount: number;
  source: 'supabase' | 'local';
  tableMissing?: boolean;
}

export const POS_SETTINGS_SQL = `CREATE TABLE IF NOT EXISTS public.pos_settings (
  id text PRIMARY KEY DEFAULT 'default',
  store_name text NOT NULL DEFAULT 'كاشي KASHI POS',
  currency text NOT NULL DEFAULT 'ر.س',
  updated_by uuid REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pos_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can read pos_settings"
  ON public.pos_settings FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Active admins can upsert pos_settings"
  ON public.pos_settings FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.pos_profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin' AND p.is_active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.pos_profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin' AND p.is_active = true
    )
  );`;

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code || '').toUpperCase();
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export async function fetchStoreSettingsFromSupabase(
  supabase: SupabaseClient
): Promise<ResolvedStoreSettings> {
  const fallback = getStoredConfig();

  const { data, error } = await supabase
    .from('pos_settings')
    .select('store_name, currency')
    .eq('id', 'default')
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) {
      return {
        storeName: fallback.storeName,
        currency: fallback.currency,
        taxEnabled: fallback.taxEnabled,
        taxRate: fallback.taxRate,
        taxInclusive: fallback.taxInclusive,
        receiptFooter: fallback.receiptFooter,
        maxCashierDiscountPercent: fallback.maxCashierDiscountPercent,
        maxCashOutAmount: fallback.maxCashOutAmount,
        source: 'local',
        tableMissing: true,
      };
    }
    throw error;
  }

  if (data && (data.store_name || data.currency)) {
    const storeName = (data.store_name || fallback.storeName).trim();
    const currency = (data.currency || fallback.currency).trim();
    updateStorePreferences(
      storeName,
      currency,
      fallback.taxRate,
      fallback.receiptFooter,
      fallback.maxCashierDiscountPercent,
      fallback.maxCashOutAmount,
      fallback.taxEnabled,
      fallback.taxInclusive
    );
    return {
      storeName,
      currency,
      taxEnabled: fallback.taxEnabled,
      taxRate: fallback.taxRate,
      taxInclusive: fallback.taxInclusive,
      receiptFooter: fallback.receiptFooter,
      maxCashierDiscountPercent: fallback.maxCashierDiscountPercent,
      maxCashOutAmount: fallback.maxCashOutAmount,
      source: 'supabase',
      tableMissing: false,
    };
  }

  return {
    storeName: fallback.storeName,
    currency: fallback.currency,
    taxEnabled: fallback.taxEnabled,
    taxRate: fallback.taxRate,
    taxInclusive: fallback.taxInclusive,
    receiptFooter: fallback.receiptFooter,
    maxCashierDiscountPercent: fallback.maxCashierDiscountPercent,
    maxCashOutAmount: fallback.maxCashOutAmount,
    source: 'local',
    tableMissing: false,
  };
}

export async function saveStoreSettingsToSupabase(
  supabase: SupabaseClient | null,
  adminUserId: string,
  storeName: string,
  currency: string,
  taxRate = 0,
  receiptFooter = 'شكراً لزيارتكم — نسعد بخدمتكم دائماً',
  maxCashierDiscountPercent = 10,
  maxCashOutAmount = 200,
  taxEnabled = false,
  taxInclusive = false
): Promise<ResolvedStoreSettings> {
  const cleanName = storeName.trim() || 'كاشي KASHI POS';
  const cleanCurrency = currency.trim() || 'ر.س';
  const cleanTaxEnabled = Boolean(taxEnabled);
  const rawTax =
    Number.isFinite(taxRate) && taxRate >= 0 && taxRate <= 100
      ? Number(taxRate.toFixed(2))
      : 0;
  const cleanTax = cleanTaxEnabled ? rawTax : 0;
  const cleanTaxInclusive = Boolean(taxInclusive);
  const cleanFooter = receiptFooter.trim() || 'شكراً لزيارتكم — نسعد بخدمتكم دائماً';
  const cleanMaxDiscount =
    Number.isFinite(maxCashierDiscountPercent) && maxCashierDiscountPercent >= 0 && maxCashierDiscountPercent <= 100
      ? Number(maxCashierDiscountPercent.toFixed(2))
      : 10;
  const cleanMaxCashOut =
    Number.isFinite(maxCashOutAmount) && maxCashOutAmount >= 0
      ? Number(maxCashOutAmount.toFixed(2))
      : 200;

  updateStorePreferences(
    cleanName,
    cleanCurrency,
    cleanTax,
    cleanFooter,
    cleanMaxDiscount,
    cleanMaxCashOut,
    cleanTaxEnabled,
    cleanTaxInclusive
  );

  if (!supabase) {
    return {
      storeName: cleanName,
      currency: cleanCurrency,
      taxEnabled: cleanTaxEnabled,
      taxRate: cleanTax,
      taxInclusive: cleanTaxInclusive,
      receiptFooter: cleanFooter,
      maxCashierDiscountPercent: cleanMaxDiscount,
      maxCashOutAmount: cleanMaxCashOut,
      source: 'local',
      tableMissing: false,
    };
  }

  try {
    const { error } = await supabase.from('pos_settings').upsert(
      {
        id: 'default',
        store_name: cleanName,
        currency: cleanCurrency,
        updated_by: adminUserId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    );

    if (error) {
      const code = String(error.code || '').toUpperCase();
      const msg = String(error.message || '').toLowerCase();
      const isRlsOrFkOrNetwork =
        code === '42501' ||
        code === '23503' ||
        msg.includes('row-level security') ||
        msg.includes('permission denied') ||
        msg.includes('foreign key') ||
        msg.includes('failed to fetch') ||
        msg.includes('network');
      if (isMissingTableError(error) || isRlsOrFkOrNetwork) {
        return {
          storeName: cleanName,
          currency: cleanCurrency,
          taxEnabled: cleanTaxEnabled,
          taxRate: cleanTax,
          taxInclusive: cleanTaxInclusive,
          receiptFooter: cleanFooter,
          maxCashierDiscountPercent: cleanMaxDiscount,
          maxCashOutAmount: cleanMaxCashOut,
          source: 'local',
          tableMissing: isMissingTableError(error),
        };
      }
      throw error;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('row-level security') ||
      msg.includes('permission denied') ||
      msg.includes('foreign key')
    ) {
      return {
        storeName: cleanName,
        currency: cleanCurrency,
        taxEnabled: cleanTaxEnabled,
        taxRate: cleanTax,
        taxInclusive: cleanTaxInclusive,
        receiptFooter: cleanFooter,
        maxCashierDiscountPercent: cleanMaxDiscount,
        maxCashOutAmount: cleanMaxCashOut,
        source: 'local',
        tableMissing: false,
      };
    }
    throw err;
  }

  await logPosAudit(supabase, adminUserId, 'update_store_settings', {
    store_name: cleanName,
    currency: cleanCurrency,
    tax_enabled: cleanTaxEnabled,
    tax_rate: cleanTax,
    tax_inclusive: cleanTaxInclusive,
    max_cashier_discount_pct: cleanMaxDiscount,
    max_cash_out_amount: cleanMaxCashOut,
  });

  return {
    storeName: cleanName,
    currency: cleanCurrency,
    taxEnabled: cleanTaxEnabled,
    taxRate: cleanTax,
    taxInclusive: cleanTaxInclusive,
    receiptFooter: cleanFooter,
    maxCashierDiscountPercent: cleanMaxDiscount,
    maxCashOutAmount: cleanMaxCashOut,
    source: 'supabase',
    tableMissing: false,
  };
}
