const { dateOnly, positiveId, moneyCents, moneyString } = require("../services/financialWrites");
const prisma = require("../config/prisma");
const {
  getDeletedTransactionIds,
  getOpeningBalance,
  isOnOrAfterOpening,
  toPlainJson,
  toDateOnly,
} = require("../services/cashboxLedger");

const serialize = (value) => toPlainJson(value);

const getStatement = async (req, res) => {
  try {
    const { cashboxId, from, to } = req.query;

    if (!cashboxId || !from || !to) {
      return res.status(400).json({ message: "cashboxId, from and to are required" });
    }

    const id = positiveId(cashboxId);
    if (dateOnly(from) > dateOnly(to)) {
      return res.status(400).json({ message: "Invalid date range" });
    }

    const [cashbox, opening, deletedIds, transactions] = await Promise.all([
      prisma.cashboxes.findUnique({ where: { id: id } }),
      getOpeningBalance(cashboxId),
      getDeletedTransactionIds(),
      prisma.transactions.findMany({
        where: { cashbox_id: id },
        orderBy: [{ transaction_date: "asc" }, { id: "asc" }],
        include: { categories: true },
      }),
    ]);

    if (!cashbox) return res.status(404).json({ message: "Cashbox not found" });

    let running = opening.exists && (!opening.date || opening.date <= to) ? moneyCents(opening.amountDecimal ?? opening.amount) : 0n;
    let periodOpeningBalance = running;
    let openingCaptured = false;
    const rows = [];

    const activeTransactions = transactions.filter(
      (transaction) =>
        !deletedIds.has(String(transaction.id)) &&
        isOnOrAfterOpening(transaction.transaction_date, opening)
    );

    for (const transaction of activeTransactions) {
      const txDate = toDateOnly(transaction.transaction_date);
      if (!txDate) continue;
      if (txDate > to) break;

      if (txDate >= from && !openingCaptured) {
        periodOpeningBalance = running;
        openingCaptured = true;
      }

      const amount = moneyCents(transaction.amount);
      running += transaction.type === "IN" ? amount : -amount;

      if (txDate >= from && txDate <= to) {
        rows.push({
          ...serialize(transaction),
          runningBalance: Number(moneyString(running)),
          balance_after: Number(moneyString(running)),
        });
      }
    }

    if (!openingCaptured) periodOpeningBalance = running;

    // If the requested period begins before the fixed opening date, the ledger
    // officially starts on the opening date. We expose that date so the UI can explain it.
    return res.json({
      cashbox: { id: Number(cashbox.id), name_ar: cashbox.name_ar },
      fixedOpeningBalance: opening.exists ? opening.amount : 0,
      fixedOpeningDate: opening.date,
      openingBalance: Number(moneyString(periodOpeningBalance)),
      closingBalance: Number(moneyString(running)),
      transactions: rows,
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error("Statement Error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

module.exports = { getStatement };
