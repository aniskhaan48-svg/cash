// From backend/scripts run npm ci then npm test. Pass --web after building the frontend to test the proxy.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createDB } = require("mysql-memory-server");
const bcrypt = require("bcrypt");

async function run() {
  const mysql = await createDB({ version: "8.4.6", dbName: "cashbox_simulation", xEnabled: "OFF" });
  let server, db, web, next;
  try {
    process.env.DATABASE_URL = `mysql://${mysql.username}@127.0.0.1:${mysql.port}/cashbox_simulation`;
    process.env.JWT_SECRET = randomUUID();
    db = require("../src/config/prisma");
    const [info] = await db.$queryRaw`SELECT DATABASE() AS dbName`;
    assert.equal(info.dbName, "cashbox_simulation");
    const bootstrap = require("../src/services/ensureSchema");
    await bootstrap();
    await bootstrap();
    const throughProxy = process.argv.includes("--web");
    const password = randomUUID();
    await db.users.create({ data: { username: "owner", password_hash: await bcrypt.hash(password, 4), role: "CEO", full_name: "مالك تجريبي" } });
    await db.cashboxes.createMany({ data: [{ name_ar: "تولان", name_en: "Tolan" }, { name_ar: "الملقا", name_en: "Almalqa" }] });
    await db.items.createMany({ data: ["كروت", "أساور"].map(name => ({ name, unit: "قطعة" })) });
    server = require("../src/app").listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    if (throughProxy) {
      process.env.BACKEND_URL = base;
      next = require("../../frontend/node_modules/next")({
        dev: false, dir: require("node:path").resolve(__dirname, "../../frontend"),
      });
      await next.prepare();
      web = require("node:http").createServer(next.getRequestHandler()).listen(0, "127.0.0.1");
      await once(web, "listening");
    }
    const target = web ? `http://127.0.0.1:${web.address().port}/api/backend` : base;
    await scenarios(target, password, db);
  } finally {
    if (web) { web.close(); web.closeAllConnections(); }
    if (next) await next.close();
    if (server) server.close();
    if (db) await db.$disconnect();
    await mysql.stop();
  }
}

