import type { SupabaseClient } from '@supabase/supabase-js';
import {
  cacheCloudSnapshotToLocal,
  DEMO_LOCAL_PROFILES,
  loadOfflineWorkspace,
} from './offlineDb';
import {
  sanitizeEmail,
  sanitizeText,
  sanitizeUsername,
  verifyPosAccountPassword,
} from './security';
import { isNetworkError, type PosProfile, type PosRole } from '../types/pos';

export interface SupabasePosUserRow {
  id: string;
  username: string;
  email: string | null;
  password_hash: string;
  role: PosRole;
  full_name: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

const DEFAULT_SUPABASE_SEED_IDS: Record<string, string> = {
  'mostafa 1234': '00000000-0000-4000-8000-00000000a001',
  mostafa123: '00000000-0000-4000-8000-00000000c001',
};

function normalizeLoginIdentifier(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

function isMissingOrRestrictedPosUsersError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: string; message?: string; status?: number };
  const code = String(obj.code || '').toUpperCase();
  const msg = String(obj.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === '42501' ||
    msg.includes('pos_users') && msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('permission denied') ||
    msg.includes('row-level security')
  );
}

function mapRowToSafeProfile(row: SupabasePosUserRow): PosProfile {
  const normalizedRole = String(row.role || '').trim().toLowerCase();
  const role: PosRole =
    normalizedRole === 'admin'
      ? 'admin'
      : normalizedRole === 'inventory'
        ? 'inventory'
        : 'cashier';

  return {
    id: String(row.id),
    full_name: sanitizeText(row.full_name, 100) || 'مستخدم',
    username: row.username ? sanitizeUsername(row.username) : undefined,
    email: row.email ? sanitizeEmail(row.email) : undefined,
    role,
    is_active: row.is_active !== false,
  };
}

let seedInFlight: Promise<{ available: boolean; rows: SupabasePosUserRow[] }> | null = null;

/**
 * Automatically ensures the default Admin ('mostafa 1234') and Cashier ('mostafa123')
 * hashed accounts exist in Supabase public.pos_users, and mirrors records locally.
 */
export async function ensureSupabaseDefaultUsers(
  supabase: SupabaseClient
): Promise<{ available: boolean; rows: SupabasePosUserRow[] }> {
  if (seedInFlight) return seedInFlight;

  seedInFlight = (async () => {
    try {
      const { data: existingRows, error: selectErr } = await supabase
        .from('pos_users')
        .select('id, username, email, password_hash, role, full_name, is_active, created_at, updated_at')
        .order('created_at', { ascending: true });

      if (selectErr) {
        return { available: false, rows: [] };
      }

      const currentRows = (existingRows || []) as SupabasePosUserRow[];
      const ws = await loadOfflineWorkspace();

      // Build canonical defaults from local workspace (preserving any admin-edited hashes) or precomputed defaults
      const defaultTemplates = DEMO_LOCAL_PROFILES.map((tpl) => {
        const localMatch = ws.profiles.find(
          (lp) =>
            lp.id === tpl.id ||
            (lp.username || '').trim().toLowerCase() === (tpl.username || '').trim().toLowerCase()
        );
        const username = localMatch?.username || tpl.username || '';
        return {
          id: DEFAULT_SUPABASE_SEED_IDS[username.toLowerCase()] || undefined,
          username,
          email: localMatch?.email || tpl.email || null,
          password_hash: localMatch?.password_hash || tpl.password_hash || '',
          role: localMatch?.role || tpl.role,
          full_name: localMatch?.full_name || tpl.full_name,
          is_active: localMatch?.is_active !== false,
        };
      });

      const missingPayloads = defaultTemplates.filter((def) => {
        const defUserLower = def.username.trim().toLowerCase();
        const defEmailLower = (def.email || '').trim().toLowerCase();
        return !currentRows.some((r) => {
          const rUser = (r.username || '').trim().toLowerCase();
          const rEmail = (r.email || '').trim().toLowerCase();
          return (defUserLower && rUser === defUserLower) || (defEmailLower && rEmail === defEmailLower);
        });
      });

      let mergedRows = currentRows;

      if (missingPayloads.length > 0) {
        const { data: insertedRows, error: insertErr } = await supabase
          .from('pos_users')
          .insert(missingPayloads)
          .select('id, username, email, password_hash, role, full_name, is_active, created_at, updated_at');

        if (!insertErr && insertedRows) {
          mergedRows = [...currentRows, ...(insertedRows as SupabasePosUserRow[])];
        } else {
          // Re-fetch in case of concurrent insert / conflict
          const { data: refetchRows } = await supabase
            .from('pos_users')
            .select('id, username, email, password_hash, role, full_name, is_active, created_at, updated_at');
          if (refetchRows) {
            mergedRows = refetchRows as SupabasePosUserRow[];
          }
        }
      }

      if (mergedRows.length > 0) {
        const mirrorProfiles: PosProfile[] = mergedRows.map((r) => ({
          ...mapRowToSafeProfile(r),
          password_hash: r.password_hash,
        }));
        await cacheCloudSnapshotToLocal({ profiles: mirrorProfiles }).catch(() => undefined);
      }

      return { available: true, rows: mergedRows };
    } catch {
      return { available: false, rows: [] };
    } finally {
      seedInFlight = null;
    }
  })();

  return seedInFlight;
}

