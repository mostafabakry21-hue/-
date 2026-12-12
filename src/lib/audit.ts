import type { SupabaseClient } from '@supabase/supabase-js';

export async function logPosAudit(
  supabase: SupabaseClient,
  userId: string | null,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  try {
    await supabase.from('pos_audit_logs').insert({
      user_id: userId,
      action,
      details,
    });
  } catch {
    // Non-blocking audit log attempt; RLS may restrict non-admins from direct inserts
  }
}
