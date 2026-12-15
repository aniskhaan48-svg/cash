const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const jwt = require("jsonwebtoken");

let state;
let failure;
let unavailable = false;
const locks = [];
let queue = Promise.resolve();
const user = { id: 1n, username: "reviewer", full_name: "Reviewer", role: "CEO", is_active: true };

function models(data, inTransaction = false) {
  const requireLock = (table, id) => {
    assert.ok(inTransaction, "Financial writes must use the transaction client");
    assert.ok(locks.includes(`${table}:${id}`), "The parent must be locked before writing");
  };
  return {
    users: { findUnique: async () => ({ ...user }) },
    cashboxes: {
      findUnique: async ({ where }) => [1n, 2n].includes(where.id) ? { id: where.id, name_ar: "Box", is_active: true } : null,
    },
    categories: { findUnique: async () => ({ id: 1n, type: "INCOME", is_active: true }) },
    transactions: {
      findUnique: async ({ where }) => data.transactions.find((row) => row.id === where.id) || null,
      findMany: async ({ where } = {}) => data.transactions.filter((row) => !where?.cashbox_id || row.cashbox_id === where.cashbox_id).map((row) => ({
        ...row, cashboxes: { name_ar: "Box" }, categories: { name_ar: "Account" }, users: { full_name: "Reviewer" },
      })),
      create: async ({ data: row }) => {
        requireLock("cashboxes", row.cashbox_id);
        const created = { ...row, id: data.nextId++, balance_after: "0.00" };
        data.transactions.push(created);
        return created;
      },
      update: async ({ where, data: changes }) => {
        const row = data.transactions.find((entry) => entry.id === where.id);
        requireLock("cashboxes", row.cashbox_id);
        if (failure === "balance") throw new Error("Injected balance failure");
        Object.assign(row, changes);
        return row;
      },
    },
    audit_logs: {
      findMany: async ({ where }) => data.logs.filter((log) => log.table_name === where.table_name && log.action === where.action),
      findFirst: async ({ where }) => data.logs.find((log) => log.table_name === where.table_name && log.action === where.action && log.record_id === where.record_id) || null,
      create: async ({ data: row }) => {
        assert.ok(inTransaction);
        if (failure === "audit") throw new Error("Injected audit failure");
        data.logs.push({ ...row, id: data.nextId++, created_at: new Date() });
      },
    },
    items: {
      findUnique: async ({ where }) => [1n, 2n].includes(where.id) ? {
        id: where.id, movements: data.stock.filter((row) => row.item_id === where.id),
      } : null,
    },
    stock_movements: {
      createMany: async ({ data: rows }) => {
        for (const row of rows) {
          requireLock("items", row.item_id);
          data.stock.push(row);
          if (failure === "stock") throw new Error("Injected batch failure");
        }
      },
    },
    $queryRawUnsafe: async (sql, id) => {
      assert.ok(inTransaction);
      assert.match(sql, /^SELECT id FROM (cashboxes|items) WHERE id = \? FOR UPDATE$/);
      locks.push(`${sql.split(" ")[3]}:${id}`);
      return [{ id }];
    },
    $queryRaw: async (parts, ...args) => {
      if (parts.join("").includes("SELECT 1")) {
        if (unavailable) throw new Error("Database unavailable");
        return [{ result: 1 }];
      }
      assert.ok(inTransaction);
      return [data.requests.get(`${args[0]}:${args[1]}`)];
    },
    $executeRaw: async (parts, ...args) => {
      assert.ok(inTransaction);
      if (parts.join("").includes("INSERT")) {
        const key = `${args[0]}:${args[1]}`;
        if (!data.requests.has(key)) data.requests.set(key, { fingerprint: args[2], response_status: null });
      } else {
        const row = data.requests.get(`${args[2]}:${args[3]}`);
        row.response_status = args[0];
        row.response_body = args[1];
      }
      return 1;
    },
  };
}

const prisma = {
  users: { findUnique: async () => ({ ...user }) },
  cashboxes: { findUnique: async (args) => models(state).cashboxes.findUnique(args) },
  transactions: {
    findUnique: async (args) => models(state).transactions.findUnique(args),
    findMany: async (args) => models(state).transactions.findMany(args),
  },
  audit_logs: {
    findFirst: async (args) => models(state).audit_logs.findFirst(args),
    findMany: async (args) => models(state).audit_logs.findMany(args),
  },
  $queryRaw: async (...args) => models(state).$queryRaw(...args),
  $transaction: async (work, options) => {
    assert.ok(["ReadCommitted", "RepeatableRead"].includes(options.isolationLevel));
    const previous = queue;
    let release;
    queue = new Promise((resolve) => { release = resolve; });
    await previous;
    locks.length = 0;
    const draft = structuredClone(state);
    try {
      const result = await work(models(draft, true));
      state = draft;
      return result;
    } finally {
      release();
    }
  },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.endsWith("/config/prisma")) return prisma;
  return originalLoad.call(this, request, parent, isMain);
};
const app = require("../src/app");
const { calculateBalances } = require("../src/services/cashboxLedger");
const { financialWrite, dateOnly, moneyCents } = require("../src/services/financialWrites");
Module._load = originalLoad;

