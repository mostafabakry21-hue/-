import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const ALLOWED_ROLES = new Set(['admin', 'cashier', 'inventory']);

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'Server configuration is incomplete.' }, 500);
    }

    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return jsonResponse({ error: 'توكن المصادقة مفقود.' }, 401);
    }

    // 1. Verify caller identity using their JWT
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const {
      data: { user: caller },
      error: authError,
    } = await userClient.auth.getUser(token);

    if (authError || !caller) {
      return jsonResponse({ error: 'جلسة الدخول غير صالحة أو منتهية.' }, 401);
    }

    // 2. Verify caller is an active admin in pos_profiles
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: callerProfile, error: profileErr } = await adminClient
      .from('pos_profiles')
      .select('id, role, is_active')
      .eq('id', caller.id)
      .maybeSingle();

    if (profileErr) {
      return jsonResponse({ error: 'تعذر التحقق من صلاحيات المستخدم الحالي.' }, 500);
    }

    if (!callerProfile || !callerProfile.is_active || callerProfile.role !== 'admin') {
      return jsonResponse(
        { error: 'هذه العملية متاحة فقط لمدير النظام النشط (admin).' },
        403
      );
    }

    // 3. Parse and validate input payload
    const payload = await req.json();
    const fullName = typeof payload.full_name === 'string' ? payload.full_name.trim() : '';
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const username = typeof payload.username === 'string' ? payload.username.trim().toLowerCase() : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    const role = typeof payload.role === 'string' ? payload.role.trim() : '';
    const isActive = typeof payload.is_active === 'boolean' ? payload.is_active : true;
    const pinHash = typeof payload.pin_hash === 'string' ? payload.pin_hash.trim() : '';

    if (!fullName) {
      return jsonResponse({ error: 'الاسم الكامل مطلوب.' }, 400);
    }
    if (!email || !email.includes('@')) {
      return jsonResponse({ error: 'البريد الإلكتروني غير صالح.' }, 400);
    }
    if (password.length < 6) {
      return jsonResponse({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' }, 400);
    }
    if (!ALLOWED_ROLES.has(role)) {
      return jsonResponse({ error: 'الدور المحدد غير صالح.' }, 400);
    }

    // 4. Create user in Supabase Auth
    const { data: createdAuth, error: createUserErr } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName, role, username: username || undefined },
    });

    if (createUserErr || !createdAuth.user) {
      return jsonResponse(
        { error: createUserErr?.message || 'تعذر إنشاء حساب المصادقة للموظف.' },
        400
      );
    }

    const newUserId = createdAuth.user.id;

    // 5. Upsert staff profile in public.pos_profiles
    const extendedProfile: Record<string, unknown> = {
      id: newUserId,
      full_name: fullName,
      role,
      is_active: isActive,
      email,
    };
    if (username) extendedProfile.username = username;
    if (pinHash) extendedProfile.pin_hash = pinHash;

    let { data: upsertedProfile, error: upsertProfileErr } = await adminClient
      .from('pos_profiles')
      .upsert(extendedProfile, { onConflict: 'id' })
      .select('*')
      .single();

    if (upsertProfileErr) {
      // Fallback to core columns if optional columns have not been migrated yet
      const fallbackRes = await adminClient
        .from('pos_profiles')
        .upsert(
          {
            id: newUserId,
            full_name: fullName,
            role,
            is_active: isActive,
          },
          { onConflict: 'id' }
        )
        .select('*')
        .single();
      upsertedProfile = fallbackRes.data;
      upsertProfileErr = fallbackRes.error;
    }

    if (upsertProfileErr) {
      // Roll back Auth user to avoid dangling accounts
      await adminClient.auth.admin.deleteUser(newUserId).catch(() => {});
      return jsonResponse(
        { error: upsertProfileErr.message || 'تعذر حفظ الموظف في جدول pos_profiles.' },
        400
      );
    }

    // 6. Write audit log entry
    await adminClient
      .from('pos_audit_logs')
      .insert({
        user_id: caller.id,
        action: 'create_pos_staff',
        details: {
          target_user_id: newUserId,
          email,
          full_name: fullName,
          role,
          is_active: isActive,
        },
      })
      .catch(() => {});

    return jsonResponse(
      {
        profile: upsertedProfile,
        user: {
          id: newUserId,
          email: createdAuth.user.email,
        },
      },
      201
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    return jsonResponse({ error: message }, 500);
  }
});
