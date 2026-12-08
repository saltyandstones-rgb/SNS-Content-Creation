// Tes logika inti tanpa memanggil AI sungguhan: `node --test` (atau `npm test`).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, parseBrandFiles, polishScript } from "../src/core.js";
import { handleApiRequest } from "../src/gate.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readDir = async (dir, ext) => {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(ext));
  return Promise.all(files.map(async (file) => ({ file, text: await fs.readFile(path.join(dir, file), "utf8") })));
};
const knowledgeFiles = () => readDir(path.join(root, "knowledge"), ".md");
const brandFiles = () => readDir(path.join(root, "knowledge", "brands"), ".json");

test("semua file brand contoh valid", async () => {
  const { brands, problems } = parseBrandFiles(await brandFiles());
  assert.deepEqual(problems, []);
  assert.ok(brands.length >= 3);
});

test("file brand yang salah dilaporkan dengan pesan yang jelas", () => {
  const { brands, problems } = parseBrandFiles([
    { file: "rusak.json", text: "{ bukan json" },
    { file: "kurang.json", text: JSON.stringify({ name: "X" }) },
    { file: "_template.json", text: "diabaikan" },
  ]);
  assert.equal(brands.length, 0);
  assert.equal(problems.length, 2);
  assert.match(problems.find((p) => p.file === "kurang.json").error, /wajib diisi/);
});

const brand = {
  hashtags: ["tokoonline"],
  topics: [{ stat: { v: "+60%", label: "x", src: "Riset ABC 2026" } }],
};
const slide = (o) => ({ role: "point", headline: "", highlight: "", body: "", stat: "", source: "", items: [], motion: "", ...o });

test("polishScript: angka karangan diubah jadi poin, angka asli dipertahankan", () => {
  const out = polishScript(
    { hook: "h", expression: [], caption: "c", hashtags: [], slides: [slide({ role: "stat", stat: "75%" }), slide({ role: "stat", stat: "+60%", source: "riset abc 2026" })] },
    brand,
    { slides: 5 },
  );
  assert.equal(out.slides[0].role, "point");
  assert.equal(out.slides[0].stat, "");
  assert.equal(out.slides[1].role, "stat");
  assert.equal(out.slides[1].source, "riset abc 2026");
});

test("polishScript: sumber karangan dikosongkan, highlight harus ada di headline", () => {
  const out = polishScript(
    { hook: "h", expression: [], caption: "c", hashtags: [], slides: [slide({ role: "stat", stat: "60%", source: "Kominfo" }), slide({ headline: "Cek views dulu", highlight: "views" }), slide({ headline: "A", highlight: "tidak ada" })] },
    brand,
    { slides: 5 },
  );
  assert.equal(out.slides[0].source, "");
  assert.equal(out.slides[1].highlight, "views");
  assert.equal(out.slides[2].highlight, "");
});

test("polishScript: hashtag dirapikan, hashtag brand ikut, slide dipotong sesuai format", () => {
  const out = polishScript(
    { hook: " h ", expression: [], caption: "Isi caption.\n\n#lama #juga", hashtags: ["#TokoOnline", "tips jualan", "affiliate"], slides: [slide({}), slide({}), slide({})] },
    brand,
    { slides: 2 },
  );
  assert.deepEqual(out.hashtags, ["tokoonline", "tipsjualan", "affiliate"]);
  assert.equal(out.caption, "Isi caption.");
  assert.equal(out.slides.length, 2);
  assert.equal(out.hook, "h");
});

// Workers AI tiruan: mengembalikan JSON yang "berantakan" seperti model kecil.
function fakeAI(reply) {
  return { calls: 0, async run() { this.calls++; return { choices: [{ message: { content: JSON.stringify(reply) } }] }; } };
}
const angles = [{ id: "tips" }, { id: "tren" }];

test("ide dari Workers AI: angle & pilar yang salah dibetulkan", async () => {
  const ai = fakeAI({ ideas: [{ slot: 0, pillar: "operasional TOKO", angle: "ngawur", title: "Judul A", summary: "S" }, { slot: 1, pillar: "Pilar karangan", angle: "tren", title: "Judul B" }] });
  const app = createApp({ client: null, workersAI: ai, knowledgeFiles, brandFiles });
  const out = await app.handleApi("POST", "/api/ideas", async () => ({
    brandId: "tokorapi",
    slots: [{ slot: 0, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }, { slot: 1, formatName: "Story", platform: "IG", slides: 1, angles: ["tren"] }],
    angles,
  }));
  assert.equal(out.status, 200);
  const [a, b] = out.json.ideas;
  assert.equal(a.angle, "tips");
  assert.equal(a.pillar, "Operasional toko");
  assert.ok(["Operasional toko", "Affiliate & KOL", "Iklan marketplace", "Momen belanja"].includes(b.pillar));
  assert.equal(b.summary, "");
});

