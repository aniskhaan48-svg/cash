const prisma = require("../config/prisma");
const { moneyCents, moneyString } = require("./financialWrites");

const toPlainJson = (value) =>
  JSON.parse(
    JSON.stringify(value, (_, item) => {
      if (typeof item === "bigint") return Number(item);
      if (item && typeof item === "object" && typeof item.toNumber === "function") {
        return item.toNumber();
      }
      return item;
    })
  );

const toDateOnly = (value) => {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
};

async function getDeletedTransactionIds(db = prisma) {
  const logs = await db.audit_logs.findMany({
    where: {
      table_name: "transactions",
      action: "DELETE",
    },
    select: { record_id: true },
  });

  return new Set(logs.map((log) => String(log.record_id)));
}

async function getOpeningBalance(cashboxId, db = prisma) {
  const log = await db.audit_logs.findFirst({
    where: {
      table_name: "cashboxes",
      record_id: BigInt(cashboxId),
      action: "OPENING_BALANCE_SET",
    },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
  });

  if (!log) {
    return {
      exists: false,
      amount: 0,
      date: null,
      note: "",
      createdAt: null,
      createdBy: null,
      auditId: null,
    };
  }

  let values = log.new_values;
  if (typeof values === "string") {
    try { values = JSON.parse(values); } catch { values = {}; }
  }
  if (!values || typeof values !== "object") values = {};

  return {
    exists: true,
    amount: Number(values.amount || 0),
    amountDecimal: String(values.amount || 0),
    date: toDateOnly(values.opening_date || values.date || log.created_at),
    note: String(values.note || ""),
    createdAt: log.created_at,
    createdBy: Number(log.user_id),
    auditId: Number(log.id),
  };
}

function isOnOrAfterOpening(transactionDate, opening) {
  if (!opening?.exists || !opening.date) return true;
  const txDate = toDateOnly(transactionDate);
  return Boolean(txDate && txDate >= opening.date);
}

async function writeAudit({ userId, action, tableName, recordId, oldValues = null, newValues = null }, db = prisma) {
  const data = {
    user_id: BigInt(userId),
    action,
    table_name: tableName,
    record_id: BigInt(recordId),
  };

  if (oldValues != null) data.old_values = toPlainJson(oldValues);
  if (newValues != null) data.new_values = toPlainJson(newValues);

  return db.audit_logs.create({ data });
}

function calculateBalances(transactions, opening, deletedIds) {
  let historicalRunning = 0n;
  let liveRunning = opening.exists ? moneyCents(opening.amountDecimal ?? opening.amount) : 0n;
  const balances = new Map();
  const ordered = [...transactions].sort((a, b) =>
    new Date(a.transaction_date) - new Date(b.transaction_date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  for (const transaction of ordered) {
    if (deletedIds.has(String(transaction.id))) continue;
    const amount = moneyCents(transaction.amount);
    const delta = transaction.type === "IN" ? amount : -amount;
    if (opening.exists && !isOnOrAfterOpening(transaction.transaction_date, opening)) {
      historicalRunning += delta;
      balances.set(String(transaction.id), moneyString(historicalRunning));
    } else {
      liveRunning += delta;
      balances.set(String(transaction.id), moneyString(liveRunning));
    }
  }
  return { balance: Number(moneyString(liveRunning)), balances };
}

async function recalculateCashboxBalances(cashboxId, db = prisma) {
  const [opening, deletedIds, transactions] = await Promise.all([
    getOpeningBalance(cashboxId, db),
    getDeletedTransactionIds(db),
    db.transactions.findMany({
      where: { cashbox_id: BigInt(cashboxId) },
      orderBy: [{ transaction_date: "asc" }, { id: "asc" }],
    }),
  ]);

  const { balance, balances } = calculateBalances(transactions, opening, deletedIds);
  for (const transaction of transactions) {
    if (deletedIds.has(String(transaction.id))) continue;
    const nextBalance = balances.get(String(transaction.id));
    if (moneyCents(transaction.balance_after || 0) !== moneyCents(nextBalance)) {
      await db.transactions.update({
        where: { id: transaction.id },
        data: { balance_after: nextBalance },
      });
    }
  }

  return balance;
}

async function getActiveTransactions({ cashboxId = null } = {}) {
  const [deletedIds, transactions] = await Promise.all([
    getDeletedTransactionIds(),
    prisma.transactions.findMany({
      where: cashboxId ? { cashbox_id: BigInt(cashboxId) } : {},
      orderBy: [{ transaction_date: "asc" }, { id: "asc" }],
    }),
  ]);

  return transactions.filter((transaction) => !deletedIds.has(String(transaction.id)));
}

module.exports = {
  getDeletedTransactionIds,
  getOpeningBalance,
  getActiveTransactions,
  isOnOrAfterOpening,
  recalculateCashboxBalances,
  calculateBalances,
  toPlainJson,
  toDateOnly,
  writeAudit,
};
