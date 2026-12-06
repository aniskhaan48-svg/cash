const express = require("express");
const prisma = require("../config/prisma");
const {
  getOpeningBalance,
  recalculateCashboxBalances,
  writeAudit,
} = require("../services/cashboxLedger");

const { financialWrite, inputError, positiveId, dateOnly, moneyCents, moneyString } = require("../services/financialWrites");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const [cashboxes, users] = await Promise.all([
      prisma.cashboxes.findMany({
        where: { is_active: true },
        orderBy: { id: "asc" },
      }),
      prisma.users.findMany({ select: { id: true, full_name: true, username: true } }),
    ]);
    const userMap = new Map(users.map((user) => [String(user.id), user.full_name || user.username]));

    const rows = await Promise.all(
      cashboxes.map(async (cashbox) => {
        const opening = await getOpeningBalance(cashbox.id);
        return {
          cashbox_id: Number(cashbox.id),
          cashbox_name: cashbox.name_ar,
          opening_balance: opening.amount,
          opening_date: opening.date,
          note: opening.note,
          is_locked: opening.exists,
          created_at: opening.createdAt,
          created_by: opening.createdBy,
          created_by_name: opening.createdBy ? userMap.get(String(opening.createdBy)) || `#${opening.createdBy}` : null,
        };
      })
    );

    return res.json(rows);
  } catch (error) {
    console.error("Opening Balance List Error:", error);
    return res.status(500).json({ message: "Server error" });
  }
});

router.post("/", async (req, res) => {
  try {
    const id = positiveId(req.body.cashbox_id);
    const amount = moneyCents(req.body.amount);
    if (amount < 0n) throw inputError("الرصيد الافتتاحي غير صحيح");
    if (!req.body.opening_date) throw inputError("تاريخ الرصيد الافتتاحي مطلوب");
    const openingDate = dateOnly(req.body.opening_date).toISOString().slice(0, 10);
    const result = await financialWrite(req, "opening-balances:create", [{ table: "cashboxes", id }], async (tx) => {
      const cashbox = await tx.cashboxes.findUnique({ where: { id } });
      if (!cashbox || cashbox.is_active === false) throw inputError("الصندوق غير موجود", 404);
      const existing = await getOpeningBalance(id, tx);
      if (existing.exists) throw inputError("تم تثبيت الرصيد الافتتاحي لهذا الصندوق مسبقًا", 409);
      await writeAudit({
        userId: req.user.id, action: "OPENING_BALANCE_SET", tableName: "cashboxes", recordId: id,
        newValues: { amount: moneyString(amount), opening_date: openingDate, note: String(req.body.note || "").trim(), locked: true },
      }, tx);
      const currentBalance = await recalculateCashboxBalances(id, tx);
      return { status: 201, body: {
        message: "تم تثبيت الرصيد الافتتاحي بنجاح", cashbox_id: Number(id),
        opening_balance: Number(moneyString(amount)), opening_date: openingDate, current_balance: currentBalance,
      } };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (!error.status) console.error("Opening Balance Save Error:", error);
    return res.status(error.status || 500).json({ message: error.status ? error.message : "تعذر حفظ الرصيد الافتتاحي" });
  }
});

module.exports = router;
