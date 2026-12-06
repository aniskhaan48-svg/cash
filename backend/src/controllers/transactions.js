const prisma = require("../config/prisma");
const {
  getDeletedTransactionIds, getOpeningBalance, calculateBalances,
  recalculateCashboxBalances, toPlainJson, writeAudit,
} = require("../services/cashboxLedger");
const { financialWrite, inputError, positiveId, dateOnly, moneyCents, moneyString } = require("../services/financialWrites");

function parseTransaction(payload) {
  const amount = moneyCents(payload.amount);
  if (!["IN", "OUT"].includes(payload.type) || amount <= 0n) {
    throw inputError("بيانات العملية غير مكتملة أو غير صحيحة");
  }
  return {
    cashbox_id: positiveId(payload.cashbox_id),
    category_id: positiveId(payload.category_id),
    type: payload.type,
    amount: moneyString(amount),
    description: payload.description ? String(payload.description).trim() : null,
    transaction_date: dateOnly(payload.transaction_date),
  };
}

async function validateReferences(data, tx) {
  const [cashbox, category] = await Promise.all([
    tx.cashboxes.findUnique({ where: { id: data.cashbox_id } }),
    tx.categories.findUnique({ where: { id: data.category_id } }),
  ]);
  if (!cashbox || cashbox.is_active === false) throw inputError("الصندوق غير صالح");
  if (!category || category.is_active === false) throw inputError("التصنيف غير صالح");
  if (category.type !== (data.type === "IN" ? "INCOME" : "EXPENSE")) {
    throw inputError("التصنيف لا يتوافق مع نوع العملية");
  }
}

function transactionJson(row) {
  return {
    id: Number(row.id), type: row.type, amount: Number(row.amount),
    description: row.description, transaction_date: row.transaction_date,
    cashbox_id: Number(row.cashbox_id), category_id: Number(row.category_id),
    balance_after: Number(row.balance_after || 0),
  };
}

function fail(res, error) {
  if (!error.status) console.error("Transaction error:", error);
  return res.status(error.status || 500).json({ message: error.status ? error.message : "تعذر تنفيذ العملية، أعد المحاولة" });
}

const createTransaction = async (req, res) => {
  try {
    const data = parseTransaction(req.body);
    const result = await financialWrite(req, "transactions:create", [{ table: "cashboxes", id: data.cashbox_id }], async (tx) => {
      await validateReferences(data, tx);
      const transaction = await tx.transactions.create({ data: { ...data, created_by: positiveId(req.user.id) } });
      await writeAudit({ userId: req.user.id, action: "CREATE", tableName: "transactions", recordId: transaction.id, newValues: toPlainJson(transaction) }, tx);
      await recalculateCashboxBalances(data.cashbox_id, tx);
      const saved = await tx.transactions.findUnique({ where: { id: transaction.id } });
      return { status: 201, body: { message: "Transaction created", transaction: transactionJson(saved) } };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    return fail(res, error);
  }
};

const getTransactions = async (req, res) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const [transactions, deletedIds] = await Promise.all([
        tx.transactions.findMany({
          include: { cashboxes: true, categories: true, users: true },
          orderBy: [{ transaction_date: "desc" }, { id: "desc" }],
        }),
        getDeletedTransactionIds(tx),
      ]);
      const grouped = new Map();
      for (const row of transactions) {
        const key = String(row.cashbox_id);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
      }
      const balances = new Map();
      for (const [id, rows] of grouped) {
        const opening = await getOpeningBalance(id, tx);
        for (const [rowId, balance] of calculateBalances(rows, opening, deletedIds).balances) balances.set(rowId, balance);
      }
      return transactions.filter((row) => !deletedIds.has(String(row.id))).map((row) => ({
        ...transactionJson(row),
        cashbox: row.cashboxes.name_ar, category: row.categories.name_ar,
        created_by: row.users.full_name, balance_after: Number(balances.get(String(row.id))),
      }));
    }, { isolationLevel: "RepeatableRead", timeout: 30000 });
    return res.json(result);
  } catch (error) {
    return fail(res, error);
  }
};

async function changeTransaction(req, res, deleting) {
  try {
    const id = positiveId(req.params.id);
    const data = deleting ? null : parseTransaction(req.body);
    // Locate the locks first, then re-read the authoritative row under them.
    const located = await prisma.transactions.findUnique({ where: { id } });
    if (!located) throw inputError("الحركة غير موجودة", 404);
    const locks = [{ table: "cashboxes", id: located.cashbox_id }];
    if (data) locks.push({ table: "cashboxes", id: data.cashbox_id });
    const action = deleting ? "DELETE" : "UPDATE";
    const result = await financialWrite(req, `transactions:${action}:${id}`, locks, async (tx) => {
      const existing = await tx.transactions.findUnique({ where: { id } });
      const deletedIds = await getDeletedTransactionIds(tx);
      if (!existing || deletedIds.has(String(id))) throw inputError("الحركة غير موجودة أو محذوفة", 404);
      if (existing.cashbox_id !== located.cashbox_id) throw inputError("تغير صندوق الحركة، حدّث البيانات وأعد المحاولة", 409);
      let updated;
      if (data) {
        await validateReferences(data, tx);
        updated = await tx.transactions.update({ where: { id }, data });
      }
      await writeAudit({
        userId: req.user.id, action, tableName: "transactions", recordId: id,
        oldValues: toPlainJson(existing), newValues: deleting ? { deleted: true } : toPlainJson(updated),
      }, tx);
      await recalculateCashboxBalances(existing.cashbox_id, tx);
      if (updated && updated.cashbox_id !== existing.cashbox_id) await recalculateCashboxBalances(updated.cashbox_id, tx);
      if (deleting) return { status: 200, body: { message: "تم حذف الحركة مع الاحتفاظ بسجل المراجعة" } };
      const refreshed = await tx.transactions.findUnique({ where: { id } });
      return { status: 200, body: { message: "تم تعديل الحركة بنجاح", transaction: transactionJson(refreshed) } };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    return fail(res, error);
  }
}

module.exports = {
  createTransaction, getTransactions,
  updateTransaction: (req, res) => changeTransaction(req, res, false),
  deleteTransaction: (req, res) => changeTransaction(req, res, true),
};
