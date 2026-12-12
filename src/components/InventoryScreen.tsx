import React, { useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FolderPlus,
  ImagePlus,
  Minus,
  PackagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useDebounce } from '../hooks/useDebounce';
import { logPosAudit } from '../lib/audit';
import {
  buildAuditLogEntry,
  enqueueOfflineSyncOperation,
  loadOfflineWorkspace,
  saveOfflineWorkspace,
} from '../lib/offlineDb';
import {
  compressImageFileToDataUrl,
  sanitizeImageUrlInput,
  setLocalProductImageOverride,
} from '../lib/productThumbnails';
import {
  safeRandomUUID,
  sanitizeBarcode,
  sanitizeSearchQuery,
  sanitizeText,
  toSafeNonNegativeMoney,
} from '../lib/security';
import { ProductThumbnail } from './ProductThumbnail';
import {
  extractRawErrorMessage,
  formatMoney,
  isCloudFallbackError,
  translatePosError,
  type ConnectionMode,
  type PosCategory,
  type PosProduct,
  type PosProfile,
} from '../types/pos';

interface InventoryScreenProps {
  supabase: SupabaseClient;
  connectionMode: ConnectionMode;
  profile: PosProfile;
  products: PosProduct[];
  categories: PosCategory[];
  loading: boolean;
  currency: string;
  onRefresh: () => Promise<void> | void;
}

type StockFilter = 'all' | 'low' | 'out' | 'inactive';

interface ProductFormState {
  id?: string;
  name: string;
  barcode: string;
  category_id: string;
  custom_category_name: string;
  cost_price: string;
  sale_price: string;
  stock_quantity: string;
  min_stock_alert: string;
  image_url: string;
  is_active: boolean;
}

const CUSTOM_CATEGORY_VALUE = '__custom__';

const emptyProductForm = (defaultCatId = ''): ProductFormState => ({
  name: '',
  barcode: '',
  category_id: defaultCatId,
  custom_category_name: '',
  cost_price: '0',
  sale_price: '0',
  stock_quantity: '0',
  min_stock_alert: '5',
  image_url: '',
  is_active: true,
});

function isMissingImageColumnError(err: unknown): boolean {
  const raw = extractRawErrorMessage(err).toLowerCase();
  return raw.includes('image_url') || raw.includes('pgrst204') || raw.includes('42703');
}

