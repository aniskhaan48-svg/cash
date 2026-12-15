import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/lib/api.js", import.meta.url), "utf8");
const { apiFetch } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("concurrent writes share a request and lost responses reuse the idempotency key", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let lostResponse = false;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, key: options.headers.get("Idempotency-Key") });
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (lostResponse) throw new Error("Connection lost after save");
    return Response.json({ saved: true }, { status: 201 });
  };
  const options = { method: "POST", body: JSON.stringify({ amount: 10 }) };
  try {
    const responses = await Promise.all([apiFetch("/api/transactions", options), apiFetch("/api/transactions", options)]);
    assert.equal(calls.length, 1);
    assert.deepEqual(await responses[0].json(), { saved: true });
    assert.deepEqual(await responses[1].json(), { saved: true });
    lostResponse = true;
    await assert.rejects(apiFetch("/api/transactions", options), /Connection lost/);
    const retryKey = calls.at(-1).key;
    lostResponse = false;
    await apiFetch("/api/transactions", options);
    assert.equal(calls.at(-1).key, retryKey);
    await apiFetch("/api/transactions", options);
    assert.notEqual(calls.at(-1).key, retryKey);
    for (const route of ["/api/treasury/entries", "/api/treasury/accounts"]) {
      const before = calls.length;
      await Promise.all([apiFetch(route, options), apiFetch(route, options)]);
      assert.equal(calls.length, before + 1);
      assert.ok(calls.at(-1).key);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
