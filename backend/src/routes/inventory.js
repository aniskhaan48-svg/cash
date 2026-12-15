const express = require("express");
const prisma = require("../config/prisma");

const { financialWrite, inputError, positiveId, dateOnly, businessTodayKey } = require("../services/financialWrites");

const router = express.Router();

const toDateKey = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
};

const calculateStock = (movements = []) =>
  movements.reduce((total, movement) => {
    if (movement.movement_type === "IN") return total + Number(movement.quantity);
    if (movement.movement_type === "OUT") return total - Number(movement.quantity);
    return total;
  }, 0);

// A backdated issue is appended after other rows on its date. Every later
// running balance must still cover it, including withdrawals before a refill.
function availableAt(movements, date) {
  let balance = 0;
  let available = Infinity;
  for (const row of movements) {
    if (row.movement_date > date) available = Math.min(available, balance);
    balance += row.movement_type === "IN" ? row.quantity : -row.quantity;
  }
  return Math.min(available, balance);
}

router.get("/stock", async (req, res) => {
  try {
    const items = await prisma.items.findMany({
      include: { movements: { where: { movement_date: { lte: dateOnly() } } } },
      orderBy: { id: "asc" },
    });

    const result = items.map((item) => ({
      id: Number(item.id),
      name: item.name,
      unit: item.unit,
      stock: calculateStock(item.movements),
    }));

    return res.json(result);
  } catch (error) {
    console.error("Inventory Stock Error:", error);
    return res.status(500).json({ message: "Error loading stock" });
  }
});

