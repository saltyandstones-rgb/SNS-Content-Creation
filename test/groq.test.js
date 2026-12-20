// Groq sebagai penulis teks utama, Workers AI sebagai cadangan (tanpa memanggil API sungguhan).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/core.js";
import { groqText } from "../src/groq.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readDir = async (dir, ext) => {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(ext));
  return Promise.all(files.map(async (file) => ({ file, text: await fs.readFile(path.join(dir, file), "utf8") })));
};
const knowledgeFiles = () => readDir(path.join(root, "knowledge"), ".md");
const brandFiles = () => readDir(path.join(root, "knowledge", "brands"), ".json");
const ideas = { ideas: [{ slot: 0, angle: "tips", title: "Tips liburan hemat", summary: "s" }] };
const body = async () => ({ notes: "tips liburan hemat", slots: [{ slot: 0, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }], angles: [{ id: "tips" }] });
const fast = { sleep: async () => {}, log: () => {} };

function fake(name, behave) {
  return { name, model: name === "groq" ? "openai/gpt-oss-120b" : undefined, calls: [], async run(model, input) { this.calls.push({ model, input }); return behave(this.calls.length); } };
}
const ok = () => ({ choices: [{ message: { content: JSON.stringify(ideas) } }] });
const fail = (msg, status) => () => { throw Object.assign(new Error(msg), { status }); };

test("teks: Groq dipakai lebih dulu, Workers AI tidak tersentuh", async () => {
  const groq = fake("groq", ok), cf = fake("cf", ok);
  const app = createApp({ client: null, workersAI: cf, textAI: groq, knowledgeFiles, brandFiles, retry: fast });
  const out = await app.handleApi("POST", "/api/ideas", body);
  assert.equal(out.status, 200);
  assert.equal(groq.calls.length, 1);
  assert.equal(groq.calls[0].model, "openai/gpt-oss-120b");
  assert.equal(groq.calls[0].input.chat_template_kwargs, undefined);
  assert.equal(cf.calls.length, 0);
  const health = await app.handleApi("GET", "/api/health", async () => ({}));
  assert.match(JSON.stringify(health?.json ?? ""), /Groq|groq|ai/);
});

test("teks: Groq kena batas harian → langsung pindah ke Workers AI", async () => {
  const groq = fake("groq", fail("Groq 429: Rate limit reached on tokens per day (TPD)", 429)), cf = fake("cf", ok);
  const app = createApp({ client: null, workersAI: cf, textAI: groq, knowledgeFiles, brandFiles, retry: fast });
  const out = await app.handleApi("POST", "/api/ideas", body);
  assert.equal(out.status, 200);
  assert.equal(groq.calls.length, 1); // batas harian tidak diulang
  assert.equal(cf.calls.length, 1);
  assert.equal(cf.calls[0].input.chat_template_kwargs?.enable_thinking, false);
});

test("teks: batas per menit Groq diulang dulu sebelum menyerah", async () => {
  const groq = fake("groq", (n) => (n < 3 ? fail("Groq 429: Rate limit reached on tokens per minute (TPM)", 429)() : ok())), cf = fake("cf", ok);
  const app = createApp({ client: null, workersAI: cf, textAI: groq, knowledgeFiles, brandFiles, retry: fast });
  assert.equal((await app.handleApi("POST", "/api/ideas", body)).status, 200);
  assert.equal(groq.calls.length, 3);
  assert.equal(cf.calls.length, 0);
});

test("teks: Groq & Workers AI sama-sama habis kuota → 429 yang jelas", async () => {
  const groq = fake("groq", fail("Groq 429: requests per day (RPD)", 429)), cf = fake("cf", fail("4006: you have used up your daily free allocation", 429));
  const app = createApp({ client: null, workersAI: cf, textAI: groq, knowledgeFiles, brandFiles, retry: fast });
  const out = await app.handleApi("POST", "/api/ideas", body);
  assert.equal(out.status, 429);
  assert.match(out.json.error, /Groq & Workers AI/);
});