async function scenarios(base, password, db) {
  let calls = 0;
  const tokens = {};
  const request = async (method, route, body, expected = 200, role = "CEO", key) => {
    const headers = { "Content-Type": "application/json" };
    if (tokens[role]) headers.Authorization = "Bearer " + tokens[role];
    if (key) headers["Idempotency-Key"] = key;
    const res = await fetch(base + route, { method, headers, body: JSON.stringify(body) });
    const result = await res.json();
    assert.equal(res.status, expected, `${role} ${method} ${route}: ${res.status} ${result.message || ""}`);
    calls++;
    return result;
  };
  const get = (route, role, status) => request("GET", "/api/" + route, undefined, status, role);
  const post = (route, body, status, role, key) => request("POST", "/api/" + route, body, status, role, key);
  const put = (route, body, status, role) => request("PUT", "/api/" + route, body, status, role);
  const remove = route => request("DELETE", "/api/" + route);
  const login = async (username, pass) => {
    const result = await post("auth/login", { username, password: pass }, 200, "guest");
    tokens[result.user.role] = result.token;
  };
  await request("GET", "/health");
  await get("dashboard", "guest", 401);
  await login("owner", password);
  for (const role of ["MANAGER", "ACCOUNTANT", "STORE_KEEPER"]) {
    const username = role.toLowerCase();
    await post("users", { username, password, full_name: username, role }, 201);
    await login(username, password);
  }
  const users = await get("users");
  assert.equal(users.length, 4);
  assert.ok(users.every(user => !("password_hash" in user)));
  await get("users", "MANAGER", 403);
  await get("dashboard", "STORE_KEEPER", 403);
  await get("inventory/stock", "ACCOUNTANT", 403);
  await get("settings", "ACCOUNTANT", 403);
  await get("settings");
  await put("settings", { company_name_ar: "محاكاة", currency: "SAR" }, 200, "MANAGER");
  assert.equal((await get("settings")).company_name_ar, "محاكاة");
  const temp = await post("users", { username: "temporary", full_name: "Temp", role: "ACCOUNTANT", password }, 201);
  await request("PATCH", "/api/users/" + temp.id + "/password", { password: randomUUID() });
  await put("users/" + temp.id, { full_name: "Temp", role: "ACCOUNTANT", is_active: false });
  console.log("PASS login, users, permissions, settings");
  assert.equal((await get("cashboxes")).length, 2);
  await get("master-data/cashboxes");
  for (const group of ["INCOME", "EXPENSE", "ASSET"]) {
    await post("master-data/categories", { name_ar: group, account_group: group }, 201);
  }
  await put("master-data/categories/3", { name_ar: "أصول" });
  assert.equal((await get("master-data/categories")).length, 3);
  const date = "2026-01-12";
  const opening = { cashbox_id: 1, amount: 100, opening_date: "2026-01-01" };
  await post("opening-balances", opening, 201);
  await post("opening-balances", opening, 409);
  await get("opening-balances");
  const tx = { type: "IN", cashbox_id: 1, category_id: 1, transaction_date: date, amount: 50.25 };
  const key = randomUUID();
  const add = () => post("transactions", tx, 201, "ACCOUNTANT", key);
  const [a,b] = await Promise.all([add(), add()]);
  assert.deepEqual(a,b);
  const spent = await post("transactions", { ...tx, type: "OUT", category_id: 2, amount: 20 }, 201);
  const path = "transactions/" + spent.transaction.id;
  await put(path, { ...tx, cashbox_id: 2 }, 200, "MANAGER");
  await remove(path);
  assert.equal((await get("transactions")).length, 1);
  assert.equal((await get("statement?cashboxId=1&from=2026-01-01&to=" + date)).closingBalance, 150.25);
  assert.equal((await get("dashboard")).currentBalance, 150.25);
  console.log("PASS accounts, opening, concurrent replay, cashbox, statement, dashboard");
  const stock = { movement_date: date, entries: [{item_id:1, quantity:10}, {item_id:2, quantity:20}] };
  await post("inventory/stock-in", stock, 200, "STORE_KEEPER");
  const use = { movement_date: date, item_id: 1, quantity: 7 };
  await post("inventory/consumption", use, 200, "STORE_KEEPER");
  await post("inventory/consumption", use, 400);
  assert.deepEqual((await get("inventory/stock")).map(row=>row.stock), [3,20]);
  assert.equal((await get("inventory/dashboard?date=" + date)).totals.todayOut, 7);
  assert.equal((await get("inventory/report?period=monthly&month=2026-01")).totals.closingStock, 23);
  assert.equal((await get("inventory/report?date=2026-01-13")).totals.openingStock, 23);
  console.log("PASS warehouse, batch, daily and monthly reports");
  const bank = { name_ar: "Bank", entity_code: "TOLAN", account_type: "BANK", opening_balance: 1000, opening_date: "2026-01-01" };
  const source = (await post("treasury/accounts", bank, 201)).account.id;
  const destId = (await post("treasury/accounts", { ...bank, name_ar: "Wallet", account_type:"WALLET", entity_code:"ALMALQA", opening_balance:0 }, 201)).account.id;
  await put("treasury/accounts/" + source, { ...bank, name_ar: "Bank 1" });
  const entry = (movement_type, amount, src, dest, category_id) => ({
    entry_date: date, movement_type, beneficiary:"مندوب", category_id,
    lines: [{entity_code:"TOLAN", source_account_id:src ? source : null, destination_account_id:dest === 2 ? destId : dest ? source : null, amount}]
  });
  for (const args of [["BANK_IN",200,null,1,1],["EXPENSE",30,1,null,2],["SUPPLIER_PAYMENT",20,1,null,2],
    ["TRANSFER",100,1,2],["ADVANCE",80,1],["ADVANCE_RETURN",10,null,1],["ADVANCE_SETTLEMENT",25,null,null,2],
    ["OTHER_IN",15,null,1,1],["BANK_OUT",5,1],["OTHER_OUT",5,1]]) {
    await post("treasury/entries", entry(...args), 201, "ACCOUNTANT");
  }
  const entryKey = randomUUID();
  const retry = () => post("treasury/entries", entry("BANK_OUT",3,1), 201, "CEO", entryKey);
  const [extra, replay] = await Promise.all([retry(), retry()]);
  assert.deepEqual(replay, extra);
  await post("treasury/entries", entry("BANK_OUT",5,1), 409, "CEO", entryKey);
  await put("treasury/accounts/" + source, { ...bank, opening_date: "2026-02-01" }, 400);
  assert.equal((await get("treasury/entries?entity=ALMALQA&limit=1&to=" + date))[0].movement_type, "TRANSFER");
  await put("treasury/entries/" + extra.id, entry("BANK_OUT",4,1));
  await remove("treasury/entries/" + extra.id);
  assert.equal((await get("treasury/entries?to=" + date)).length, 10);
  assert.equal((await get("treasury/accounts?asOf=" + date)).find(x=>x.id===source).current_balance, 985);
  assert.equal((await get("treasury/advances?to=" + date)).totals.outstanding,45);
  const report = await get("treasury/report?from=2026-01-01&to=" + date);
  assert.equal(report.summary.totalLiquidity, 1235.25);
  assert.equal(report.summary.totalExpense, 75);
  assert.equal(report.summary.totalIncome, 265.25);
  assert.equal(report.inventory[0].closingStock, 3);
  assert.equal((await get("treasury/report?entity=ALMALQA&from=2026-01-01&to=" + date)).summary.transfersIn,100);
  console.log("PASS treasury, transfers, advances, suppliers, liquidity, entity reports");
  const rows = [{ employee_name:"موظف", employee_code:"100", base_salary:3000, overtime:100, deductions:50 }];
  const month = "2026-01";
  await post("payroll/months", {month,rows}, 403, "ACCOUNTANT");
  await post("payroll/months", {month,rows}, 201, "MANAGER");
  await post("payroll/months", {month,rows}, 409);
  await put("payroll/months/" + month, {rows,confirm_replace:true});
  await get("payroll/months?year=2026");
  assert.equal((await get("payroll/months/" + month, "ACCOUNTANT")).totals.net_salary,3050);
  await post("payroll/annual/leave-allowances", {year:"2026",mode:"import",rows:[{employee_key:"CODE:100",amount:150}]});
  assert.equal((await get("payroll/annual?year=2026")).summary.received_total,3200);
  assert.ok(await db.audit_logs.count() > 10);
  console.log("PASS payroll, leave, annual summary and audit");
  const invalid = [
    ["inventory/consumption", { ...use, quantity: 1, movement_date: "2026-01-11" }],
    ["treasury/entries", { ...entry("BANK_OUT",10,1), entry_date: "2026-02-30" }],
    ["treasury/entries", entry("BANK_OUT",0.001,1)],
    ["treasury/entries", entry("BANK_OUT",10,1,2)],
    ["treasury/entries", { ...entry("TRANSFER",10,1,2), entry_date:"2025-12-31" }],
  ];
  for (const [route, body] of invalid) await post(route, body, 400);
  await get("inventory/report?period=monthly&month=2026-13", "CEO", 400);
  await get("statement?cashboxId=1&from=2026-02-30&to=2026-03-03","CEO",400);
  await get("treasury/report?from=2026-02-30&to=2026-03-03","CEO",400);
  await post("inventory/stock-in", { ...use, movement_date:"2026-01-15" });
  await post("inventory/consumption", { ...use, quantity:5, movement_date:"2026-01-13" }, 400);
  assert.equal((await get("inventory/dashboard?date=2026-01-13")).totals.currentStock,23);
  const later = await get("inventory/report?period=monthly&month=2026-01");
  assert.equal(later.movements[0].date.slice(0,10), "2026-01-15");
  await get("dashboard?cashboxId=invalid", "CEO", 400);
  await post("transactions", { ...tx, cashbox_id: 2, amount: 0.1 }, 201);
  await post("transactions", { ...tx, cashbox_id: 2, amount: 0.2 }, 201);
  await post("transactions", { ...tx, cashbox_id: 2, amount: 10, transaction_date: "2099-01-01" }, 201);
  assert.equal((await get("dashboard?cashboxId=2")).currentBalance, 0.3);
  assert.equal((await get("statement?cashboxId=2&from=2026-01-01&to=" + date)).closingBalance, 0.3);
  assert.equal((await get("treasury/report?from=2026-01-01&to=" + date)).summary.cashboxClosing, 150.55);
  console.log("PASS", calls, "HTTP requests");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
