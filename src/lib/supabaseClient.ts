import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://quqgrxzljpvormjgrsc.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_DTq-Q-bBs80Hr2z6nJyp8Q_HLx1BKDQ';

export function cleanSupabaseUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  let value = String(raw)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/%5B/gi, '[')
    .replace(/%5D/gi, ']')
    .replace(/%28/gi, '(')
    .replace(/%29/gi, ')')
    .replace(/%20/gi, ' ');

  if (!value) return '';

  const mdMatch = value.match(/\[[^\]]*\]\(\s*([^)]+?)\s*\)/);
  if (mdMatch && mdMatch[1]) {
    value = mdMatch[1].trim();
  }

  const httpsMatches = value.match(/https:\/\/[^\s"'`<>\[\]()]+/gi);
  if (httpsMatches && httpsMatches.length > 0) {
    value = httpsMatches[httpsMatches.length - 1];
  } else {
    value = value.replace(/[\s"'`<>\[\]()]+/g, '');
  }

  value = value
    .replace(/[\s"'`<>\[\]()]+/g, '')
    .replace(/^https:\/\//i, 'https://')
    .replace(/[.,;!?/]+$/, '');

  if (!value.startsWith('https://')) {
    return '';
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' && parsed.hostname && parsed.hostname.includes('.')) {
      return parsed.origin;
    }
  } catch {
    return '';
  }

  return '';
}

export const SUPABASE_URL = DEFAULT_SUPABASE_URL;
export const SUPABASE_ANON_KEY = DEFAULT_SUPABASE_ANON_KEY;

export function createDirectSupabaseClient(
  url: string = SUPABASE_URL,
  anonKey: string = SUPABASE_ANON_KEY
): SupabaseClient {
  const cleanUrl = cleanSupabaseUrl(url) || DEFAULT_SUPABASE_URL;
  const cleanKey = anonKey.trim() || DEFAULT_SUPABASE_ANON_KEY;
  return createClient(cleanUrl, cleanKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}

export async function pingSupabaseCloud(
  url: string = SUPABASE_URL,
  anonKey: string = SUPABASE_ANON_KEY,
  timeoutMs = 3500
): Promise<{ reachable: boolean; errorMessage?: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { reachable: false, errorMessage: 'الجهاز غير متصل بالإنترنت.' };
  }

  const cleanUrl = cleanSupabaseUrl(url) || DEFAULT_SUPABASE_URL;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${cleanUrl}/auth/v1/health`, {
      method: 'GET',
      headers: {
        apikey: anonKey.trim() || DEFAULT_SUPABASE_ANON_KEY,
      },
      signal: controller.signal,
    });
    return { reachable: res.ok || res.status < 500 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { reachable: false, errorMessage: msg };
  } finally {
    window.clearTimeout(timer);
  }
}
