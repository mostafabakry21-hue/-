import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowUpLeft,
  Cloud,
  CloudOff,
  FileText,
  Package,
  RefreshCw,
  ShieldAlert,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  formatMoney,
  formatNumber,
  type AppTab,
  type ConnectionMode,
  type PosInvoice,
  type PosInvoiceItem,
  type PosProduct,
  type PosProfile,
  type PosShift,
} from '../types/pos';

interface DashboardScreenProps {
  profile: PosProfile;
  products: PosProduct[];
  invoices: PosInvoice[];
  invoiceItems: PosInvoiceItem[];
  activeShift: PosShift | null;
  currency: string;
  connectionMode: ConnectionMode;
  pendingSyncCount: number;
  syncing: boolean;
  onSyncNow: () => void;
  onNavigate: (tab: AppTab) => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  profile,
  products,
  invoices,
  invoiceItems,
  activeShift,
  currency,
  connectionMode,
  pendingSyncCount,
  syncing,
  onSyncNow,
  onNavigate,
}) => {
  const isAuthorizedAdmin = profile?.role === 'admin' && Boolean(profile?.is_active);
  const safeProducts = products ?? [];
  const safeInvoices = invoices ?? [];
  const safeInvoiceItems = invoiceItems ?? [];

  const productMap = useMemo(() => {
    const map = new Map<string, PosProduct>();
    for (const p of safeProducts) {
      if (p?.id) map.set(p.id, p);
    }
    return map;
  }, [safeProducts]);

  const metrics = useMemo(() => {
    const toLocalDateKey = (dateVal: Date | string) => {
      const d = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const todayKey = toLocalDateKey(new Date());
    const todayInvoices = safeInvoices.filter((inv) => {
      const created = typeof inv?.created_at === 'string' ? toLocalDateKey(inv.created_at) : '';
      return Boolean(created && created === todayKey);
    });

    const completedToday = todayInvoices.filter((inv) => inv?.status === 'completed');
    const voidedToday = todayInvoices.filter((inv) => inv?.status === 'voided');

    let todaySales = 0;
    let cashSales = 0;
    let cardSales = 0;
    let totalDiscountsToday = 0;

    const completedIds = new Set<string>();
    for (const inv of completedToday) {
      completedIds.add(String(inv.id));
      const amt = Number(inv.total) || 0;
      todaySales += amt;
      totalDiscountsToday += Number(inv.discount) || 0;
      if (inv.payment_method === 'cash') cashSales += amt;
      else cardSales += amt;
    }

    const completedAllIds = new Set(
      safeInvoices.filter((i) => i?.status === 'completed').map((i) => String(i.id))
    );

    let todayCost = 0;
    let todaySubtotalFromItems = 0;

    const topProductAgg = new Map<
      string,
      { productId: string; name: string; qty: number; revenue: number }
    >();

    for (const item of safeInvoiceItems) {
      if (!item) continue;
      const invId = String(item.invoice_id ?? '');
      const prod = productMap.get(item.product_id);
      const unitCost = Number(item.cost_price ?? prod?.cost_price ?? 0) || 0;
      const qty = Number(item.quantity) || 0;
      const lineTotal = Number(item.total_price) || 0;

      if (completedIds.has(invId)) {
        todayCost += unitCost * qty;
        todaySubtotalFromItems += lineTotal;
      }

      if (completedAllIds.has(invId)) {
        const key = String(item.product_id ?? '');
        if (!key) continue;
        const existing = topProductAgg.get(key);
        const label = item.product_name || prod?.name || 'صنف';
        if (existing) {
          existing.qty += qty;
          existing.revenue += lineTotal;
        } else {
          topProductAgg.set(key, {
            productId: key,
            name: label,
            qty,
            revenue: lineTotal,
          });
        }
      }
    }

    const todayNetProfit =
      todaySubtotalFromItems > 0
        ? Math.max(0, todaySubtotalFromItems - todayCost - totalDiscountsToday)
        : Math.max(0, todaySales * 0.35);

    const lowStockProducts = safeProducts
      .filter(
        (p) =>
          p &&
          p.is_active &&
          (Number(p.stock_quantity) || 0) <= (Number(p.min_stock_alert) || 0)
      )
      .sort((a, b) => (Number(a.stock_quantity) || 0) - (Number(b.stock_quantity) || 0));

    const outOfStockCount = lowStockProducts.filter(
      (p) => (Number(p.stock_quantity) || 0) <= 0
    ).length;

    const topSelling = Array.from(topProductAgg.values())
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
      .slice(0, 5);

    return {
      todaySales,
      cashSales,
      cardSales,
      completedCount: completedToday.length,
      voidedCount: voidedToday.length,
      todayNetProfit,
      lowStockProducts,
      outOfStockCount,
      topSelling,
    };
  }, [safeInvoices, safeInvoiceItems, safeProducts, productMap]);

  if (!isAuthorizedAdmin) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center max-w-md mx-auto my-8">
        <ShieldAlert className="w-8 h-8 text-amber-600 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">صلاحية غير متاحة</h2>
        <p className="text-sm text-slate-500 mt-1">
          لوحة التحكم وصافي الأرباح والتقارير المالية متاحة لمدير النظام فقط.
        </p>
      </div>
    );
  }

  const maxTopQty = metrics.topSelling[0]?.qty || 1;

  return (
    <div className="animate-pos-view space-y-5 pb-6">
      {/* Page Header & Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
            لوحة التحكم الرئيسية
          </h1>
          <div className="text-xs sm:text-sm text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
            <span>مرحباً، {profile.full_name}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                activeShift
                  ? 'text-emerald-700 font-semibold'
                  : 'text-amber-700 font-semibold'
              }
            >
              {activeShift ? 'الوردية مفتوحة الآن' : 'لا توجد وردية مفتوحة'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pendingSyncCount > 0 && (
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncing}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs sm:text-sm font-semibold flex items-center gap-2 touch-press whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>مزامنة السحابة ({pendingSyncCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onNavigate('pos')}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-xs sm:text-sm font-semibold flex items-center gap-2 shadow-sm shadow-emerald-950/20 touch-press whitespace-nowrap"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>فتح شاشة الكاشير</span>
          </button>
        </div>
      </div>

      {/* Sync / Connection Banner */}
      <div
        className={`rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
          connectionMode === 'cloud'
            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
            : 'bg-slate-100 border-[#E2E8F0] text-slate-800'
        }`}
      >
        <div className="flex items-center gap-2.5 text-xs sm:text-sm">
          {connectionMode === 'cloud' ? (
            <Cloud className="w-4 h-4 text-emerald-700 shrink-0" />
          ) : (
            <CloudOff className="w-4 h-4 text-amber-700 shrink-0" />
          )}
          <span>
            {connectionMode === 'cloud'
              ? 'النظام متصل حالياً بقاعدة البيانات السحابية (Supabase) مع حفظ نسخة احتياطية محلية.'
              : 'أنت تعمل الآن في الوضع المحلي السريع (Offline-First) — جميع المبيعات والمنتجات تُحفظ تلقائياً في المتصفح وتُزامن عند الاتصال.'}
          </span>
        </div>

        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 touch-press whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? 'جاري المزامنة...' : 'فحص ومزامنة'}</span>
        </button>
      </div>

      {/* 4 KPI Summary Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>إجمالي مبيعات اليوم</span>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-2xl font-extrabold text-slate-900 font-mono-num">
            {formatMoney(metrics.todaySales, currency)}
          </div>
          <div className="text-xs text-slate-500 font-mono-num">
            نقدي: {formatMoney(metrics.cashSales, currency)} · شبكة: {formatMoney(metrics.cardSales, currency)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>فواتير اليوم</span>
            <FileText className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-2xl font-extrabold text-slate-900 font-mono-num">
            {formatNumber(metrics.completedCount)}
          </div>
          <div className="text-xs text-slate-500">
            فواتير مكتملة {metrics.voidedCount > 0 ? `· مرتجعات اليوم: ${metrics.voidedCount}` : 'بدون مرتجعات اليوم'}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>صافي الأرباح (اليوم)</span>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-2xl font-extrabold text-emerald-800 font-mono-num">
            {formatMoney(metrics.todayNetProfit, currency)}
          </div>
          <div className="text-xs text-slate-500">
            بعد خصم التكلفة والخصومات
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 shadow-xs space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>تنبيهات نواقص المخزون</span>
            <AlertTriangle
              className={`w-4 h-4 ${
                metrics.lowStockProducts.length > 0
                  ? 'text-amber-600'
                  : 'text-emerald-700'
              }`}
            />
          </div>
          <div
            className={`text-2xl font-extrabold font-mono-num ${
              metrics.lowStockProducts.length > 0
                ? 'text-amber-700'
                : 'text-slate-900'
            }`}
          >
            {formatNumber(metrics.lowStockProducts.length)}
          </div>
          <div className="text-xs text-slate-500">
            {metrics.outOfStockCount > 0
              ? `منها ${metrics.outOfStockCount} صنف نافد تماماً`
              : 'جميع الأصناف متوفرة بشكل جيد'}
          </div>
        </div>
      </section>

      {/* 2-Column Analytical Breakdown */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Top Selling Products */}
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-2xl shadow-xs flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">أكثر المنتجات مبيعاً</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                حسب الكميات المباعة في الفواتير المكتملة
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="text-xs font-semibold text-emerald-800 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
            >
              <span>التقارير والفواتير</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 flex-1">
            {metrics.topSelling.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                لا توجد مبيعات مسجلة بعد لعرض الأكثر مبيعاً.
              </div>
            ) : (
              <div className="space-y-4">
                {metrics.topSelling.map((item, idx) => {
                  const pct = Math.max(8, Math.round((item.qty / maxTopQty) * 100));
                  return (
                    <div key={item.productId} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono-num text-xs font-bold text-slate-400 w-5">
                            0{idx + 1}
                          </span>
                          <span className="font-semibold text-slate-900 truncate">
                            {item.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 text-xs shrink-0 font-mono-num">
                          <span className="text-slate-600">
                            {formatNumber(item.qty)} وحدة
                          </span>
                          <span className="font-bold text-slate-900">
                            {formatMoney(item.revenue, currency)}
                          </span>
                        </div>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-l from-[#064E3B] to-[#0F766E] rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Low Stock Alerts */}
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-2xl shadow-xs flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">تنبيهات نواقص المخزون</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                الأصناف التي وصلت للحد الأدنى أو نفدت
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="text-xs font-semibold text-emerald-800 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
            >
              <span>إدارة المخزون</span>
              <ArrowUpLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 flex-1">
            {metrics.lowStockProducts.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
                <Package className="w-7 h-7 text-emerald-700" />
                <span>المخزون مكتمل ولا توجد نواقص حالياً.</span>
              </div>
            ) : (
              metrics.lowStockProducts.slice(0, 6).map((prod) => {
                const isOut = prod.stock_quantity <= 0;
                return (
                  <div
                    key={prod.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">
                        {prod.name}
                      </div>
                      <div className="text-xs text-slate-500 font-mono-num mt-0.5">
                        الحد الأدنى: {prod.min_stock_alert}
                      </div>
                    </div>
                    <div className="text-left shrink-0">
                      <span
                        className={`text-xs font-bold font-mono-num ${
                          isOut ? 'text-red-700' : 'text-amber-700'
                        }`}
                      >
                        {isOut ? 'نافد (0)' : `متبقي ${prod.stock_quantity}`}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