router.get("/dashboard", async (req, res) => {
  try {
    const asOf = dateOnly(req.query.date);
    const selectedDate = toDateKey(asOf);

    const items = await prisma.items.findMany({
      include: {
        movements: {
          where: { movement_date: { lte: asOf } },
          orderBy: [{ movement_date: "desc" }, { id: "desc" }],
        },
      },
      orderBy: { id: "asc" },
    });

    const itemSummaries = items.map((item) => {
      let stock = 0;
      let todayIn = 0;
      let todayOut = 0;

      for (const movement of item.movements) {
        const qty = Number(movement.quantity || 0);
        if (movement.movement_type === "IN") stock += qty;
        if (movement.movement_type === "OUT") stock -= qty;

        if (toDateKey(movement.movement_date) === selectedDate) {
          if (movement.movement_type === "IN") todayIn += qty;
          if (movement.movement_type === "OUT") todayOut += qty;
        }
      }

      return {
        id: Number(item.id),
        name: item.name,
        unit: item.unit,
        stock,
        todayIn,
        todayOut,
        minStock: Number(item.min_stock || 0),
      };
    });

    const recentMovements = await prisma.stock_movements.findMany({
      where: { movement_date: { lte: asOf } },
      include: { item: true },
      orderBy: [{ movement_date: "desc" }, { id: "desc" }],
      take: 12,
    });

    const totals = itemSummaries.reduce(
      (acc, item) => {
        acc.currentStock += item.stock;
        acc.todayIn += item.todayIn;
        acc.todayOut += item.todayOut;
        return acc;
      },
      { currentStock: 0, todayIn: 0, todayOut: 0 }
    );

    return res.json({
      date: selectedDate,
      items: itemSummaries,
      totals,
      recentMovements: recentMovements.map((movement) => ({
        id: Number(movement.id),
        itemId: Number(movement.item_id),
        itemName: movement.item?.name || "-",
        unit: movement.item?.unit || "",
        type: movement.movement_type,
        quantity: Number(movement.quantity || 0),
        date: movement.movement_date,
        notes: movement.notes || "",
      })),
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error("Inventory Dashboard Error:", error);
    return res.status(500).json({ message: "Error loading inventory dashboard" });
  }
});

async function saveMovements(req, res, movementType) {
  try {
    // Accept the original single-item payload and the UI's atomic batch payload.
    const input = req.body.entries === undefined ? [req.body] : req.body.entries;
    if (!Array.isArray(input) || input.length === 0 || input.length > 500) throw inputError("أرسل من 1 إلى 500 صنف");
    const seen = new Set();
    const entries = input.map((row) => {
      if (!row || typeof row !== "object") throw inputError("بيانات الصنف غير صحيحة");
      const id = positiveId(row.item_id);
      const qty = Number(row.quantity);
      if (!Number.isSafeInteger(qty) || qty <= 0 || qty > 2147483647) throw inputError("الكمية يجب أن تكون عددًا صحيحًا موجبًا");
      if (seen.has(String(id))) throw inputError("الصنف مكرر في الطلب");
      seen.add(String(id));
      return { id, qty };
    });
    const date = dateOnly(req.body.movement_date);
    const result = await financialWrite(req, `inventory:${movementType}`, entries.map(({ id }) => ({ table: "items", id })), async (tx) => {
      for (const { id, qty } of entries) {
        const item = await tx.items.findUnique({
          where: { id },
          include: { movements: { orderBy: [{ movement_date: "asc" }, { id: "asc" }] } },
        });
        if (!item) throw inputError("الصنف غير موجود", 404);
        if (movementType === "OUT" && qty > availableAt(item.movements, date)) throw inputError("الكمية تتجاوز الرصيد المتاح في تاريخ الاستهلاك أو تؤدي إلى رصيد سالب لاحقًا");
      }
      await tx.stock_movements.createMany({ data: entries.map(({ id, qty }) => ({
        item_id: id, movement_type: movementType, quantity: qty, movement_date: date,
      })) });
      return { status: 200, body: { success: true, message: movementType === "IN" ? "Stock added successfully" : "Consumption saved successfully" } };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (!error.status) console.error("Inventory Save Error:", error);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : "تعذر حفظ حركة المخزون" });
  }
}

router.post("/consumption", (req, res) => saveMovements(req, res, "OUT"));
router.post("/stock-in", (req, res) => saveMovements(req, res, "IN"));

router.get("/report", async (req, res) => {
  try {
    const period = req.query.period === "monthly" ? "monthly" : "daily";
    const today = businessTodayKey();

    let startKey;
    let endKey;
    let label;

    if (period === "monthly") {
      const month = req.query.month ?? today.slice(0, 7);
      dateOnly(`${month}-01`);
      const [year, monthNumber] = month.split("-").map(Number);
      const end = new Date(Date.UTC(year, monthNumber, 0));
      startKey = `${month}-01`;
      endKey = end.toISOString().slice(0, 10);
      label = month;
    } else {
      const date = toDateKey(dateOnly(req.query.date));
      startKey = date;
      endKey = date;
      label = date;
    }

    const items = await prisma.items.findMany({
      include: {
        movements: {
          where: { movement_date: { lte: dateOnly(endKey) } },
          orderBy: [{ movement_date: "asc" }, { id: "asc" }],
        },
      },
      orderBy: { id: "asc" },
    });

    const itemReports = items.map((item) => {
      let openingStock = 0;
      let periodIn = 0;
      let periodOut = 0;
      const periodMovements = [];

      for (const movement of item.movements) {
        const dateKey = toDateKey(movement.movement_date);
        const qty = Number(movement.quantity || 0);
        const delta = movement.movement_type === "IN" ? qty : -qty;

        if (dateKey < startKey) {
          openingStock += delta;
          continue;
        }

        if (dateKey >= startKey && dateKey <= endKey) {
          if (movement.movement_type === "IN") periodIn += qty;
          if (movement.movement_type === "OUT") periodOut += qty;
          periodMovements.push(movement);
        }
      }

      let running = openingStock;
      const movementRows = periodMovements.map((movement) => {
        const qty = Number(movement.quantity || 0);
        running += movement.movement_type === "IN" ? qty : -qty;
        return {
          id: Number(movement.id),
          itemId: Number(item.id),
          itemName: item.name,
          unit: item.unit,
          type: movement.movement_type,
          quantity: qty,
          date: movement.movement_date,
          notes: movement.notes || "",
          balanceAfter: running,
        };
      });

      return {
        id: Number(item.id),
        name: item.name,
        unit: item.unit,
        openingStock,
        totalIn: periodIn,
        totalOut: periodOut,
        closingStock: openingStock + periodIn - periodOut,
        movements: movementRows,
      };
    });

    const totals = itemReports.reduce(
      (acc, item) => {
        acc.openingStock += item.openingStock;
        acc.totalIn += item.totalIn;
        acc.totalOut += item.totalOut;
        acc.closingStock += item.closingStock;
        acc.movementCount += item.movements.length;
        return acc;
      },
      { openingStock: 0, totalIn: 0, totalOut: 0, closingStock: 0, movementCount: 0 }
    );

    const movements = itemReports
      .flatMap((item) => item.movements)
      .sort((a, b) => {
        const dateDiff = b.date.getTime() - a.date.getTime();
        return dateDiff || b.id - a.id;
      });

    return res.json({
      period,
      label,
      from: startKey,
      to: endKey,
      items: itemReports.map(({ movements: _movements, ...item }) => item),
      totals,
      movements,
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error("Inventory Report Error:", error);
    return res.status(500).json({ message: "Error loading inventory report" });
  }
});

module.exports = router;
