"use client";

import InventoryPdfButton from "./InventoryPdfButton";
import InventoryQuantity from "../../../components/InventoryQuantity";
import InventoryMovements from "../../../components/InventoryMovements";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "../../../components/Sidebar";
import { apiFetch } from "../../../lib/api";

const todayKey = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const qty = (value) => Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });

function SummaryRow({ name, values }) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td><InventoryQuantity value={values.openingStock} /></td>
      <td className="cb-stock-in"><InventoryQuantity value={values.totalIn} /></td>
      <td className="cb-stock-out"><InventoryQuantity value={values.totalOut} /></td>
      <td><InventoryQuantity value={values.closingStock} /></td>
    </tr>
  );
}

export default function InventoryReportsPage() {
  const router = useRouter();
  const [period, setPeriod] = useState("daily");
  const [date, setDate] = useState(todayKey());
  const [month, setMonth] = useState(todayKey().slice(0, 7));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadReport = (nextPeriod = period) => {
    const query = nextPeriod === "monthly"
      ? `period=monthly&month=${month}`
      : `period=daily&date=${date}`;
    return apiFetch(`/api/inventory/report?${query}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "تعذر تحميل التقرير");
        setData(result);
      })
      .catch((err) => setError(err.message || "تعذر تحميل تقرير المخزون"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let user = {};
    try { user = JSON.parse(localStorage.getItem("user") || "{}"); } catch {}
    if (!["CEO", "MANAGER", "STORE_KEEPER"].includes(user.role)) {
      router.replace("/dashboard");
      return;
    }
    loadReport("daily");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const refreshReport = () => {
    setLoading(true);
    setError("");
    loadReport();
  };

  const exportExcel = async () => {
    if (!data) return;
    const XLSXModule = await import("xlsx");
    const XLSX = XLSXModule.default || XLSXModule;
    const rows = [
      [data.period === "daily" ? "التقرير اليومي للمخزون" : "التقرير الشهري للمخزون"],
      ["الفترة", `${data.from} إلى ${data.to}`],
      [],
      ["الصنف", "رصيد أول الفترة", "الإدخال", "الاستهلاك", "رصيد آخر الفترة"],
      ...(data.items || []).map((item) => [item.name, item.openingStock, item.totalIn, item.totalOut, item.closingStock]),
      ["الإجمالي", data.totals.openingStock, data.totals.totalIn, data.totals.totalOut, data.totals.closingStock],
      [],
      ["تفاصيل الحركة"],
      ["التاريخ", "الصنف", "نوع الحركة", "الكمية", "الرصيد بعد الحركة"],
      ...(data.movements || []).map((movement) => [
        movement.date.slice(0, 10),
        movement.itemName,
        movement.type === "IN" ? "إدخال" : "استهلاك",
        movement.quantity,
        movement.balanceAfter,
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = [{ wch: 24 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 20 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "تقرير المخزون");
    XLSX.writeFile(wb, `inventory-${data.period}-${data.label}.xlsx`);
  };

  return (
    <div className="cb-shell" dir="rtl">
      <Sidebar />
      <main className="cb-dashboard cb-warehouse-dashboard">
        <header className="cb-topbar">
          <div>
            <h1 className="cb-welcome-title">تقارير المخزون</h1>
            <p className="cb-welcome-subtitle">التقرير اليومي والشهري للكروت والأساور وحركة الإدخال والاستهلاك</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={exportExcel} disabled={!data} className="cb-outline-button">تصدير Excel</button>
            <InventoryPdfButton data={data} disabled={loading} />
          </div>
        </header>

        <section className="cb-panel mb-5">
          <div className="cb-panel-body">
            <div className="flex gap-2 flex-wrap mb-4">
              <button type="button" onClick={() => setPeriod("daily")} className={`px-5 py-2 rounded-lg font-bold border ${period === "daily" ? "bg-[#4b4a24] text-white border-[#4b4a24]" : "bg-white border-[#d8c9aa]"}`}>تقرير يومي</button>
              <button type="button" onClick={() => setPeriod("monthly")} className={`px-5 py-2 rounded-lg font-bold border ${period === "monthly" ? "bg-[#4b4a24] text-white border-[#4b4a24]" : "bg-white border-[#d8c9aa]"}`}>تقرير شهري</button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 items-end">
              <div>
                <label className="block mb-2 font-bold">{period === "daily" ? "اليوم" : "الشهر"}</label>
                {period === "daily" ? (
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full border rounded-lg p-3" />
                ) : (
                  <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-full border rounded-lg p-3" />
                )}
              </div>
              <button type="button" onClick={refreshReport} disabled={loading} className="rounded-lg bg-[#c28b2c] hover:bg-[#a87722] text-white font-bold px-8 py-3">{loading ? "جاري التحميل..." : "عرض التقرير"}</button>
            </div>
            {error && <div className="mt-4 rounded-lg bg-red-50 text-red-800 p-3 font-bold">{error}</div>}
          </div>
        </section>

        {data && (
          <>
            <section className="cb-panel mb-5">
              <div className="cb-panel-body">
                <div className="cb-panel-head">
                  <div>
                    <h2 className="cb-panel-title">{data.period === "daily" ? "ملخص المخزون اليومي" : "ملخص المخزون الشهري"}</h2>
                    <p className="cb-panel-subtitle">من <bdi dir="ltr">{data.from}</bdi> إلى <bdi dir="ltr">{data.to}</bdi></p>
                  </div>
                </div>
                <div className="cb-stock-scroll">
                  <table className="cb-stock-table" aria-label="ملخص أرصدة المخزون">
                    <thead>
                      <tr>
                        <th scope="col">الصنف</th>
                        <th scope="col">رصيد أول الفترة</th>
                        <th scope="col">الإدخال</th>
                        <th scope="col">الاستهلاك</th>
                        <th scope="col">رصيد آخر الفترة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((item) => <SummaryRow key={item.id} name={item.name} values={item} />)}
                    </tbody>
                    <tfoot>
                      <SummaryRow name="الإجمالي" values={data.totals} />
                    </tfoot>
                  </table>
                </div>
              </div>
            </section>

            <section className="cb-panel">
              <div className="cb-panel-body">
                <div className="cb-panel-head flex-wrap">
                  <h2 className="cb-panel-title">حركة المخزون</h2>
                  <div className="font-bold">عدد الحركات: {qty(data.totals.movementCount)}</div>
                </div>
                <InventoryMovements movements={data.movements} showBalance />
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