test("validasi input API", async () => {
  const app = createApp({ client: null, workersAI: fakeAI({}), knowledgeFiles, brandFiles });
  const bad = await app.handleApi("POST", "/api/ideas", async () => ({ brandId: "tokorapi", slots: [{ slot: 0, angles: ["tips"] }], angles: [] }));
  assert.equal(bad.status, 400);
  const bad2 = await app.handleApi("POST", "/api/script", async () => ({ brandId: "tokorapi", idea: {}, format: { slides: 99 }, expressionTags: ["senang"] }));
  assert.equal(bad2.status, 400);
  const missing = await app.handleApi("POST", "/api/ideas", async () => ({ brandId: "tidakada", slots: [{ slot: 0, angles: ["tips"] }], angles }));
  assert.equal(missing.status, 404);
});

test("gate: kata sandi dicek, /api/brands tetap terbuka", async () => {
  const getApp = () => createApp({ client: null, workersAI: fakeAI({}), knowledgeFiles, brandFiles });
  const req = (p, pw) => new Request(`http://x${p}`, { headers: pw ? { "x-app-password": pw } : {} });
  const opts = { appPassword: "rahasia", aiConfigured: true, getApp };
  assert.equal((await handleApiRequest(req("/api/brands"), opts)).status, 200);
  assert.equal((await (await handleApiRequest(req("/api/health"), opts)).json()).locked, true);
  assert.equal((await handleApiRequest(new Request("http://x/api/ideas", { method: "POST" }), opts)).status, 401);
  assert.equal((await (await handleApiRequest(req("/api/health", "rahasia"), opts)).json()).ai, true);
  const noPw = await (await handleApiRequest(req("/api/health"), { ...opts, appPassword: "" })).json();
  assert.equal(noPw.ai, false);
});

test("ide: pilar di luar pilihan tim dipindah, slot kembar dibagi, slot kosong dilaporkan", async () => {
  const ai = fakeAI({ ideas: [
    { slot: 0, pillar: "Iklan marketplace", angle: "tips", title: "A" },
    { slot: 0, pillar: "Affiliate & KOL", angle: "tips", title: "B" },
  ] });
  const app = createApp({ client: null, workersAI: ai, knowledgeFiles, brandFiles });
  const slots = [0, 1, 2].map((slot) => ({ slot, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }));
  const out = await app.handleApi("POST", "/api/ideas", async () => ({ brandId: "tokorapi", pillars: ["Affiliate & KOL"], slots, angles }));
  assert.equal(out.status, 200);
  assert.deepEqual(out.json.ideas.map((x) => x.slot), [0, 1]);
  assert.ok(out.json.ideas.every((x) => x.pillar === "Affiliate & KOL"));
  assert.deepEqual(out.json.missing, [2]);
});

test("script: catatan tim masuk prompt, slide kurang diminta ulang lalu ditolak", async () => {
  const short = { hook: "h", expression: [], caption: "c", hashtags: [], slides: [{ role: "cover", headline: "A" }] };
  const prompts = [];
  const ai = { async run(_m, input) { prompts.push(input.messages[1].content); return { response: short }; } };
  const app = createApp({ client: null, workersAI: ai, knowledgeFiles, brandFiles });
  const out = await app.handleApi("POST", "/api/script", async () => ({
    brandId: "tokorapi", notes: "promo gratis ongkir",
    format: { name: "Carousel", plat: "IG", slides: 5 }, idea: { angle: "tips", pillar: "Affiliate & KOL", title: "T", summary: "S" },
  }));
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /promo gratis ongkir/);
  assert.match(prompts[1], /WAJIB berisi tepat 5/);
  assert.equal(out.status, 502);
  assert.match(out.json.error, /1 dari 5 slide/);
});

test("gambar: prompt diberi gaya agency + larangan teks, error kuota jelas", async () => {
  let sent;
  const img = { async run(model, input) { sent = { model, input }; return { image: "A".repeat(200) }; } };
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: img, knowledgeFiles, brandFiles });
  const ok = await app.handleApi("POST", "/api/image", async () => ({ brandId: "contohgo", prompt: "a calm desk at night" }));
  assert.equal(ok.status, 200);
  assert.match(ok.json.image, /^data:image\/jpeg;base64,/);
  assert.match(sent.model, /flux/);
  assert.match(sent.input.prompt, /a calm desk at night.*purple.*No text/s);
  const noImg = createApp({ client: null, workersAI: fakeAI({}), knowledgeFiles, brandFiles });
  assert.equal((await noImg.handleApi("POST", "/api/image", async () => ({ brandId: "contohgo", prompt: "x" }))).status, 501);
  const quota = createApp({ client: null, workersAI: fakeAI({}), imageAI: { async run() { throw new Error("3036: daily free allocation exceeded"); } }, knowledgeFiles, brandFiles });
  const q = await quota.handleApi("POST", "/api/image", async () => ({ brandId: "contohgo", prompt: "x" }));
  assert.equal(q.status, 429);
});
