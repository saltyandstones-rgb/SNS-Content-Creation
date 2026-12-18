import { test } from "node:test";
import assert from "node:assert/strict";
import { withRetry, classifyAIError, backoffDelay, parseRetryAfter } from "../src/retry.js";

const err = (message, extra = {}) => Object.assign(new Error(message), extra);
const flaky = (failures) => {
  const calls = [];
  return { calls, async run(model, input) { calls.push(input); if (failures.length) throw failures.shift(); return { ok: true }; } };
};
const opts = (sleeps, extra = {}) => ({ sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5, log: () => {}, ...extra });

test("klasifikasi error: kuota harian, NSFW, input, sementara", () => {
  assert.equal(classifyAIError(err("4006: you have used up your daily free allocation of 10,000 neurons", { status: 429 })), "quota");
  assert.equal(classifyAIError(err("3030: NSFW content flagged", { status: 400 })), "nsfw");
  assert.equal(classifyAIError(err("5007: model not found", { status: 404 })), "client");
  assert.equal(classifyAIError(err("rate limited", { status: 429 })), "transient");
  assert.equal(classifyAIError(err("HTTP 503", { status: 503 })), "transient");
  assert.equal(classifyAIError(err("AiError: 3040: Capacity temporarily exceeded")), "transient"); // binding env.AI, tanpa status
  assert.equal(classifyAIError(err("network: ECONNRESET", { transient: true })), "transient");
  assert.equal(classifyAIError(err("Unexpected token")), "client");
});

test("backoff eksponensial dengan jitter, dibatasi maxDelay", () => {
  const d = (a, r) => backoffDelay(a, { baseDelayMs: 500, maxDelayMs: 4000, random: () => r });
  assert.deepEqual([0, 1, 2, 3, 4].map((a) => d(a, 1)), [500, 1000, 2000, 4000, 4000]);
  assert.deepEqual([0, 1, 2].map((a) => d(a, 0)), [250, 500, 1000]);
});

test("gangguan sementara diulang lalu berhasil", async () => {
  const sleeps = [];
  const ai = flaky([err("HTTP 503", { status: 503 }), err("3040: Capacity temporarily exceeded", { status: 429 })]);
  assert.deepEqual(await withRetry(ai, opts(sleeps)).run("@cf/x/m", { a: 1 }), { ok: true });
  assert.equal(ai.calls.length, 3);
  assert.deepEqual(sleeps, [525, 1050]); // 700·2^n · (0.5 + 0.5·0.5)
});

test("menyerah setelah batas percobaan dan melempar error terakhir", async () => {
  const sleeps = [];
  const ai = flaky(Array.from({ length: 5 }, (_, i) => err(`HTTP 502 #${i}`, { status: 502 })));
  await assert.rejects(withRetry(ai, opts(sleeps, { retries: 2 })).run("m", {}), /#2/);
  assert.equal(ai.calls.length, 3);
});

test("kuota harian: tidak diulang, panggilan berikutnya ditolak cepat sampai cooldown lewat", async () => {
  let t = 0;
  const quota = err("4006: you have used up your daily free allocation", { status: 429 });
  const ai = flaky([quota, quota]);
  const w = withRetry(ai, opts([], { now: () => t, quotaCooldownMs: 60_000 }));
  await assert.rejects(w.run("m", {}), /4006/);
  await assert.rejects(w.run("m", {}), /4006/);
  assert.equal(ai.calls.length, 1); // panggilan kedua tidak sampai ke Cloudflare
  t = 61_000;
  await assert.rejects(w.run("m", {}), /4006/);
  assert.equal(ai.calls.length, 2);
});

test("NSFW dan error input tidak diulang", async () => {
  for (const e of [err("3030: NSFW", { status: 400 }), err("bad input", { status: 400 })]) {
    const ai = flaky([e]);
    await assert.rejects(withRetry(ai, opts([])).run("m", {}));
    assert.equal(ai.calls.length, 1);
  }
});

test("Retry-After dihormati; terlalu lama atau melewati budget = menyerah", async () => {
  const sleeps = [];
  let ai = flaky([err("slow down", { status: 429, retryAfterMs: 3000 })]);
  await withRetry(ai, opts(sleeps)).run("m", {});
  assert.deepEqual(sleeps, [3000]);
  ai = flaky([err("slow down", { status: 429, retryAfterMs: 60_000 })]);
  await assert.rejects(withRetry(ai, opts([])).run("m", {}), /slow down/);
  assert.equal(ai.calls.length, 1);
  ai = flaky([err("HTTP 500", { status: 500 }), err("HTTP 500", { status: 500 })]);
  await assert.rejects(withRetry(ai, opts([], { budgetMs: 500 })).run("m", {}), /500/);
  assert.equal(ai.calls.length, 1);
});

test("multipart di-buffer supaya bisa dikirim ulang", async () => {
  const seen = [];
  let n = 0;
  const ai = { async run(m, input) { seen.push(await new Response(input.multipart.body).text()); if (n++ === 0) throw err("HTTP 502", { status: 502 }); return { image: "x" }; } };
  const form = new FormData();
  form.append("prompt", "perfume");
  const r = new Response(form);
  await withRetry(ai, opts([])).run("m", { multipart: { body: r.body, contentType: r.headers.get("content-type") } });
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.match(seen[1], /perfume/);
});

test("parseRetryAfter: detik dan tanggal HTTP", () => {
  assert.equal(parseRetryAfter("2"), 2000);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4000), 6000);
  assert.equal(parseRetryAfter(null), undefined);
});