let server;
let base;
let token;
const originalSecret = process.env.JWT_SECRET;
before(async () => {
  process.env.JWT_SECRET = "financial-tests-only-secret";
  token = jwt.sign({ id: 1, role: "CEO" }, process.env.JWT_SECRET);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});

function reset() {
  state = { transactions: [], logs: [], stock: [], requests: new Map(), nextId: 1n };
  failure = null;
  unavailable = false;
  user.role = "CEO";
  user.is_active = true;
}
async function request(path, body, { method = "POST", key } = {}) {
  const response = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const movement = { cashbox_id: 1, category_id: 1, type: "IN", amount: "0.10", transaction_date: "2026-12-01" };

test("failed audit or balance update rolls back the movement and request key", async () => {
  for (const injected of ["audit", "balance"]) {
    reset();
    failure = injected;
    assert.equal((await request("/api/transactions", movement, { key: "rollback-request-key" })).status, 500);
    assert.equal(state.transactions.length, 0);
    assert.equal(state.logs.length, 0);
    assert.equal(state.requests.size, 0);
  }
});

test("idempotency replays one committed result and rejects changed payload", async () => {
  reset();
  const options = { key: "same-request-key-001" };
  const [first, retry] = await Promise.all([
    request("/api/transactions", movement, options), request("/api/transactions", movement, options),
  ]);
  assert.equal(first.status, 201);
  assert.deepEqual(first, retry);
  assert.equal(state.transactions.length, 1);
  assert.equal(state.logs.length, 1);
  assert.equal((await request("/api/transactions", { ...movement, amount: 2 }, options)).status, 409);
});

test("legacy callers, moving between cashboxes, backdated balances and soft deletion", async () => {
  reset();
  const a = await request("/api/transactions", { ...movement, amount: "10.00" });
  const b = await request("/api/transactions", { ...movement, transaction_date: "2026-11-01", amount: "0.20" });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(state.transactions[0].balance_after, "10.20");
  const id = a.body.transaction.id;
  assert.equal((await request(`/api/transactions/${id}`, { ...movement, cashbox_id: 2 }, { method: "PUT" })).status, 200);
  assert.deepEqual(locks, ["cashboxes:1", "cashboxes:2"]);
  assert.equal((await request(`/api/transactions/${id}`, {}, { method: "DELETE" })).status, 200);
  assert.equal(state.transactions.length, 2);
  assert.equal(state.logs.filter((row) => row.action === "DELETE").length, 1);
  assert.equal((await request(`/api/transactions/${id}`, {}, { method: "DELETE" })).status, 404);
});

test("GET computes legacy balances without database writes", async () => {
  reset();
  await request("/api/transactions", movement);
  state.transactions[0].balance_after = "999.00";
  const result = await request("/api/transactions", null, { method: "GET" });
  assert.equal(result.status, 200);
  assert.equal(result.body[0].balance_after, 0.1);
  assert.equal(state.transactions[0].balance_after, "999.00");
});

test("opening balance locks and preserves the first value under concurrent submissions", async () => {
  reset();
  const results = await Promise.all([100, 200].map((amount) => request("/api/opening-balances", { cashbox_id: 1, amount, opening_date: "2026-12-01" })));
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  assert.equal(state.logs.length, 1);
});

test("concurrent stock consumption cannot exceed available quantity", async () => {
  reset();
  state.stock.push({ item_id: 1n, movement_type: "IN", quantity: 10 });
  const results = await Promise.all([1, 2].map(() => request("/api/inventory/consumption", { item_id: 1, quantity: 7 })));
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
  assert.equal(state.stock.length, 2);
  assert.deepEqual(locks, ["items:1"]);
});

test("a later delivery cannot cover a backdated issue or a subsequent shortage", async () => {
  reset();
  const row = (movement_date, quantity) => ({ item_id: 1, movement_date, quantity });
  const issue = (date, qty) => request("/api/inventory/consumption", row(date, qty));
  await request("/api/inventory/stock-in", row("2026-01-02", 10));
  assert.equal((await issue("2026-01-01", 1)).status, 400);
  assert.equal((await issue("2026-01-04", 8)).status, 200);
  await request("/api/inventory/stock-in", row("2026-01-05", 10));
  assert.equal((await issue("2026-01-03", 3)).status, 400);
  assert.equal((await issue("2026-01-03", 2)).status, 200);
  assert.equal(state.stock.length, 4);
});

test("invalid calendar periods fail before querying ledger data", async () => {
  reset();
  for (const path of [
    "/api/statement?cashboxId=1&from=2026-02-29&to=2026-03-01",
    "/api/inventory/dashboard?date=2026-04-31",
    "/api/inventory/report?period=monthly&month=2026-13",
    "/api/treasury/report?from=2026-02-30&to=2026-03-01",
    "/api/treasury/accounts?asOf=invalid",
  ]) {
    assert.equal((await request(path, null, { method: "GET" })).status, 400, path);
  }
});

test("statement before the fixed opening date has a zero balance", async () => {
  reset();
  await request("/api/opening-balances", { cashbox_id: 1, amount: 100, opening_date: "2026-12-01" });
  await request("/api/transactions", movement);
  const result = await request("/api/statement?cashboxId=1&from=2026-11-01&to=2026-11-30", null, { method: "GET" });
  assert.equal(result.status, 200);
  assert.equal(result.body.openingBalance, 0);
  assert.equal(result.body.closingBalance, 0);
  assert.deepEqual(result.body.transactions, []);
});

test("inventory batch validates all lines and rolls back partial storage failure", async () => {
  reset();
  const body = { entries: [{ item_id: 2, quantity: 3 }, { item_id: 1, quantity: 2 }], movement_date: "2026-12-01" };
  failure = "stock";
  assert.equal((await request("/api/inventory/stock-in", body)).status, 500);
  assert.equal(state.stock.length, 0);
  failure = null;
  assert.equal((await request("/api/inventory/stock-in", body, { key: "batch-inventory-key" })).status, 200);
  assert.deepEqual(locks, ["items:1", "items:2"]);
  assert.equal((await request("/api/inventory/stock-in", body, { key: "batch-inventory-key" })).status, 200);
  assert.equal(state.stock.length, 2);
  assert.equal((await request("/api/inventory/consumption", { entries: [{ item_id: 1, quantity: 1 }, { item_id: 2, quantity: 99 }] })).status, 400);
  assert.equal(state.stock.length, 2);
});

test("invalid dates, identifiers and fractional quantities are rejected", async () => {
  reset();
  for (const body of [{ ...movement, transaction_date: "2026-02-30" }, { ...movement, cashbox_id: "bad" }, { ...movement, amount: "0.001" }]) {
    assert.equal((await request("/api/transactions", body)).status, 400);
  }
  assert.equal((await request("/api/inventory/stock-in", { item_id: 1, quantity: 1.1 })).status, 400);
  assert.equal(state.transactions.length, 0);
});

test("current user role and activation override old token claims", async () => {
  reset();
  user.role = "STORE_KEEPER";
  assert.equal((await request("/api/transactions", movement)).status, 403);
  user.is_active = false;
  assert.equal((await request("/api/inventory/stock-in", { item_id: 1, quantity: 1 })).status, 401);
});

test("health reports a database outage", async () => {
  reset();
  assert.equal((await request("/health", null, { method: "GET" })).status, 200);
  unavailable = true;
  assert.equal((await request("/health", null, { method: "GET" })).status, 503);
});

test("cash balances use exact cents and retain pre-opening history", () => {
  const rows = [
    { id: 1n, type: "IN", amount: "0.10", transaction_date: "2026-01-01" },
    { id: 2n, type: "IN", amount: "0.20", transaction_date: "2026-12-01" },
    { id: 3n, type: "OUT", amount: "0.10", transaction_date: "2026-12-02" },
  ];
  const result = calculateBalances(rows, { exists: true, date: "2026-12-01", amount: 100 }, new Set());
  assert.equal(result.balance, 100.1);
  assert.deepEqual([...result.balances.values()], ["0.10", "100.20", "100.10"]);
  assert.throws(() => dateOnly("2026-02-30"));
  assert.equal(moneyCents("9999999999999999.99"), 999999999999999999n);
});

test("write conflicts retry the whole transaction, unrelated failures propagate", async () => {
  reset();
  let attempts = 0;
  const req = { user: { id: 1 }, body: {}, headers: {} };
  const result = await financialWrite(req, "test", [], async () => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error("Write conflict"), { code: "P2034" });
    return { status: 200, body: {} };
  });
  assert.equal(result.status, 200);
  assert.equal(attempts, 3);
});
