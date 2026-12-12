import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  safeLocalStorageGet,
  safeLocalStorageRemove,
  safeLocalStorageSet,
} from './security';
import {
  cleanSupabaseUrl,
  createDirectSupabaseClient,
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
} from './supabaseClient';

const STORAGE_CUSTOM_URL_KEY = 'kashi_custom_supabase_url';
const STORAGE_CUSTOM_KEY_KEY = 'kashi_custom_supabase_key';
const STORAGE_STORE_NAME_KEY = 'noqta_store_name';
const STORAGE_CURRENCY_KEY = 'noqta_currency';
const STORAGE_TAX_RATE_KEY = 'kashi_tax_rate';
const STORAGE_TAX_ENABLED_KEY = 'kashi_tax_enabled';
const STORAGE_TAX_INCLUSIVE_KEY = 'kashi_tax_inclusive';
const STORAGE_RECEIPT_FOOTER_KEY = 'kashi_receipt_footer';
const STORAGE_MAX_DISCOUNT_PCT_KEY = 'kashi_max_cashier_discount_pct';
const STORAGE_MAX_CASH_OUT_KEY = 'kashi_max_cash_out_amount';

export { SUPABASE_ANON_KEY, SUPABASE_URL };

export interface SupabaseAppConfig {
  url: string;
  key: string;
  storeName: string;
  currency: string;
  taxEnabled: boolean;
  taxRate: number;
  taxInclusive: boolean;
  receiptFooter: string;
  maxCashierDiscountPercent: number;
  maxCashOutAmount: number;
  source: 'hardcoded' | 'local';
}

export function getStoredConfig(): SupabaseAppConfig {
  const customUrl = cleanSupabaseUrl(safeLocalStorageGet(STORAGE_CUSTOM_URL_KEY));
  const customKey = (safeLocalStorageGet(STORAGE_CUSTOM_KEY_KEY) || '').trim();
  const storeName = (safeLocalStorageGet(STORAGE_STORE_NAME_KEY) || 'كاشي KASHI POS').trim();
  const currency = (safeLocalStorageGet(STORAGE_CURRENCY_KEY) || 'ر.س').trim();

  const taxEnabledRaw = safeLocalStorageGet(STORAGE_TAX_ENABLED_KEY);
  const taxEnabled = taxEnabledRaw === '1';
  const parsedTax = Number.parseFloat(safeLocalStorageGet(STORAGE_TAX_RATE_KEY) || '0');
  const rawTaxRate =
    Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 100
      ? Number(parsedTax.toFixed(2))
      : 0;
  const taxRate = taxEnabled ? rawTaxRate : 0;
  const taxInclusive = safeLocalStorageGet(STORAGE_TAX_INCLUSIVE_KEY) === '1';

  const receiptFooter = (
    safeLocalStorageGet(STORAGE_RECEIPT_FOOTER_KEY) || 'شكراً لزيارتكم — نسعد بخدمتكم دائماً'
  ).trim();
  const parsedMaxDisc = Number.parseFloat(safeLocalStorageGet(STORAGE_MAX_DISCOUNT_PCT_KEY) || '10');
  const maxCashierDiscountPercent =
    Number.isFinite(parsedMaxDisc) && parsedMaxDisc >= 0 && parsedMaxDisc <= 100
      ? Number(parsedMaxDisc.toFixed(2))
      : 10;
  const parsedMaxCashOut = Number.parseFloat(safeLocalStorageGet(STORAGE_MAX_CASH_OUT_KEY) || '200');
  const maxCashOutAmount =
    Number.isFinite(parsedMaxCashOut) && parsedMaxCashOut >= 0
      ? Number(parsedMaxCashOut.toFixed(2))
      : 200;

  if (customUrl && customKey) {
    return {
      url: customUrl,
      key: customKey,
      storeName,
      currency,
      taxEnabled,
      taxRate,
      taxInclusive,
      receiptFooter,
      maxCashierDiscountPercent,
      maxCashOutAmount,
      source: 'local',
    };
  }

  return {
    url: SUPABASE_URL,
    key: SUPABASE_ANON_KEY,
    storeName,
    currency,
    taxEnabled,
    taxRate,
    taxInclusive,
    receiptFooter,
    maxCashierDiscountPercent,
    maxCashOutAmount,
    source: 'hardcoded',
  };
}

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

export function getSupabaseClient(): SupabaseClient {
  const cfg = getStoredConfig();
  const sig = `${cfg.url}::${cfg.key}`;
  if (cachedClient && cachedSignature === sig) {
    return cachedClient;
  }
  cachedClient = createDirectSupabaseClient(cfg.url, cfg.key);
  cachedSignature = sig;
  return cachedClient;
}