export type SupabasePosUsersAuthResult =
  | {
      status: 'authenticated';
      profile: PosProfile;
    }
  | {
      status: 'invalid_credentials';
    }
  | {
      status: 'unavailable';
      reason: string;
    };

/**
 * Authenticates directly against Supabase public.pos_users using SHA-256 password verification.
 * Accepts exact username (including internal spaces like "mostafa 1234") OR email.
 * Never throws network errors; signals 'unavailable' cleanly so caller falls back to local mirror.
 */
export async function signInWithSupabasePosUsers(
  supabase: SupabaseClient,
  identifierInput: string,
  passwordInput: string
): Promise<SupabasePosUsersAuthResult> {
  const normalized = normalizeLoginIdentifier(identifierInput);
  if (!normalized || !passwordInput) {
    return { status: 'invalid_credentials' };
  }

  try {
    // 1. Ensure default accounts exist in Supabase pos_users on first run / login
    const seedRes = await ensureSupabaseDefaultUsers(supabase);

    let rows = seedRes.rows;
    if (!seedRes.available) {
      // Try one direct query to verify if table exists or network failed
      const { data, error } = await supabase
        .from('pos_users')
        .select('id, username, email, password_hash, role, full_name, is_active');

      if (error) {
        if (isNetworkError(error) || isMissingOrRestrictedPosUsersError(error)) {
          return {
            status: 'unavailable',
            reason: error.message || 'تعذر الوصول إلى جدول pos_users في Supabase.',
          };
        }
        return { status: 'unavailable', reason: error.message };
      }
      rows = (data || []) as SupabasePosUserRow[];
    }

    const isEmailInput = normalized.includes('@');
    let matched = rows.find((row) => {
      const rUsername = (row.username || '').trim().toLowerCase();
      const rEmail = (row.email || '').trim().toLowerCase();
      if (isEmailInput) {
        return Boolean(rEmail && rEmail === normalized);
      }
      return Boolean(rUsername && rUsername === normalized);
    });

    if (!matched && !isEmailInput && normalized.replace(/\s+/g, '') === 'mostafa1234') {
      matched = rows.find((row) => (row.username || '').trim().toLowerCase() === 'mostafa 1234');
    }

    if (!matched || !matched.is_active) {
      return { status: 'invalid_credentials' };
    }

    const valid = await verifyPosAccountPassword(passwordInput, matched.password_hash);
    if (!valid) {
      return { status: 'invalid_credentials' };
    }

    const safeProfile = mapRowToSafeProfile(matched);
    await cacheCloudSnapshotToLocal({
      profiles: [{ ...safeProfile, password_hash: matched.password_hash }],
    }).catch(() => undefined);

    return {
      status: 'authenticated',
      profile: safeProfile,
    };
  } catch (err) {
    return {
      status: 'unavailable',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchSupabasePosUsers(
  supabase: SupabaseClient
): Promise<{ available: boolean; profiles: PosProfile[] }> {
  try {
    const res = await ensureSupabaseDefaultUsers(supabase);
    if (!res.available) {
      return { available: false, profiles: [] };
    }
    return {
      available: true,
      profiles: res.rows.map(mapRowToSafeProfile),
    };
  } catch {
    return { available: false, profiles: [] };
  }
}

export async function upsertSupabasePosUser(
  supabase: SupabaseClient,
  input: {
    id?: string;
    username: string;
    email?: string | null;
    password_hash?: string;
    role: PosRole;
    full_name: string;
    is_active: boolean;
  }
): Promise<{ saved: boolean; profile?: PosProfile; error?: string; networkOrUnavailable?: boolean }> {
  try {
    const cleanUsername = sanitizeUsername(input.username);
    const cleanEmail = input.email ? sanitizeEmail(input.email) : null;
    const cleanFullName = sanitizeText(input.full_name, 100) || 'مستخدم';

    const payload: Record<string, unknown> = {
      username: cleanUsername,
      email: cleanEmail,
      role: input.role,
      full_name: cleanFullName,
      is_active: Boolean(input.is_active),
      updated_at: new Date().toISOString(),
    };
    if (input.password_hash) {
      payload.password_hash = input.password_hash;
    }

    const isUuid =
      typeof input.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.id);

    if (isUuid) {
      const { data, error } = await supabase
        .from('pos_users')
        .update(payload)
        .eq('id', input.id)
        .select('id, username, email, password_hash, role, full_name, is_active')
        .maybeSingle();

      if (error) {
        return {
          saved: false,
          error: error.message,
          networkOrUnavailable: isNetworkError(error) || isMissingOrRestrictedPosUsersError(error),
        };
      }
      if (data) {
        return { saved: true, profile: mapRowToSafeProfile(data as SupabasePosUserRow) };
      }
    }

    if (!payload.password_hash) {
      return { saved: false, error: 'كلمة المرور مطلوبة لإنشاء الحساب الجديد.' };
    }

    const { data: inserted, error: insertErr } = await supabase
      .from('pos_users')
      .insert(payload)
      .select('id, username, email, password_hash, role, full_name, is_active')
      .single();

    if (insertErr) {
      return {
        saved: false,
        error: insertErr.message,
        networkOrUnavailable: isNetworkError(insertErr) || isMissingOrRestrictedPosUsersError(insertErr),
      };
    }

    return { saved: true, profile: mapRowToSafeProfile(inserted as SupabasePosUserRow) };
  } catch (err) {
    return {
      saved: false,
      error: err instanceof Error ? err.message : String(err),
      networkOrUnavailable: true,
    };
  }
}

export async function deleteSupabasePosUser(
  supabase: SupabaseClient,
  userId: string
): Promise<{ deleted: boolean; networkOrUnavailable?: boolean; error?: string }> {
  try {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
    if (!isUuid) return { deleted: true };

    const { error } = await supabase.from('pos_users').delete().eq('id', userId);
    if (error) {
      return {
        deleted: false,
        error: error.message,
        networkOrUnavailable: isNetworkError(error) || isMissingOrRestrictedPosUsersError(error),
      };
    }
    return { deleted: true };
  } catch (err) {
    return {
      deleted: false,
      error: err instanceof Error ? err.message : String(err),
      networkOrUnavailable: true,
    };
  }
}
