const { createHash } = require("node:crypto");
const prisma = require("../config/prisma");

function inputError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function positiveId(value) {
  if (!/^[1-9]\d*$/.test(String(value))) throw inputError("المعرف غير صحيح");
  const id = BigInt(value);
  if (id > 9223372036854775807n) throw inputError("المعرف غير صحيح");
  return id;
}

function businessTodayKey() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Riyadh" }).format(new Date());
}

function dateOnly(value) {
  const key = value ?? businessTodayKey();
  const date = new Date(`${key}T00:00:00.000Z`);
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(key) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== key) {
    throw inputError("التاريخ غير صحيح");
  }
  return date;
}

function moneyCents(value) {
  const text = String(value);
  if (!/^-?\d{1,16}(?:\.\d{1,2})?$/.test(text)) throw inputError("المبلغ غير صحيح، يسمح بمنزلتين عشريتين");
  const [whole, fraction = ""] = text.replace(/^-/, "").split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return text.startsWith("-") ? -cents : cents;
}

function moneyString(cents) {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

// Locks live parent rows in a stable order. Read Committed ensures reads after
// waiting for a lock see the preceding writer's committed changes on TiDB.
async function financialWrite(req, scope, locks, work) {
  const key = req.headers?.["idempotency-key"];
  if (key && !/^[A-Za-z0-9_-]{16,100}$/.test(key)) throw inputError("مفتاح الطلب غير صحيح");
  const fingerprint = createHash("sha256").update(JSON.stringify({ scope, body: req.body })).digest("hex");
  const userId = positiveId(req.user.id);
  const resources = [...new Set(locks.map(({ table, id }) => {
    if (!["cashboxes", "items", "treasury_accounts", "treasury_entries"].includes(table)) throw new Error("Unsupported lock table");
    return `${table}:${positiveId(id)}`;
  }))].sort((a, b) => {
    const [aTable, aId] = a.split(":");
    const [bTable, bId] = b.split(":");
    return aTable.localeCompare(bTable) || (BigInt(aId) < BigInt(bId) ? -1 : 1);
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        if (key) {
          await tx.$executeRaw`
            INSERT INTO write_requests (user_id, request_key, fingerprint)
            VALUES (${userId}, ${key}, ${fingerprint})
            ON DUPLICATE KEY UPDATE request_key = request_key
          `;
          const [previous] = await tx.$queryRaw`
            SELECT fingerprint, response_status, response_body FROM write_requests
            WHERE user_id = ${userId} AND request_key = ${key} FOR UPDATE
          `;
          if (previous.fingerprint !== fingerprint) throw inputError("تم استخدام مفتاح الطلب لبيانات مختلفة", 409);
          if (previous.response_status != null) {
            return {
              status: Number(previous.response_status),
              body: typeof previous.response_body === "string" ? JSON.parse(previous.response_body) : previous.response_body,
            };
          }
        }
        for (const resource of resources) {
          const [table, id] = resource.split(":");
          await tx.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = ? FOR UPDATE`, BigInt(id));
        }
        const result = await work(tx);
        if (key) {
          await tx.$executeRaw`
            UPDATE write_requests SET response_status = ${result.status}, response_body = ${JSON.stringify(result.body)}
            WHERE user_id = ${userId} AND request_key = ${key}
          `;
        }
        return result;
      }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 30000 });
    } catch (error) {
      const retryable = error.code === "P2034" ||
        (error.code === "P2010" && ["1213", "1205", "9007"].includes(String(error.meta?.code)));
      if (!retryable) throw error;
      if (attempt === 2) throw inputError("تعارض متزامن، أعد إرسال الطلب نفسه", 503);
    }
  }
}

module.exports = { financialWrite, inputError, positiveId, dateOnly, businessTodayKey, moneyCents, moneyString };