export function saveLocalSupabaseConfig(params: {
  url?: string;
  key: string;
  storeName?: string;
  currency?: string;
  taxEnabled?: boolean;
  taxRate?: number;
  taxInclusive?: boolean;
  receiptFooter?: string;
  maxCashierDiscountPercent?: number;
  maxCashOutAmount?: number;
}): SupabaseClient {
  const cleanUrl = cleanSupabaseUrl(params.url) || SUPABASE_URL;
  const cleanKey = params.key.trim() || SUPABASE_ANON_KEY;

  const prevCfg = getStoredConfig();
  const prevSig = `${prevCfg.url}::${prevCfg.key}`;
  const nextSig = `${cleanUrl}::${cleanKey}`;

  safeLocalStorageSet(STORAGE_CUSTOM_URL_KEY, cleanUrl);
  safeLocalStorageSet(STORAGE_CUSTOM_KEY_KEY, cleanKey);
  if (params.storeName !== undefined) {
    safeLocalStorageSet(STORAGE_STORE_NAME_KEY, params.storeName.trim() || 'كاشي KASHI POS');
  }
  if (params.currency !== undefined) {
    safeLocalStorageSet(STORAGE_CURRENCY_KEY, params.currency.trim() || 'ر.س');
  }
  if (params.taxEnabled !== undefined) {
    safeLocalStorageSet(STORAGE_TAX_ENABLED_KEY, params.taxEnabled ? '1' : '0');
  }
  if (params.taxRate !== undefined) {
    const safeTax =
      Number.isFinite(params.taxRate) && params.taxRate >= 0 && params.taxRate <= 100
        ? Number(params.taxRate.toFixed(2))
        : 0;
    safeLocalStorageSet(STORAGE_TAX_RATE_KEY, String(safeTax));
  }
  if (params.taxInclusive !== undefined) {
    safeLocalStorageSet(STORAGE_TAX_INCLUSIVE_KEY, params.taxInclusive ? '1' : '0');
  }
  if (params.receiptFooter !== undefined) {
    safeLocalStorageSet(STORAGE_RECEIPT_FOOTER_KEY, params.receiptFooter.trim());
  }
  if (params.maxCashierDiscountPercent !== undefined && Number.isFinite(params.maxCashierDiscountPercent)) {
    const safePct = Math.max(0, Math.min(100, Number(params.maxCashierDiscountPercent)));
    safeLocalStorageSet(STORAGE_MAX_DISCOUNT_PCT_KEY, String(safePct));
  }
  if (params.maxCashOutAmount !== undefined && Number.isFinite(params.maxCashOutAmount)) {
    const safeOut = Math.max(0, Number(params.maxCashOutAmount));
    safeLocalStorageSet(STORAGE_MAX_CASH_OUT_KEY, String(safeOut));
  }

  if (prevSig !== nextSig) {
    cachedClient = null;
    cachedSignature = '';
  }
  return getSupabaseClient();
}

export function updateStorePreferences(
  storeName: string,
  currency: string,
  taxRate?: number,
  receiptFooter?: string,
  maxCashierDiscountPercent?: number,
  maxCashOutAmount?: number,
  taxEnabled?: boolean,
  taxInclusive?: boolean
): void {
  safeLocalStorageSet(STORAGE_STORE_NAME_KEY, storeName.trim() || 'كاشي KASHI POS');
  safeLocalStorageSet(STORAGE_CURRENCY_KEY, currency.trim() || 'ر.س');
  if (taxEnabled !== undefined) {
    safeLocalStorageSet(STORAGE_TAX_ENABLED_KEY, taxEnabled ? '1' : '0');
  }
  if (taxRate !== undefined) {
    const safeTax =
      Number.isFinite(taxRate) && taxRate >= 0 && taxRate <= 100
        ? Number(taxRate.toFixed(2))
        : 0;
    safeLocalStorageSet(STORAGE_TAX_RATE_KEY, String(safeTax));
  }
  if (taxInclusive !== undefined) {
    safeLocalStorageSet(STORAGE_TAX_INCLUSIVE_KEY, taxInclusive ? '1' : '0');
  }
  if (receiptFooter !== undefined) {
    safeLocalStorageSet(STORAGE_RECEIPT_FOOTER_KEY, receiptFooter.trim());
  }
  if (maxCashierDiscountPercent !== undefined && Number.isFinite(maxCashierDiscountPercent)) {
    const safePct = Math.max(0, Math.min(100, Number(maxCashierDiscountPercent)));
    safeLocalStorageSet(STORAGE_MAX_DISCOUNT_PCT_KEY, String(safePct));
  }
  if (maxCashOutAmount !== undefined && Number.isFinite(maxCashOutAmount)) {
    const safeOut = Math.max(0, Number(maxCashOutAmount));
    safeLocalStorageSet(STORAGE_MAX_CASH_OUT_KEY, String(safeOut));
  }
}

export function clearLocalSupabaseConfig(): void {
  safeLocalStorageRemove(STORAGE_CUSTOM_URL_KEY);
  safeLocalStorageRemove(STORAGE_CUSTOM_KEY_KEY);
  cachedClient = null;
  cachedSignature = '';
}

export async function testSupabaseConnection(key: string, url: string = SUPABASE_URL): Promise<string> {
  const cleanUrl = cleanSupabaseUrl(url) || SUPABASE_URL;
  const cleanKey = key.trim() || SUPABASE_ANON_KEY;
  const tempClient = createClient(cleanUrl, cleanKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await tempClient.auth.getSession();
  if (error) {
    throw new Error(error.message);
  }
  return cleanUrl;
}