export const InventoryScreen: React.FC<InventoryScreenProps> = ({
  supabase,
  connectionMode,
  profile,
  products,
  categories,
  loading,
  currency,
  onRefresh,
}) => {
  const canManageInventory =
    (profile.role === 'admin' || profile.role === 'inventory') && profile.is_active;

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 180);
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [productModalOpen, setProductModalOpen] = useState(false);
  const [formState, setFormState] = useState<ProductFormState>(() => emptyProductForm());
  const [savingProduct, setSavingProduct] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<PosProduct | null>(null);
  const [deletingProduct, setDeletingProduct] = useState(false);

  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState('#047857');
  const [savingCategory, setSavingCategory] = useState(false);

  const [updatingStockId, setUpdatingStockId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const safeProducts = products ?? [];
  const safeCategories = categories ?? [];

  const categoryMap = useMemo(() => {
    const map = new Map<string, PosCategory>();
    for (const c of safeCategories) {
      if (c?.id) map.set(c.id, c);
    }
    return map;
  }, [safeCategories]);

  const summary = useMemo(() => {
    let low = 0;
    let out = 0;
    let inactive = 0;
    for (const p of safeProducts) {
      if (!p) continue;
      if (!p.is_active) inactive += 1;
      const qty = Number(p.stock_quantity) || 0;
      const minAlert = Number(p.min_stock_alert) || 0;
      if (qty <= 0) out += 1;
      else if (qty <= minAlert) low += 1;
    }
    return { total: safeProducts.length, low, out, inactive };
  }, [safeProducts]);

  const filteredProducts = useMemo(() => {
    const q = sanitizeSearchQuery(debouncedSearch).toLowerCase();
    return safeProducts.filter((p) => {
      if (!p) return false;
      const qty = Number(p.stock_quantity) || 0;
      const minAlert = Number(p.min_stock_alert) || 0;
      if (categoryFilter !== 'all' && p.category_id !== categoryFilter) return false;
      if (stockFilter === 'low' && !(qty > 0 && qty <= minAlert)) return false;
      if (stockFilter === 'out' && qty > 0) return false;
      if (stockFilter === 'inactive' && p.is_active) return false;
      if (!q) return true;
      return (
        String(p.name ?? '').toLowerCase().includes(q) ||
        (p.barcode ? String(p.barcode).toLowerCase().includes(q) : false)
      );
    });
  }, [safeProducts, debouncedSearch, stockFilter, categoryFilter]);

  if (!canManageInventory) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center max-w-md mx-auto my-8">
        <ShieldAlert className="w-8 h-8 text-amber-600 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">صلاحية غير متاحة</h2>
        <p className="text-sm text-slate-500 mt-1">
          إدارة المنتجات والأسعار والمخزون محصورة لمدير النظام فقط.
        </p>
      </div>
    );
  }

  const openAddProduct = () => {
    setErrorMsg(null);
    setFormState(emptyProductForm(categories[0]?.id || ''));
    setProductModalOpen(true);
  };

  const openEditProduct = (p: PosProduct) => {
    setErrorMsg(null);
    setFormState({
      id: p.id,
      name: p.name,
      barcode: p.barcode || '',
      category_id: p.category_id || '',
      custom_category_name: '',
      cost_price: String(p.cost_price),
      sale_price: String(p.sale_price),
      stock_quantity: String(p.stock_quantity),
      min_stock_alert: String(p.min_stock_alert),
      image_url: p.image_url || '',
      is_active: p.is_active,
    });
    setProductModalOpen(true);
  };

  const handleImageFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setUploadingImage(true);
    try {
      const compressedDataUrl = await compressImageFileToDataUrl(file);
      setFormState((s) => ({ ...s, image_url: compressedDataUrl }));
    } catch (err) {
      setErrorMsg(extractRawErrorMessage(err));
    } finally {
      setUploadingImage(false);
    }
  };

  const persistProductLocally = async (product: PosProduct, queueSync: boolean) => {
    const state = await loadOfflineWorkspace();
    const idx = state.products.findIndex((p) => p.id === product.id);
    const previous = idx >= 0 ? state.products[idx] : null;
    if (idx >= 0) {
      state.products[idx] = product;
    } else {
      state.products.unshift(product);
    }

    const priceChanged = previous && previous.sale_price !== product.sale_price;
    const action = priceChanged
      ? 'update_product_price'
      : idx >= 0
        ? 'update_product'
        : 'create_product';

    state.auditLogs = [
      buildAuditLogEntry(profile.id, profile.full_name, action, {
        product_id: product.id,
        name: product.name,
        old_sale_price: previous?.sale_price,
        new_sale_price: product.sale_price,
        stock_quantity: product.stock_quantity,
      }),
      ...state.auditLogs,
    ].slice(0, 1000);

    await saveOfflineWorkspace(state);
    if (queueSync) {
      await enqueueOfflineSyncOperation('upsert_product', { product });
    }
  };

  const createInlineCategoryIfNeeded = async (): Promise<string | null> => {
    if (formState.category_id !== CUSTOM_CATEGORY_VALUE) {
      return formState.category_id || null;
    }
    const cleanCatName = sanitizeText(formState.custom_category_name, 80);
    if (!cleanCatName) return null;

    const existing = safeCategories.find(
      (c) => c.name.trim().toLowerCase() === cleanCatName.toLowerCase()
    );
    if (existing) return existing.id;

    const localCategory: PosCategory = {
      id: `cat-${safeRandomUUID().slice(0, 8)}`,
      name: cleanCatName,
      color_code: '#047857',
    };

    const persistCatLocal = async (cat: PosCategory, queueSync: boolean) => {
      const state = await loadOfflineWorkspace();
      if (!state.categories.some((c) => c.id === cat.id)) {
        state.categories.push(cat);
      }
      state.auditLogs = [
        buildAuditLogEntry(profile.id, profile.full_name, 'create_category', {
          name: cat.name,
        }),
        ...state.auditLogs,
      ].slice(0, 1000);
      await saveOfflineWorkspace(state);
      if (queueSync) {
        await enqueueOfflineSyncOperation('create_category', { category: cat });
      }
    };

    if (connectionMode === 'offline') {
      await persistCatLocal(localCategory, true);
      return localCategory.id;
    }

    const { data, error } = await supabase
      .from('pos_categories')
      .insert({ name: cleanCatName, color_code: '#047857' })
      .select('*')
      .single();

    if (error) {
      if (isCloudFallbackError(error)) {
        await persistCatLocal(localCategory, true);
        return localCategory.id;
      }
      throw error;
    }

    const savedCat = (data as PosCategory) || localCategory;
    await persistCatLocal(savedCat, false);
    return savedCat.id;
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProduct) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanName = sanitizeText(formState.name, 120);
    const cleanBarcode = sanitizeBarcode(formState.barcode) || null;
    const costNum = Number.parseFloat(formState.cost_price);
    const saleNum = Number.parseFloat(formState.sale_price);
    const stockNum = Number.parseInt(formState.stock_quantity, 10);
    const minAlertNum = Number.parseInt(formState.min_stock_alert, 10);
    const rawImage = formState.image_url.trim();
    const cleanImageUrl = rawImage ? sanitizeImageUrlInput(rawImage) : null;

    if (!cleanName) {
      setErrorMsg('اسم الصنف مطلوب ولا يجب أن يحتوي على رموز غير صالحة.');
      return;
    }
    if (formState.category_id === CUSTOM_CATEGORY_VALUE && !sanitizeText(formState.custom_category_name, 80)) {
      setErrorMsg('يرجى كتابة اسم التصنيف الجديد أو اختيار تصنيف من القائمة.');
      return;
    }
    if (rawImage && !cleanImageUrl) {
      setErrorMsg('رابط الصورة غير صالح. استخدم رابطاً يبدأ بـ https:// أو ارفع صورة من جهازك.');
      return;
    }
    if (Number.isNaN(costNum) || costNum < 0 || Number.isNaN(saleNum) || saleNum < 0) {
      setErrorMsg('أسعار التكلفة والبيع يجب أن تكون قيماً موجبة أو صفر.');
      return;
    }
    if (Number.isNaN(stockNum) || stockNum < 0 || Number.isNaN(minAlertNum) || minAlertNum < 0) {
      setErrorMsg('كميات المخزون وحد التنبيه يجب أن تكون أرقاماً صحيحة غير سالبة.');
      return;
    }

    setSavingProduct(true);
    try {
      const resolvedCategoryId = await createInlineCategoryIfNeeded();
      const payloadWithImage = {
        name: cleanName,
        barcode: cleanBarcode,
        category_id: resolvedCategoryId,
        cost_price: toSafeNonNegativeMoney(costNum),
        sale_price: toSafeNonNegativeMoney(saleNum),
        stock_quantity: Math.max(0, stockNum),
        min_stock_alert: Math.max(0, minAlertNum),
        image_url: cleanImageUrl,
        is_active: formState.is_active,
      };
      const { image_url: _omitImg, ...payloadWithoutImage } = payloadWithImage;
      void _omitImg;

      if (connectionMode === 'offline') {
        const localProd: PosProduct = {
          id: formState.id || `prod-${safeRandomUUID().slice(0, 8)}`,
          ...payloadWithImage,
        };
        setLocalProductImageOverride(localProd.id, cleanImageUrl);
        await persistProductLocally(localProd, true);
        setSuccessMsg(
          formState.id
            ? `تم تحديث الصنف "${payloadWithImage.name}" محلياً.`
            : `تمت إضافة الصنف "${payloadWithImage.name}" محلياً.`
        );
        setProductModalOpen(false);
        await onRefresh();
        return;
      }

      if (formState.id) {
        let updateErr = (
          await supabase.from('pos_products').update(payloadWithImage).eq('id', formState.id)
        ).error;

        if (updateErr && isMissingImageColumnError(updateErr)) {
          updateErr = (
            await supabase.from('pos_products').update(payloadWithoutImage).eq('id', formState.id)
          ).error;
        }

        if (updateErr) {
          if (isCloudFallbackError(updateErr)) {
            setLocalProductImageOverride(formState.id, cleanImageUrl);
            await persistProductLocally({ id: formState.id, ...payloadWithImage }, true);
            setSuccessMsg(`تم حفظ تعديل "${payloadWithImage.name}" محلياً للمزامنة لاحقاً.`);
            setProductModalOpen(false);
            await onRefresh();
            return;
          }
          throw updateErr;
        }

        setLocalProductImageOverride(formState.id, cleanImageUrl);
        await logPosAudit(supabase, profile.id, 'update_product', {
          product_id: formState.id,
          name: payloadWithImage.name,
          sale_price: payloadWithImage.sale_price,
          stock_quantity: payloadWithImage.stock_quantity,
        });
        await persistProductLocally({ id: formState.id, ...payloadWithImage }, false);
        setSuccessMsg(`تم تحديث الصنف: ${payloadWithImage.name}`);
      } else {
        let insertRes = await supabase
          .from('pos_products')
          .insert(payloadWithImage)
          .select('*')
          .single();

        if (insertRes.error && isMissingImageColumnError(insertRes.error)) {
          insertRes = await supabase
            .from('pos_products')
            .insert(payloadWithoutImage)
            .select('*')
            .single();
        }

        if (insertRes.error) {
          if (isCloudFallbackError(insertRes.error)) {
            const localId = `prod-${safeRandomUUID().slice(0, 8)}`;
            setLocalProductImageOverride(localId, cleanImageUrl);
            await persistProductLocally({ id: localId, ...payloadWithImage }, true);
            setSuccessMsg(`تمت إضافة "${payloadWithImage.name}" محلياً للمزامنة لاحقاً.`);
            setProductModalOpen(false);
            await onRefresh();
            return;
          }
          throw insertRes.error;
        }
        const savedRow = insertRes.data as PosProduct | null;
        if (savedRow?.id) {
          setLocalProductImageOverride(savedRow.id, cleanImageUrl);
          await persistProductLocally({ ...savedRow, image_url: cleanImageUrl }, false);
        }
        await logPosAudit(supabase, profile.id, 'create_product', {
          product_id: savedRow?.id,
          name: payloadWithImage.name,
          stock_quantity: payloadWithImage.stock_quantity,
        });
        setSuccessMsg(`تمت إضافة الصنف: ${payloadWithImage.name}`);
      }

      setProductModalOpen(false);
      await onRefresh();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async () => {
    if (!deleteTarget || deletingProduct) return;
    setDeletingProduct(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const removeLocally = async (queueSync: boolean) => {
      const state = await loadOfflineWorkspace();
      state.products = state.products.filter((p) => p.id !== deleteTarget.id);
      state.auditLogs = [
        buildAuditLogEntry(profile.id, profile.full_name, 'delete_product', {
          product_id: deleteTarget.id,
          name: deleteTarget.name,
        }),
        ...state.auditLogs,
      ].slice(0, 1000);
      await saveOfflineWorkspace(state);
      if (queueSync) {
        await enqueueOfflineSyncOperation('delete_product', { id: deleteTarget.id });
      }
    };

    try {
      if (connectionMode === 'offline') {
        await removeLocally(true);
      } else {
        const { error } = await supabase.from('pos_products').delete().eq('id', deleteTarget.id);
        if (error) {
          if (isCloudFallbackError(error)) {
            await removeLocally(true);
          } else {
            const { error: deactivateErr } = await supabase
              .from('pos_products')
              .update({ is_active: false })
              .eq('id', deleteTarget.id);
            if (deactivateErr) throw error;
            await persistProductLocally({ ...deleteTarget, is_active: false }, false);
            setSuccessMsg(`تم تعطيل "${deleteTarget.name}" لارتباطه بفواتير سابقة.`);
            setDeleteTarget(null);
            await onRefresh();
            return;
          }
        } else {
          await removeLocally(false);
          await logPosAudit(supabase, profile.id, 'delete_product', {
            product_id: deleteTarget.id,
            name: deleteTarget.name,
          });
        }
      }
      setSuccessMsg(`تم حذف الصنف: ${deleteTarget.name}`);
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setDeletingProduct(false);
    }
  };

  const handleQuickStockAdjust = async (product: PosProduct, delta: number) => {
    const nextQty = Math.max(0, product.stock_quantity + delta);
    if (nextQty === product.stock_quantity) return;
    setUpdatingStockId(product.id);
    setErrorMsg(null);
    const updatedProduct = { ...product, stock_quantity: nextQty };

    try {
      if (connectionMode === 'offline') {
        await persistProductLocally(updatedProduct, true);
        await onRefresh();
        return;
      }

      const { error } = await supabase
        .from('pos_products')
        .update({ stock_quantity: nextQty })
        .eq('id', product.id);
      if (error) {
        if (isCloudFallbackError(error)) {
          await persistProductLocally(updatedProduct, true);
          await onRefresh();
          return;
        }
        throw error;
      }

      await persistProductLocally(updatedProduct, false);
      await logPosAudit(supabase, profile.id, 'adjust_stock', {
        product_id: product.id,
        name: product.name,
        old_qty: product.stock_quantity,
        new_qty: nextQty,
      });

      await onRefresh();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setUpdatingStockId(null);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCatName = sanitizeText(newCatName, 80);
    if (savingCategory || !cleanCatName) return;
    setSavingCategory(true);
    setErrorMsg(null);

    const saveCatLocal = async (cat: PosCategory, queueSync: boolean) => {
      const state = await loadOfflineWorkspace();
      state.categories.push(cat);
      state.auditLogs = [
        buildAuditLogEntry(profile.id, profile.full_name, 'create_category', {
          name: cat.name,
        }),
        ...state.auditLogs,
      ].slice(0, 1000);
      await saveOfflineWorkspace(state);
      if (queueSync) {
        await enqueueOfflineSyncOperation('create_category', { category: cat });
      }
    };

    try {
      if (connectionMode === 'offline') {
        await saveCatLocal(
          {
            id: `cat-${safeRandomUUID().slice(0, 8)}`,
            name: cleanCatName,
            color_code: newCatColor,
          },
          true
        );
      } else {
        const { data, error } = await supabase
          .from('pos_categories')
          .insert({
            name: cleanCatName,
            color_code: newCatColor,
          })
          .select('*')
          .single();
        if (error) {
          if (isCloudFallbackError(error)) {
            await saveCatLocal(
              {
                id: `cat-${safeRandomUUID().slice(0, 8)}`,
                name: cleanCatName,
                color_code: newCatColor,
              },
              true
            );
          } else {
            throw error;
          }
        } else if (data) {
          await saveCatLocal(data as PosCategory, false);
          await logPosAudit(supabase, profile.id, 'create_category', {
            name: cleanCatName,
          });
        }
      }

      setNewCatName('');
      setCategoryModalOpen(false);
      setSuccessMsg('تمت إضافة التصنيف بنجاح.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(translatePosError(err));
    } finally {
      setSavingCategory(false);
    }
  };

  return (
    <div className="animate-pos-view space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">
            المنتجات والمخزون
          </h1>
          <div className="text-xs sm:text-sm text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
            <span>إجمالي الأصناف: {summary.total}</span>
            <span aria-hidden="true">·</span>
            <span className={summary.low > 0 ? 'text-amber-700 font-semibold' : ''}>
              مخزون منخفض: {summary.low}
            </span>
            <span aria-hidden="true">·</span>
            <span className={summary.out > 0 ? 'text-red-700 font-semibold' : ''}>
              نافد: {summary.out}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCategoryModalOpen(true)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 text-xs sm:text-sm font-semibold flex items-center gap-2 touch-press whitespace-nowrap"
          >
            <FolderPlus className="w-4 h-4" />
            <span>تصنيف جديد</span>
          </button>
          <button
            type="button"
            onClick={openAddProduct}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-xs sm:text-sm font-semibold flex items-center gap-2 touch-press whitespace-nowrap"
          >
            <PackagePlus className="w-4 h-4" />
            <span>إضافة منتج</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          dir="auto"
          className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm break-words"
        >
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-xs underline">
            إخفاء
          </button>
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="بحث باسم المنتج أو الباركود..."
            className="w-full min-h-[44px] pr-10 pl-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="تصفية حسب التصنيف"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-white text-slate-700 text-xs sm:text-sm focus:outline-none focus:border-emerald-700"
          >
            <option value="all">كل التصنيفات</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onRefresh}
            aria-label="تحديث المخزون"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center touch-press"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Status Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        {(
          [
            { id: 'all', label: `الكل (${summary.total})` },
            { id: 'low', label: `مخزون منخفض (${summary.low})` },
            { id: 'out', label: `نافد (${summary.out})` },
            { id: 'inactive', label: `معطل (${summary.inactive})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStockFilter(tab.id)}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              stockFilter === tab.id
                ? 'bg-gradient-to-r from-[#064E3B] to-[#0F766E] text-white'
                : 'bg-white border border-[#E2E8F0] text-slate-700 hover:bg-slate-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Product Inventory List */}
      <div className="bg-white border border-[#E2E8F0] rounded-2xl shadow-xs overflow-hidden">
        {filteredProducts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            لا توجد منتجات مطابقة للتصفية الحالية.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredProducts.map((p) => {
              const cat = p.category_id ? categoryMap.get(p.category_id) : undefined;
              const isOut = p.stock_quantity <= 0;
              const isLow = !isOut && p.stock_quantity <= p.min_stock_alert;
              const busy = updatingStockId === p.id;

              return (
                <div
                  key={p.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 flex-1 flex items-start gap-3">
                    <ProductThumbnail
                      name={p.name}
                      imageUrl={p.image_url}
                      categoryName={cat?.name}
                      categoryColor={cat?.color_code}
                      className="w-16 aspect-[4/3] rounded-xl"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 truncate">
                          {p.name}
                        </span>
                        {!p.is_active && (
                          <span className="text-xs text-slate-400 shrink-0">
                            (معطل)
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex items-center gap-2 flex-wrap text-xs text-slate-500">
                        <span>{cat?.name || 'بدون تصنيف'}</span>
                        {p.barcode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span dir="ltr" className="font-mono-num">
                              {p.barcode}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num text-slate-800 font-semibold">
                          البيع: {formatMoney(p.sale_price, currency)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">
                          التكلفة: {formatMoney(p.cost_price, currency)}
                        </span>
                      </div>

                      {(isOut || isLow) && (
                        <div
                          className={`mt-1.5 inline-flex items-center gap-1 text-xs font-semibold ${
                            isOut ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>
                            {isOut
                              ? 'نفد من المخزون'
                              : `مخزون منخفض (الحد الأدنى ${p.min_stock_alert})`}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                    <div className="flex items-center gap-1 bg-slate-50 border border-[#E2E8F0] rounded-xl p-1">
                      <button
                        type="button"
                        disabled={busy || p.stock_quantity <= 0}
                        onClick={() => handleQuickStockAdjust(p, -1)}
                        aria-label="إنقاص المخزون 1"
                        className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white text-slate-700 disabled:opacity-40 flex items-center justify-center touch-press"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="min-w-[42px] text-center text-sm font-mono-num font-bold text-slate-900">
                        {p.stock_quantity}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleQuickStockAdjust(p, 1)}
                        aria-label="زيادة المخزون 1"
                        className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white text-slate-700 disabled:opacity-40 flex items-center justify-center touch-press"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => openEditProduct(p)}
                      aria-label={`تعديل ${p.name}`}
                      className="min-h-[42px] px-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1.5 touch-press"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>تعديل</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeleteTarget(p)}
                      aria-label={`حذف ${p.name}`}
                      className="min-h-[42px] min-w-[42px] rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 flex items-center justify-center touch-press"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Product Modal */}
      {productModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setProductModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] max-h-[92vh] overflow-y-auto animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2E8F0]">
              <h2 className="text-base font-bold text-slate-900">
                {formState.id ? 'تعديل المنتج' : 'إضافة منتج جديد'}
              </h2>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                aria-label="إغلاق"
                className="min-h-[44px] min-w-[44px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="p-5 space-y-4">
              {/* Product Image Upload / URL + Live Preview */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E2E8F0] space-y-3">
                <div className="flex items-center gap-3">
                  <ProductThumbnail
                    name={formState.name || 'صنف جديد'}
                    imageUrl={formState.image_url || null}
                    categoryName={
                      formState.category_id === CUSTOM_CATEGORY_VALUE
                        ? formState.custom_category_name
                        : categoryMap.get(formState.category_id)?.name || ''
                    }
                    categoryColor={categoryMap.get(formState.category_id)?.color_code || null}
                    className="w-24 aspect-[4/3] rounded-xl"
                  />
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="text-xs font-bold text-slate-800">
                      صورة المنتج (اختياري)
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={imageFileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleImageFileSelected}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingImage}
                        onClick={() => imageFileInputRef.current?.click()}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 touch-press"
                      >
                        <ImagePlus className="w-3.5 h-3.5 text-emerald-700" />
                        <span>{uploadingImage ? 'جاري التحضير...' : 'رفع صورة من الجهاز'}</span>
                      </button>
                      {formState.image_url && (
                        <button
                          type="button"
                          onClick={() => setFormState((s) => ({ ...s, image_url: '' }))}
                          className="min-h-[36px] px-2.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-100 text-slate-600 text-xs inline-flex items-center gap-1 touch-press"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>افتراضي</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    أو لصق رابط الصورة المباشر (URL)
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    placeholder="https://example.com/product.jpg"
                    value={formState.image_url.startsWith('data:') ? '' : formState.image_url}
                    onChange={(e) => setFormState((s) => ({ ...s, image_url: e.target.value }))}
                    className="w-full min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-slate-900 text-xs font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  اسم المنتج *
                </label>
                <input
                  type="text"
                  required
                  value={formState.name}
                  onChange={(e) => setFormState((s) => ({ ...s, name: e.target.value }))}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    الباركود
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={formState.barcode}
                    onChange={(e) => setFormState((s) => ({ ...s, barcode: e.target.value }))}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    التصنيف (يدعم أي نشاط)
                  </label>
                  <select
                    value={formState.category_id}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        category_id: e.target.value,
                        custom_category_name:
                          e.target.value === CUSTOM_CATEGORY_VALUE ? s.custom_category_name : '',
                      }))
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm bg-white text-slate-900 focus:outline-none focus:border-emerald-700"
                  >
                    <option value="">بدون تصنيف</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                    <option value={CUSTOM_CATEGORY_VALUE}>+ كتابة تصنيف جديد...</option>
                  </select>
                </div>
              </div>

              {formState.category_id === CUSTOM_CATEGORY_VALUE && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    اسم التصنيف الجديد *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="مثال: أدوية، ملابس، بقالة، مشروبات..."
                    value={formState.custom_category_name}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, custom_category_name: e.target.value }))
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-emerald-400 bg-emerald-50/30 text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    سعر التكلفة ({currency})
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    required
                    value={formState.cost_price}
                    onChange={(e) => setFormState((s) => ({ ...s, cost_price: e.target.value }))}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    سعر البيع ({currency}) *
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    required
                    value={formState.sale_price}
                    onChange={(e) => setFormState((s) => ({ ...s, sale_price: e.target.value }))}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    الكمية بالمخزون *
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    required
                    value={formState.stock_quantity}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, stock_quantity: e.target.value }))
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    حد تنبيه النقص
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    required
                    value={formState.min_stock_alert}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, min_stock_alert: e.target.value }))
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-mono-num focus:outline-none focus:border-emerald-700"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={formState.is_active}
                  onChange={(e) => setFormState((s) => ({ ...s, is_active: e.target.checked }))}
                  className="w-4 h-4 accent-emerald-700 rounded"
                />
                <span className="text-sm text-slate-800">
                  المنتج نشط ومتاح للبيع في الكاشير
                </span>
              </label>

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold disabled:opacity-60 touch-press"
                >
                  {savingProduct ? 'جاري الحفظ...' : 'حفظ المنتج'}
                </button>
                <button
                  type="button"
                  onClick={() => setProductModalOpen(false)}
                  className="min-h-[46px] px-4 rounded-xl border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Product Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4 animate-pos-backdrop"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-2xl border border-[#E2E8F0] p-5 space-y-4 animate-pos-view shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2 className="text-base font-bold text-slate-900">تأكيد حذف المنتج</h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                هل أنت متأكد من حذف{' '}
                <strong className="text-slate-900">{deleteTarget.name}</strong>؟
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={deletingProduct}
                onClick={handleDeleteProduct}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-red-700 hover:bg-red-800 text-white text-sm font-semibold disabled:opacity-60 touch-press"
              >
                {deletingProduct ? 'جاري الحذف...' : 'حذف نهائياً'}
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
              >
                تراجع
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Category Modal */}
      {categoryModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-pos-backdrop"
          onClick={() => setCategoryModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E8F0] p-5 animate-pos-sheet pb-safe shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-900">
                إضافة تصنيف جديد
              </h2>
              <button
                type="button"
                onClick={() => setCategoryModalOpen(false)}
                className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddCategory} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  اسم التصنيف *
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: مشروبات ساخنة أو أدوية أو مغسلة"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  اللون المميز
                </label>
                <div className="flex items-center gap-2">
                  {['#047857', '#0284C7', '#D97706', '#BE123C', '#4338CA', '#334155'].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewCatColor(c)}
                      aria-label={c}
                      className={`w-9 h-9 rounded-xl border-2 transition-transform ${
                        newCatColor === c
                          ? 'border-slate-900 scale-105'
                          : 'border-transparent'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
              <button
                type="submit"
                disabled={savingCategory}
                className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold disabled:opacity-60 touch-press"
              >
                {savingCategory ? 'جاري الإضافة...' : 'حفظ التصنيف'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
