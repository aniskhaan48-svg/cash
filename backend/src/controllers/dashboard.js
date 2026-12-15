const { positiveId, moneyCents, moneyString, businessTodayKey, dateOnly } = require("../services/financialWrites");
const prisma = require("../config/prisma");
const {
  getDeletedTransactionIds,
  getOpeningBalance,
  isOnOrAfterOpening,
} = require("../services/cashboxLedger");

const dashboard = async (req, res) => {
  try {
    const { cashboxId } = req.query;

    const selectedCashboxId =
      cashboxId && cashboxId !== "all" ? Number(positiveId(cashboxId)) : null;
    const today = businessTodayKey();

    const cashboxWhere = selectedCashboxId
      ? { is_active: true, id: BigInt(selectedCashboxId) }
      : { is_active: true };

    const [cashboxes, allTransactions, deletedIds] = await Promise.all([
      prisma.cashboxes.findMany({ where: cashboxWhere, orderBy: { id: "asc" } }),
      prisma.transactions.findMany({
        where: {
          ...(selectedCashboxId ? { cashbox_id: BigInt(selectedCashboxId) } : {}),
          transaction_date: { lte: dateOnly(today) },
        },
        include: { cashboxes: true },
        orderBy: [{ transaction_date: "desc" }, { id: "desc" }],
      }),
      getDeletedTransactionIds(),
    ]);

    const openingByCashbox = new Map();
    const activeCashboxIds = new Set(cashboxes.map((box) => String(box.id)));
    await Promise.all(
      cashboxes.map(async (box) => {
        openingByCashbox.set(String(box.id), await getOpeningBalance(box.id));
      })
    );

    const activeTransactions = allTransactions.filter((transaction) => {
      if (!activeCashboxIds.has(String(transaction.cashbox_id))) return false;
      if (deletedIds.has(String(transaction.id))) return false;
      const opening = openingByCashbox.get(String(transaction.cashbox_id));
      return isOnOrAfterOpening(transaction.transaction_date, opening);
    });

    const number = cents => Number(moneyString(cents));
    let income = 0n;
    let expense = 0n;
    let openingTotal = 0n;
    const balances = new Map();
    const cashboxRows = cashboxes.map((box) => {
      const opening = openingByCashbox.get(String(box.id));
      const amount = opening?.exists && (!opening.date || opening.date <= today)
        ? moneyCents(opening.amountDecimal ?? opening.amount) : 0n;
      openingTotal += amount;
      balances.set(String(box.id), amount);
      return {
        id: Number(box.id), name: box.name_ar,
        openingBalance: number(amount), openingDate: opening?.date || null,
      };
    });

    // The query orders newest first. Accumulate oldest first, including same-day IDs.
    const balanceAfterMap = new Map();
    for (const transaction of [...activeTransactions].reverse()) {
      const key = String(transaction.cashbox_id);
      const amount = moneyCents(transaction.amount);
      const incoming = transaction.type === "IN";
      if (incoming) income += amount;
      else expense += amount;
      const next = balances.get(key) + (incoming ? amount : -amount);
      balances.set(key, next);
      balanceAfterMap.set(String(transaction.id), number(next));
    }

    const lastTransactions = activeTransactions.slice(0, 10).map((transaction) => ({
      id: Number(transaction.id),
      date: transaction.transaction_date,
      cashbox: transaction.cashboxes?.name_ar || "-",
      description: transaction.description || "-",
      debit: transaction.type === "IN" ? Number(transaction.amount) : null,
      credit: transaction.type === "OUT" ? Number(transaction.amount) : null,
      balanceAfter: Number(balanceAfterMap.get(String(transaction.id)) ?? transaction.balance_after ?? 0),
    }));

    return res.json({
      selectedCashboxId,
      openingBalance: number(openingTotal),
      currentBalance: number(openingTotal + income - expense),
      todayIncome: number(income),
      todayExpense: number(expense),
      todayTransactions: activeTransactions.length,
      cashboxes: cashboxRows.map(box => ({ ...box, balance: number(balances.get(String(box.id))) })),
      lastTransactions,
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error("Dashboard Error:", error);
    return res.status(500).json({ message: "Server error" });
  }
};

module.exports = dashboard;
