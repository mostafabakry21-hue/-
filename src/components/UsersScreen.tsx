import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CheckCircle2,
  CloudOff,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce';
import { logPosAudit } from '../lib/audit';
import {
  buildAuditLogEntry,
  cacheCloudSnapshotToLocal,
  deleteLocalStaffSafe,
  enqueueOfflineSyncOperation,
  loadOfflineWorkspace,
  saveOfflineWorkspace,
} from '../lib/offlineDb';
import {
  hashPasswordSha256,
  safeRandomUUID,
  sanitizeEmail,
  sanitizeSearchQuery,
  sanitizeText,
  sanitizeUsername,
} from '../lib/security';
import {
  deleteSupabasePosUser,
  fetchSupabasePosUsers,
  upsertSupabasePosUser,
} from '../lib/supabaseAccounts';
import {
  ROLE_LABELS,
  extractRawErrorMessage,
  isCloudFallbackError,
  translatePosError,
  type ConnectionMode,
  type PosProfile,
  type PosRole,
} from '../types/pos';

interface UsersScreenProps {
  supabase: SupabaseClient;
  connectionMode: ConnectionMode;
  profile: PosProfile;
  onAutoSwitchOffline: (reason: string) => void;
}

export const UsersScreen: React.FC<UsersScreenProps> = ({
  supabase,
  connectionMode,
  profile,
  onAutoSwitchOffline,
}) => {
  const isAuthorizedAdmin = profile.role === 'admin' && profile.is_active;

  const [staffProfiles, setStaffProfiles] = useState<PosProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 180);

  // Create new staff via Edge Function (create-pos-staff) or local SHA-256 profile
  const [staffFullName, setStaffFullName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [staffRole, setStaffRole] = useState<PosRole>('cashier');
  const [staffIsActive, setStaffIsActive] = useState(true);
  const [creatingStaff, setCreatingStaff] = useState(false);
  const [createStaffError, setCreateStaffError] = useState<string | null>(null);

  const [updatingStaffId, setUpdatingStaffId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Change Username / Password / Edit Staff Modal
  const [passwordTarget, setPasswordTarget] = useState<PosProfile | null>(null);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffUsername, setNewStaffUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingStaffEdit, setSavingStaffEdit] = useState(false);

  // Link existing Auth UUID modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkStaffId, setLinkStaffId] = useState('');
  const [linkStaffName, setLinkStaffName] = useState('');
  const [linkStaffRole, setLinkStaffRole] = useState<PosRole>('cashier');
  const [linkStaffActive, setLinkStaffActive] = useState(true);
  const [savingLink, setSavingLink] = useState(false);

  const mountedRef = useRef(true);
  const onAutoSwitchOfflineRef = useRef(onAutoSwitchOffline);
  const supabaseRef = useRef(supabase);
  const staffLoadInFlightRef = useRef(false);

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

  const loadFromOffline = useCallback(async () => {
    const ws = await loadOfflineWorkspace();
    if (!mountedRef.current) return;
    const safeList = (ws.profiles ?? [])
      .filter((p): p is PosProfile => Boolean(p && p.id))
      .map(({ password_hash: _omit, ...rest }) => {
        void _omit;
        return rest;
      })
      .sort((a, b) => String(a.full_name ?? '').localeCompare(String(b.full_name ?? ''), 'ar'));
    setStaffProfiles(safeList);
  }, []);

  const loadStaff = useCallback(async () => {
    if (!isAuthorizedAdmin || !mountedRef.current || staffLoadInFlightRef.current) return;
    staffLoadInFlightRef.current = true;
    setLoading(true);
    setErrorMsg(null);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await loadFromOffline();
        return;
      }

      const posUsersRes = await fetchSupabasePosUsers(client);
      if (posUsersRes.available) {
        if (!mountedRef.current) return;
        const sorted = [...posUsersRes.profiles].sort((a, b) =>
          String(a.full_name ?? '').localeCompare(String(b.full_name ?? ''), 'ar')
        );
        setStaffProfiles(sorted);
        await cacheCloudSnapshotToLocal({ profiles: sorted }).catch(() => undefined);
        return;
      }

      const { data, error } = await client
        .from('pos_profiles')
        .select('*')
        .order('full_name', { ascending: true });

      if (error) throw error;
      if (!mountedRef.current) return;
      const list = (data || []) as PosProfile[];
      setStaffProfiles(list);
      await cacheCloudSnapshotToLocal({ profiles: list }).catch(() => undefined);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isCloudFallbackError(err)) {
        onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
        await loadFromOffline();
      } else {
        setErrorMsg(extractRawErrorMessage(err));
      }
    } finally {
      staffLoadInFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [connectionMode, isAuthorizedAdmin, loadFromOffline]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const activeAdminsCount = useMemo(
    () => (staffProfiles ?? []).filter((s) => s?.role === 'admin' && s?.is_active).length,
    [staffProfiles]
  );

  const filteredStaff = useMemo(() => {
    const q = sanitizeSearchQuery(debouncedSearch).toLowerCase();
    const list = staffProfiles ?? [];
    if (!q) return list;
    return list.filter((s) => {
      if (!s) return false;
      const roleLabel = ROLE_LABELS[s.role] || String(s.role ?? '');
      return (
        String(s.full_name ?? '').toLowerCase().includes(q) ||
        String(s.id ?? '').toLowerCase().includes(q) ||
        (s.username || '').toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q) ||
        String(s.role ?? '').toLowerCase().includes(q) ||
        roleLabel.toLowerCase().includes(q)
      );
    });
  }, [staffProfiles, debouncedSearch]);

  const createLocalStaffProfile = async (
    fullName: string,
    username: string | undefined,
    email: string,
    password: string,
    role: PosRole,
    isActive: boolean,
    explicitId?: string
  ) => {
    const ws = await loadOfflineWorkspace();
    if (
      !explicitId &&
      (ws.profiles ?? []).some(
        (p) =>
          (p?.email || '').toLowerCase() === email ||
          (username && (p?.username || '').toLowerCase() === username)
      )
    ) {
      throw new Error('يوجد حساب مسجل مسبقاً بنفس البريد الإلكتروني أو اسم المستخدم.');
    }

    const passwordHash = await hashPasswordSha256(password);
    const newProfile: PosProfile = {
      id: explicitId || `local-${role}-${safeRandomUUID().slice(0, 8)}`,
      full_name: fullName,
      username,
      email,
      role,
      is_active: isActive,
      password_hash: passwordHash,
    };

    ws.profiles = [
      newProfile,
      ...ws.profiles.filter(
        (p) =>
          p.id !== newProfile.id &&
          !(username && (p.username || '').toLowerCase() === username.toLowerCase())
      ),
    ];
    ws.auditLogs = [
      buildAuditLogEntry(profile.id, profile.full_name, 'create_pos_staff_profile', {
        full_name: fullName,
        username,
        email,
        role,
        password_hashed: 'SHA-256',
      }),
      ...ws.auditLogs,
    ].slice(0, 1000);
    await saveOfflineWorkspace(ws);
    await loadFromOffline();
  };

  const handleCreatePosStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin || creatingStaff) return;

    setCreateStaffError(null);
    setErrorMsg(null);
    setSuccessMsg(null);

    const fullName = sanitizeText(staffFullName, 100);
    const rawIdentifier = staffEmail.trim();
    const hasAt = rawIdentifier.includes('@');
    const username = hasAt
      ? sanitizeUsername(rawIdentifier.split('@')[0])
      : sanitizeUsername(rawIdentifier);
    const email = hasAt
      ? sanitizeEmail(rawIdentifier)
      : username
        ? `${username.replace(/\s+/g, '.')}@kashi.local`
        : '';
    const password = staffPassword;

    if (!fullName) {
      setCreateStaffError('يرجى إدخال الاسم الكامل للموظف.');
      return;
    }
    if (!email || (!hasAt && !username)) {
      setCreateStaffError('يرجى إدخال اسم مستخدم أو بريد إلكتروني صحيح.');
      return;
    }
    if (password.length < 6) {
      setCreateStaffError('كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
      return;
    }

    setCreatingStaff(true);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await createLocalStaffProfile(fullName, username || undefined, email, password, staffRole, staffIsActive);
        setStaffFullName('');
        setStaffEmail('');
        setStaffPassword('');
        setStaffRole('cashier');
        setStaffIsActive(true);
        setShowStaffPassword(false);
        setSuccessMsg(
          `تمت إضافة الموظف "${fullName}" محلياً بتشفير SHA-256 بنجاح (سيُزامن عند الاتصال).`
        );
        return;
      }

      // 1. Direct save into Supabase public.pos_users
      const passwordHash = await hashPasswordSha256(password);
      const cloudRes = await upsertSupabasePosUser(client, {
        username: username || email.split('@')[0],
        email,
        password_hash: passwordHash,
        role: staffRole,
        full_name: fullName,
        is_active: staffIsActive,
      });

      if (cloudRes.saved && cloudRes.profile) {
        await createLocalStaffProfile(
          fullName,
          cloudRes.profile.username || username || undefined,
          cloudRes.profile.email || email,
          password,
          cloudRes.profile.role,
          cloudRes.profile.is_active,
          cloudRes.profile.id
        );
        setStaffFullName('');
        setStaffEmail('');
        setStaffPassword('');
        setStaffRole('cashier');
        setStaffIsActive(true);
        setShowStaffPassword(false);
        setSuccessMsg(
          `تم إنشاء حساب "${fullName}" وحفظه في Supabase (pos_users) بتشفير SHA-256 بنجاح.`
        );
        await loadStaff();
        return;
      }

      if (cloudRes.networkOrUnavailable) {
        onAutoSwitchOfflineRef.current(
          `وضع محلي / بانتظار المزامنة (${cloudRes.error || 'جدول pos_users غير متاح'})`
        );
        await createLocalStaffProfile(fullName, username || undefined, email, password, staffRole, staffIsActive);
        setStaffFullName('');
        setStaffEmail('');
        setStaffPassword('');
        setStaffRole('cashier');
        setStaffIsActive(true);
        setShowStaffPassword(false);
        setSuccessMsg(`تمت إضافة الموظف "${fullName}" محلياً بتشفير SHA-256 بنجاح.`);
        return;
      }

      throw new Error(cloudRes.error || 'تعذر إنشاء حساب الموظف في Supabase.');
    } catch (err) {
      if (isCloudFallbackError(err)) {
        onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
        try {
          await createLocalStaffProfile(fullName, username || undefined, email, password, staffRole, staffIsActive);
          setStaffFullName('');
          setStaffEmail('');
          setStaffPassword('');
          setSuccessMsg(`تمت إضافة الموظف "${fullName}" محلياً بتشفير SHA-256 بنجاح.`);
        } catch (localErr) {
          setCreateStaffError(extractRawErrorMessage(localErr));
        }
      } else {
        const rawErr = extractRawErrorMessage(err);
        if (rawErr.toLowerCase().includes('duplicate') || rawErr.includes('23505')) {
          setCreateStaffError('اسم المستخدم أو البريد الإلكتروني مسجل مسبقاً.');
        } else {
          setCreateStaffError(rawErr);
        }
      }
    } finally {
      setCreatingStaff(false);
    }
  };

  const updateStaffLocal = async (
    staffId: string,
    patch: Partial<PosProfile>,
    auditAction: string,
    auditDetails: Record<string, unknown>,
    queueSync: boolean
  ) => {
    const ws = await loadOfflineWorkspace();
    const target = ws.profiles.find((p) => p.id === staffId);
    if (target) {
      Object.assign(target, patch);
      ws.auditLogs = [
        buildAuditLogEntry(profile.id, profile.full_name, auditAction, auditDetails),
        ...ws.auditLogs,
      ].slice(0, 1000);
      await saveOfflineWorkspace(ws);
      if (queueSync) {
        const { password_hash: _omit, email: _omitEmail, ...cloudProfile } = target;
        void _omit;
        void _omitEmail;
        await enqueueOfflineSyncOperation('upsert_profile', { profile: cloudProfile });
      }
    }
    await loadFromOffline();
  };

  const handleChangeStaffRole = async (staff: PosProfile, nextRole: PosRole) => {
    if (!isAuthorizedAdmin || staff.role === nextRole || updatingStaffId || staff.id === profile.id) return;
    if (staff.role === 'admin' && staff.is_active && nextRole !== 'admin' && activeAdminsCount <= 1) {
      setErrorMsg('لا يمكن تخفيض صلاحية آخر حساب مدير نشط في النظام.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setUpdatingStaffId(staff.id);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await updateStaffLocal(
          staff.id,
          { role: nextRole },
          'change_staff_role',
          { target_user_id: staff.id, target_name: staff.full_name, role: nextRole },
          true
        );
      } else {
        try {
          const posUserRes = await upsertSupabasePosUser(client, {
            id: staff.id,
            username: staff.username || staff.email || staff.id,
            email: staff.email || null,
            role: nextRole,
            full_name: staff.full_name,
            is_active: staff.is_active,
          });
          if (!posUserRes.saved && posUserRes.networkOrUnavailable) {
            throw new Error(posUserRes.error || 'تعذر التحديث السحابي');
          }
          await updateStaffLocal(
            staff.id,
            { role: nextRole },
            'change_staff_role',
            { target_user_id: staff.id, target_name: staff.full_name, role: nextRole },
            false
          );
          await loadStaff();
        } catch (err) {
          if (isCloudFallbackError(err)) {
            onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
            await updateStaffLocal(
              staff.id,
              { role: nextRole },
              'change_staff_role',
              { target_user_id: staff.id, target_name: staff.full_name, role: nextRole },
              true
            );
          } else {
            throw err;
          }
        }
      }
      setSuccessMsg(`تم تغيير دور "${staff.full_name}" إلى ${ROLE_LABELS[nextRole]} بنجاح.`);
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setUpdatingStaffId(null);
    }
  };

  const handleToggleStaffActive = async (staff: PosProfile) => {
    if (!isAuthorizedAdmin || updatingStaffId || staff.id === profile.id) return;
    const nextActive = !staff.is_active;
    if (staff.role === 'admin' && staff.is_active && !nextActive && activeAdminsCount <= 1) {
      setErrorMsg('لا يمكن إيقاف آخر حساب مدير نشط في النظام حتى لا يُقفل النظام.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setUpdatingStaffId(staff.id);
    const client = supabaseRef.current;
    try {
      if (connectionMode === 'offline') {
        await updateStaffLocal(
          staff.id,
          { is_active: nextActive },
          'toggle_staff_active',
          { target_user_id: staff.id, target_name: staff.full_name, is_active: nextActive },
          true
        );
      } else {
        try {
          const posUserRes = await upsertSupabasePosUser(client, {
            id: staff.id,
            username: staff.username || staff.email || staff.id,
            email: staff.email || null,
            role: staff.role,
            full_name: staff.full_name,
            is_active: nextActive,
          });
          if (!posUserRes.saved && posUserRes.networkOrUnavailable) {
            throw new Error(posUserRes.error || 'تعذر التحديث السحابي');
          }
          await updateStaffLocal(
            staff.id,
            { is_active: nextActive },
            'toggle_staff_active',
            { target_user_id: staff.id, target_name: staff.full_name, is_active: nextActive },
            false
          );
          await loadStaff();
        } catch (err) {
          if (isCloudFallbackError(err)) {
            onAutoSwitchOfflineRef.current(`وضع محلي / بانتظار المزامنة (${extractRawErrorMessage(err)})`);
            await updateStaffLocal(
              staff.id,
              { is_active: nextActive },
              'toggle_staff_active',
              { target_user_id: staff.id, target_name: staff.full_name, is_active: nextActive },
              true
            );
          } else {
            throw err;
          }
        }
      }
      setSuccessMsg(
        nextActive
          ? `تم تفعيل حساب "${staff.full_name}" بنجاح.`
          : `تم إيقاف حساب "${staff.full_name}" بنجاح مع الاحتفاظ بجميع فواتيره ووردياته السابقة.`
      );
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setUpdatingStaffId(null);
    }
  };

  const handleDeleteStaff = async (staff: PosProfile) => {
    if (!isAuthorizedAdmin || updatingStaffId || staff.id === profile.id) return;
    if (staff.role === 'admin' && staff.is_active && activeAdminsCount <= 1) {
      setErrorMsg('لا يمكن حذف آخر حساب مدير نشط في النظام حتى لا يُقفل النظام على الجميع.');
      setConfirmDeleteId(null);
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setUpdatingStaffId(staff.id);
    try {
      await deleteLocalStaffSafe(profile, staff.id);
      if (connectionMode === 'cloud') {
        await deleteSupabasePosUser(supabaseRef.current, staff.id);
      }
      setConfirmDeleteId(null);
      setSuccessMsg(
        `تم حذف حساب "${staff.full_name}" مع الحفاظ التام على سجلات الفواتير والورديات السابقة.`
      );
      await loadStaff();
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setUpdatingStaffId(null);
    }
  };

  const openEditStaffModal = (staff: PosProfile) => {
    setPasswordTarget(staff);
    setNewStaffName(staff.full_name);
    setNewStaffUsername(staff.username || '');
    setNewPassword('');
    setShowNewPassword(false);
    setErrorMsg(null);
  };

  const handleSaveStaffEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin || !passwordTarget || savingStaffEdit) return;
    const cleanName = sanitizeText(newStaffName, 100);
    const cleanUsername = sanitizeUsername(newStaffUsername);

    if (!cleanName) {
      setErrorMsg('يرجى إدخال اسم الموظف.');
      return;
    }
    if (!cleanUsername) {
      setErrorMsg('يرجى إدخال اسم المستخدم.');
      return;
    }
    if (newPassword && newPassword.length < 6) {
      setErrorMsg('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
      return;
    }

    setSavingStaffEdit(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const wsCheck = await loadOfflineWorkspace();
      const duplicate =
        wsCheck.profiles.some(
          (p) =>
            p.id !== passwordTarget.id &&
            (p.username || '').trim().toLowerCase() === cleanUsername
        ) ||
        staffProfiles.some(
          (p) =>
            p.id !== passwordTarget.id &&
            (p.username || '').trim().toLowerCase() === cleanUsername
        );
      if (duplicate) {
        setErrorMsg('اسم المستخدم مستخدم مسبقاً لحساب آخر.');
        setSavingStaffEdit(false);
        return;
      }

      const patch: Partial<PosProfile> = {
        full_name: cleanName,
        username: cleanUsername,
      };
      if (newPassword) {
        patch.password_hash = await hashPasswordSha256(newPassword);
      }

      await updateStaffLocal(
        passwordTarget.id,
        patch,
        newPassword ? 'change_staff_credentials' : 'update_staff_profile',
        {
          target_user_id: passwordTarget.id,
          target_name: cleanName,
          username_updated: cleanUsername !== (passwordTarget.username || '').trim().toLowerCase(),
          password_updated: Boolean(newPassword),
        },
        connectionMode === 'offline'
      );

      if (connectionMode === 'cloud') {
        await upsertSupabasePosUser(supabaseRef.current, {
          id: passwordTarget.id,
          username: cleanUsername,
          email: passwordTarget.email || null,
          password_hash: patch.password_hash,
          role: passwordTarget.role,
          full_name: cleanName,
          is_active: passwordTarget.is_active,
        });
        await loadStaff();
      }

      setSuccessMsg(
        newPassword
          ? `تم تحديث بيانات واسم المستخدم وكلمة مرور "${cleanName}" بتشفير SHA-256 بنجاح.`
          : `تم تحديث بيانات "${cleanName}" بنجاح.`
      );
      setPasswordTarget(null);
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setSavingStaffEdit(false);
    }
  };

  const handleLinkExistingUuid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin || savingLink) return;
    setSavingLink(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    const cleanId = sanitizeText(linkStaffId, 80);
    const cleanName = sanitizeText(linkStaffName, 100);
    if (!cleanId || !cleanName) {
      setErrorMsg('المعرّف والاسم الكامل مطلوبان.');
      setSavingLink(false);
      return;
    }
    const payload: PosProfile = {
      id: cleanId,
      full_name: cleanName,
      role: linkStaffRole,
      is_active: linkStaffActive,
    };
    try {
      if (connectionMode === 'offline') {
        const ws = await loadOfflineWorkspace();
        ws.profiles = [payload, ...ws.profiles.filter((p) => p.id !== payload.id)];
        ws.auditLogs = [
          buildAuditLogEntry(profile.id, profile.full_name, 'upsert_staff_profile', payload as unknown as Record<string, unknown>),
          ...ws.auditLogs,
        ].slice(0, 1000);
        await saveOfflineWorkspace(ws);
        await enqueueOfflineSyncOperation('upsert_profile', { profile: payload });
        await loadFromOffline();
      } else {
        const { error } = await supabase.from('pos_profiles').upsert(payload, { onConflict: 'id' });
        if (error) throw error;
        await logPosAudit(supabase, profile.id, 'upsert_staff_profile', { ...payload });
        await loadStaff();
      }
      setLinkStaffId('');
      setLinkStaffName('');
      setLinkStaffRole('cashier');
      setLinkStaffActive(true);
      setLinkModalOpen(false);
      setSuccessMsg('تم حفظ وربط ملف الموظف في pos_profiles بنجاح.');
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setSavingLink(false);
    }
  };

  if (!isAuthorizedAdmin) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center max-w-md mx-auto my-8">
        <ShieldAlert className="w-8 h-8 text-amber-600 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">صلاحية غير متاحة</h2>
        <p className="text-sm text-slate-500 mt-1">
          هذه الصفحة محصورة لمدير النظام النشط (Admin) فقط.
        </p>
      </div>
    );
  }

  return (
    <div className="animate-pos-view space-y-5 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">إدارة المستخدمين والصلاحيات</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            إضافة وتعديل حسابات الموظفين وتشفير كلمات المرور بتقنية SHA-256
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLinkModalOpen(true)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 text-xs sm:text-sm font-medium flex items-center gap-2 touch-press whitespace-nowrap"
          >
            <Link2 className="w-4 h-4" />
            <span>ربط UUID موجود</span>
          </button>

          <button
            type="button"
            onClick={loadStaff}
            aria-label="تحديث قائمة الموظفين"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {connectionMode === 'offline' && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm flex items-start gap-2.5">
          <CloudOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            أنت تعمل في الوضع المحلي: يتم تشفير كلمات المرور بخوارزمية SHA-256 قبل حفظها محلياً ولا تُخزن كنص صريح أبداً.
          </span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm leading-relaxed"
        >
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-xs underline shrink-0">
            إخفاء
          </button>
        </div>
      )}

      {/* Create New Staff Form */}
      <section className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
            <UserPlus className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">إضافة موظف جديد</h2>
            <p className="text-xs text-slate-500">
              يُنشئ الحساب مباشرة في <span dir="ltr" className="font-mono-num">pos_users</span> أو محلياً بتشفير SHA-256
            </p>
          </div>
        </div>

        <form onSubmit={handleCreatePosStaff} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div>
              <label htmlFor="u-full-name" className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                الاسم الكامل *
              </label>
              <input
                id="u-full-name"
                type="text"
                required
                placeholder="مثال: سارة أحمد"
                value={staffFullName}
                onChange={(e) => setStaffFullName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
            </div>

            <div>
              <label htmlFor="u-email" className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                اسم المستخدم أو البريد الإلكتروني *
              </label>
              <input
                id="u-email"
                type="text"
                dir="ltr"
                required
                placeholder="مثال: khalid_pos أو staff@kashi.local"
                value={staffEmail}
                onChange={(e) => setStaffEmail(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
            </div>

            <div>
              <label htmlFor="u-password" className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                كلمة المرور *
              </label>
              <div className="relative">
                <input
                  id="u-password"
                  type={showStaffPassword ? 'text' : 'password'}
                  dir="ltr"
                  required
                  minLength={6}
                  placeholder="6 أحرف على الأقل"
                  value={staffPassword}
                  onChange={(e) => setStaffPassword(e.target.value)}
                  className="w-full min-h-[44px] pl-11 pr-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                />
                <button
                  type="button"
                  onClick={() => setShowStaffPassword((v) => !v)}
                  aria-label={showStaffPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
                >
                  {showStaffPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="u-role" className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                الدور *
              </label>
              <select
                id="u-role"
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value as PosRole)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              >
                <option value="cashier">كاشير (Cashier)</option>
                <option value="admin">مدير النظام (Admin)</option>
              </select>
            </div>

            <div>
              <span className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                حالة التفعيل
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl min-h-[44px]">
                <button
                  type="button"
                  onClick={() => setStaffIsActive(true)}
                  className={`rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                    staffIsActive
                      ? 'bg-white text-emerald-800 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  نشط
                </button>
                <button
                  type="button"
                  onClick={() => setStaffIsActive(false)}
                  className={`rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                    !staffIsActive
                      ? 'bg-white text-red-700 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  غير نشط
                </button>
              </div>
            </div>
          </div>

          {createStaffError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm leading-relaxed"
            >
              {createStaffError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creatingStaff}
              className="w-full sm:w-auto min-h-[46px] px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 touch-press whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4" />
              <span>{creatingStaff ? 'جاري إنشاء الحساب...' : 'إنشاء حساب الموظف'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Staff Profiles Table Section */}
      <section className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-xs">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-bold text-slate-900">جدول الموظفين</h2>
            <span className="text-xs text-slate-500 font-mono-num">
              ({staffProfiles.length})
            </span>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="بحث بالاسم أو الدور..."
              className="w-full min-h-[40px] pr-9 pl-3 rounded-xl border border-[#E2E8F0] bg-slate-50 text-slate-900 text-xs sm:text-sm focus:bg-white focus:outline-none focus:border-emerald-700"
            />
          </div>
        </div>

        {loading && staffProfiles.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            جاري تحميل قائمة الموظفين...
          </div>
        ) : filteredStaff.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            لا يوجد موظفون مطابقون للبحث.
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-5">الاسم الكامل</th>
                    <th className="py-3 px-4">المعرّف / البريد</th>
                    <th className="py-3 px-4">الدور</th>
                    <th className="py-3 px-4">حالة الحساب</th>
                    <th className="py-3 px-5">التعديل وكلمة المرور</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredStaff.map((staff) => {
                    const busy = updatingStaffId === staff.id;
                    const isSelf = staff.id === profile.id;
                    const isLastActiveAdmin =
                      staff.role === 'admin' && staff.is_active && activeAdminsCount <= 1;
                    const isConfirmingDelete = confirmDeleteId === staff.id;
                    return (
                      <tr key={staff.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 px-5 font-semibold text-slate-900">
                          {staff.full_name}
                          {isSelf && (
                            <span className="mr-2 text-xs font-normal text-slate-500">
                              (أنت)
                            </span>
                          )}
                          {isLastActiveAdmin && (
                            <span className="mr-2 text-[11px] font-medium text-emerald-700">
                              · مدير رئيسي محمي
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div dir="ltr" className="font-mono-num text-xs text-slate-700">
                            {staff.username ? `${staff.username} · ` : ''}
                            {staff.email || staff.id}
                          </div>
                          {staff.email && (
                            <div dir="ltr" className="font-mono-num text-[11px] text-slate-400">
                              {staff.id}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <select
                            aria-label={`دور ${staff.full_name}`}
                            disabled={busy || isSelf || isLastActiveAdmin}
                            value={staff.role}
                            onChange={(e) => handleChangeStaffRole(staff, e.target.value as PosRole)}
                            className="min-h-[38px] px-3 rounded-xl border border-[#E2E8F0] bg-white text-xs font-medium text-slate-800 disabled:opacity-50"
                          >
                            <option value="cashier">كاشير (Cashier)</option>
                            <option value="admin">مدير النظام (Admin)</option>
                          </select>
                        </td>
                        <td className="py-3.5 px-4">
                          <button
                            type="button"
                            disabled={busy || isSelf || isLastActiveAdmin}
                            title={
                              isLastActiveAdmin
                                ? 'لا يمكن إيقاف آخر حساب مدير نشط'
                                : 'تفعيل أو إيقاف الحساب'
                            }
                            onClick={() => handleToggleStaffActive(staff)}
                            className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-semibold disabled:opacity-40 touch-press whitespace-nowrap ${
                              staff.is_active
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                            }`}
                          >
                            {busy ? 'جاري التحديث...' : staff.is_active ? 'نشط' : 'موقوف'}
                          </button>
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openEditStaffModal(staff)}
                              className="min-h-[38px] px-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 touch-press whitespace-nowrap"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>تعديل / كلمة المرور</span>
                            </button>

                            {!isSelf && !isLastActiveAdmin && (
                              isConfirmingDelete ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleDeleteStaff(staff)}
                                    className="min-h-[38px] px-2.5 rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-semibold whitespace-nowrap"
                                  >
                                    تأكيد الحذف
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="min-h-[38px] px-2 rounded-xl border border-slate-200 text-xs text-slate-600"
                                  >
                                    إلغاء
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(staff.id)}
                                  title="حذف الحساب (مع الاحتفاظ بسجلاته السابقة)"
                                  aria-label={`حذف ${staff.full_name}`}
                                  className="min-h-[38px] min-w-[38px] rounded-xl border border-[#E2E8F0] text-slate-500 hover:text-red-700 hover:border-red-200 hover:bg-red-50 flex items-center justify-center touch-press"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredStaff.map((staff) => {
                const busy = updatingStaffId === staff.id;
                const isSelf = staff.id === profile.id;
                const isLastActiveAdmin =
                  staff.role === 'admin' && staff.is_active && activeAdminsCount <= 1;
                const isConfirmingDelete = confirmDeleteId === staff.id;
                return (
                  <div key={staff.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900">
                          {staff.full_name}
                          {isSelf && (
                            <span className="mr-1.5 text-xs font-normal text-slate-500">
                              (أنت)
                            </span>
                          )}
                        </div>
                        <div dir="ltr" className="text-xs text-slate-500 font-mono-num truncate mt-0.5">
                          {staff.username ? `${staff.username} · ` : ''}
                          {staff.email || staff.id}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEditStaffModal(staff)}
                        className="min-h-[38px] px-3 rounded-xl border border-[#E2E8F0] bg-white text-slate-700 text-xs font-semibold flex items-center gap-1 shrink-0"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>تعديل</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        aria-label={`دور ${staff.full_name}`}
                        disabled={busy || isSelf || isLastActiveAdmin}
                        value={staff.role}
                        onChange={(e) => handleChangeStaffRole(staff, e.target.value as PosRole)}
                        className="flex-1 min-h-[42px] px-3 rounded-xl border border-[#E2E8F0] bg-white text-xs font-medium text-slate-800 disabled:opacity-50"
                      >
                        <option value="cashier">كاشير (Cashier)</option>
                        <option value="admin">مدير النظام (Admin)</option>
                      </select>

                      <button
                        type="button"
                        disabled={busy || isSelf || isLastActiveAdmin}
                        onClick={() => handleToggleStaffActive(staff)}
                        className={`min-h-[42px] px-4 rounded-xl border text-xs font-semibold disabled:opacity-40 touch-press whitespace-nowrap ${
                          staff.is_active
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-red-200 bg-red-50 text-red-700'
                        }`}
                      >
                        {busy ? 'جاري التحديث...' : staff.is_active ? 'نشط' : 'موقوف'}
                      </button>

                      {!isSelf && !isLastActiveAdmin && (
                        isConfirmingDelete ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleDeleteStaff(staff)}
                            className="min-h-[42px] px-3 rounded-xl bg-red-700 text-white text-xs font-semibold"
                          >
                            تأكيد
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(staff.id)}
                            aria-label={`حذف ${staff.full_name}`}
                            className="min-h-[42px] min-w-[42px] rounded-xl border border-[#E2E8F0] text-slate-500 hover:text-red-700 flex items-center justify-center"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Edit Staff Name, Username & Password Modal */}
      {passwordTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setPasswordTarget(null)}
        >
          <div
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] p-5 animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-900">
                تعديل بيانات الحساب وكلمة المرور
              </h2>
              <button
                type="button"
                onClick={() => setPasswordTarget(null)}
                className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveStaffEdit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  الاسم الكامل *
                </label>
                <input
                  type="text"
                  required
                  value={newStaffName}
                  onChange={(e) => setNewStaffName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  اسم المستخدم *
                </label>
                <input
                  type="text"
                  dir="ltr"
                  required
                  value={newStaffUsername}
                  onChange={(e) => setNewStaffUsername(e.target.value)}
                  placeholder="username"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  كلمة المرور الجديدة (تُحفظ مشفرة SHA-256)
                </label>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    dir="ltr"
                    minLength={6}
                    placeholder="اتركه فارغاً للإبقاء على كلمة المرور الحالية"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full min-h-[44px] pl-11 pr-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    aria-label={showNewPassword ? 'إخفاء' : 'إظهار'}
                    className="absolute left-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-lg"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingStaffEdit}
                  className="flex-1 min-h-[46px] rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold disabled:opacity-60 touch-press"
                >
                  {savingStaffEdit ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                </button>
                <button
                  type="button"
                  onClick={() => setPasswordTarget(null)}
                  className="min-h-[46px] px-4 rounded-xl border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Link Existing UUID Modal */}
      {linkModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setLinkModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] p-5 animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-900">
                ربط حساب موجود بجدول pos_profiles
              </h2>
              <button
                type="button"
                onClick={() => setLinkModalOpen(false)}
                className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleLinkExistingUuid} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  معرّف المستخدم (UUID) *
                </label>
                <input
                  type="text"
                  dir="ltr"
                  required
                  placeholder="00000000-0000-0000-0000-000000000000"
                  value={linkStaffId}
                  onChange={(e) => setLinkStaffId(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  الاسم الكامل *
                </label>
                <input
                  type="text"
                  required
                  placeholder="أحمد محمد"
                  value={linkStaffName}
                  onChange={(e) => setLinkStaffName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  الدور
                </label>
                <select
                  value={linkStaffRole}
                  onChange={(e) => setLinkStaffRole(e.target.value as PosRole)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm bg-white text-slate-900 focus:outline-none focus:border-emerald-700"
                >
                  <option value="cashier">كاشير (Cashier)</option>
                  <option value="admin">مدير النظام (Admin)</option>
                </select>
              </div>
              <label className="flex items-center gap-2.5 min-h-[40px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={linkStaffActive}
                  onChange={(e) => setLinkStaffActive(e.target.checked)}
                  className="w-4 h-4 accent-emerald-700 rounded"
                />
                <span className="text-sm text-slate-800">حساب نشط</span>
              </label>
              <button
                type="submit"
                disabled={savingLink}
                className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold disabled:opacity-60 touch-press"
              >
                {savingLink ? 'جاري الحفظ...' : 'حفظ الموظف'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