test("teks: hanya Groq (tanpa Cloudflare) tetap jalan", async () => {
  const groq = fake("groq", ok);
  const app = createApp({ client: null, textAI: groq, knowledgeFiles, brandFiles, retry: fast });
  assert.equal((await app.handleApi("POST", "/api/ideas", body)).status, 200);
});

test("groqText: format permintaan, mode JSON gagal → ulang tanpa JSON, Retry-After dibaca", async () => {
  const sent = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body));
    n++;
    if (n === 1) return new Response(JSON.stringify({ error: { code: "json_validate_failed", message: "Failed to generate JSON" } }), { status: 400 });
    if (n === 2) return new Response(JSON.stringify({ choices: [{ message: { content: "{\"a\":1}" } }], usage: { total_tokens: 9 } }), { status: 200 });
    return new Response(JSON.stringify({ error: { message: "Rate limit reached on tokens per minute (TPM)" } }), { status: 429, headers: { "retry-after": "7" } });
  };
  const g = groqText("kunci-palsu", undefined, { fetchImpl });
  const out = await g.run("@cf/google/gemma-4-26b-a4b-it", { messages: [{ role: "user", content: "hi" }], response_format: { type: "json_object" }, max_tokens: 100 });
  assert.equal(out.choices[0].message.content, "{\"a\":1}");
  assert.equal(sent[0].model, "openai/gpt-oss-120b"); // model Workers AI (@cf/...) diganti model Groq
  assert.equal(sent[0].reasoning_effort, "low");
  assert.equal(sent[0].max_tokens, 1600);
  assert.deepEqual(sent[0].response_format, { type: "json_object" });
  assert.equal(sent[1].response_format, undefined);
  await assert.rejects(g.run("", { messages: [] }), (e) => e.status === 429 && e.retryAfterMs === 7000);
  assert.equal(groqText(""), null);
});

test("groqText: effort medium untuk tahap script", async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 }); };
  const g = groqText("kunci-palsu", undefined, { fetchImpl });
  await g.run("", { messages: [], max_tokens: 100, effort: "medium" });
  assert.equal(sent[0].reasoning_effort, "medium");
  assert.equal(sent[0].max_tokens, 3600);
  assert.equal(sent[0].effort, undefined);
});

test("teks: Gemini dulu; kuota Gemini habis (429) langsung pindah ke Groq tanpa menunggu", async () => {
  const gem = { ...fake("gemini", () => { throw Object.assign(new Error("Gemini 429: quota"), { status: 429, kind: "quota" }); }), model: "gemini-flash-latest" };
  const groq = fake("groq", ok), cf = fake("cf", ok);
  const app = createApp({ client: null, workersAI: cf, textAI: [gem, groq], knowledgeFiles, brandFiles, retry: fast });
  const out = await app.handleApi("POST", "/api/ideas", body);
  assert.equal(gem.calls.length, 1);
  assert.equal(groq.calls.length, 1);
  assert.equal(cf.calls.length, 0);
  assert.ok(out);
});

test("geminiText: endpoint kompatibel OpenAI Google, 429 ditandai kuota", async () => {
  const { geminiText } = await import("../src/groq.js");
  const seen = [];
  const okFetch = async (url, init) => { seen.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization }); return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 }); };
  const g = geminiText("k", undefined, { fetchImpl: okFetch });
  assert.equal(g.name, "gemini");
  await g.run("@cf/x", { messages: [{ role: "user", content: "hi" }], max_tokens: 100 });
  assert.match(seen[0].url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
  assert.equal(seen[0].body.model, "gemini-flash-latest");
  assert.equal(seen[0].body.reasoning_effort, undefined);
  assert.equal(seen[0].auth, "Bearer k");
  const g2 = geminiText("k", undefined, { fetchImpl: async () => new Response(JSON.stringify([{ error: { code: 429, message: "Quota exceeded" } }]), { status: 429 }) });
  await assert.rejects(g2.run("", { messages: [] }), (e) => e.kind === "quota" && /Gemini 429: Quota/.test(e.message));
  assert.equal(geminiText(""), null);
});
