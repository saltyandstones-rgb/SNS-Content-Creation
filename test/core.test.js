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

test("polishScript: angka di luar arahan diubah jadi poin, angka dari arahan dipertahankan", () => {
  const out = polishScript(
    { hook: "h", expression: [], caption: "c", hashtags: [], slides: [slide({ role: "stat", stat: "75%" }), slide({ role: "stat", stat: "+60%", source: "riset abc 2026" })] },
    brand,
    { slides: 5 },
    "Penjualan naik 60% menurut riset ABC 2026, promo gratis ongkir",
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
  return { calls: 0, inputs: [], async run(model, input) { this.calls++; this.inputs.push(input); return { choices: [{ message: { content: JSON.stringify(reply) } }] }; } };
}
const angles = [{ id: "tips" }, { id: "tren" }];

test("ide dari Workers AI: angle yang salah dibetulkan, tanpa pilar/knowledge brand", async () => {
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
  assert.equal(a.pillar, undefined);
  assert.equal(b.summary, "");
  // knowledge brand (topik, pilar) tidak lagi masuk prompt
  const prompt = JSON.stringify(ai.inputs[0]);
  assert.doesNotMatch(prompt, /Operasional toko|caseStudy|pilar/i);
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

test("ide: slot kembar dibagi, slot kosong dilaporkan", async () => {
  const ai = fakeAI({ ideas: [
    { slot: 0, pillar: "Iklan marketplace", angle: "tips", title: "A" },
    { slot: 0, pillar: "Affiliate & KOL", angle: "tips", title: "B" },
  ] });
  const app = createApp({ client: null, workersAI: ai, knowledgeFiles, brandFiles });
  const slots = [0, 1, 2].map((slot) => ({ slot, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }));
  const out = await app.handleApi("POST", "/api/ideas", async () => ({ brandId: "tokorapi", pillars: ["Affiliate & KOL"], slots, angles }));
  assert.equal(out.status, 200);
  assert.deepEqual(out.json.ideas.map((x) => x.slot), [0, 1]);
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

test("gambar: sesi baru tiap panggilan, gaya & referensi masuk prompt, tanpa tema brand, error kuota jelas", async () => {
  const sent = [];
  const img = { async run(model, input) { sent.push({ model, input }); return { image: "A".repeat(200) }; } };
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: img, knowledgeFiles, brandFiles });
  const body = { brandId: "contohgo", prompt: "a calm desk at night", style: "cinematic", reference: "red sneakers on wet asphalt, low angle" };
  const ok = await app.handleApi("POST", "/api/image", async () => body);
  assert.equal(ok.status, 200);
  assert.match(ok.json.image, /^data:image\/jpeg;base64,/);
  assert.match(sent[0].model, /flux/);
  // penyusun prompt gagal (jawaban kosong) → cadangan: gaya di depan, referensi hanya subjek/warna/mood
  assert.match(sent[0].input.prompt, /^Cinematic film still.*a calm desk at night.*Composition: .*NOT its exact composition.*red sneakers on wet asphalt.*No text/s);
  assert.doesNotMatch(sent[0].input.prompt, /purple|violet/);
  // tanpa riwayat: tiap permintaan hanya membawa prompt-nya sendiri
  await app.handleApi("POST", "/api/image", async () => ({ prompt: "a beach" }));
  assert.doesNotMatch(sent[1].input.prompt, /desk|sneakers|cinematic/);
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "x", style: "ngawur" }))).status, 400);
  const noImg = createApp({ client: null, workersAI: fakeAI({}), knowledgeFiles, brandFiles });
  assert.equal((await noImg.handleApi("POST", "/api/image", async () => ({ prompt: "x" }))).status, 501);
  const quota = createApp({ client: null, workersAI: fakeAI({}), imageAI: { async run() { throw new Error("3036: daily free allocation exceeded"); } }, knowledgeFiles, brandFiles });
  const q = await quota.handleApi("POST", "/api/image", async () => ({ prompt: "x" }));
  assert.equal(q.status, 429);
});

test("gambar referensi: diterjemahkan jadi prompt lewat model vision, format dicek", async () => {
  let sent;
  const vis = { async run(model, input) { sent = { model, input }; return { choices: [{ message: { content: '"Close-up of red sneakers on wet asphalt, low angle, neon reflections, moody night."' } }] }; } };
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: vis, knowledgeFiles, brandFiles });
  const image = "data:image/jpeg;base64," + "A".repeat(400);
  const out = await app.handleApi("POST", "/api/describe", async () => ({ image, notes: "Promo sepatu lari akhir tahun" }));
  assert.equal(out.status, 200);
  assert.equal(out.json.prompt, "Close-up of red sneakers on wet asphalt, low angle, neon reflections, moody night.");
  assert.match(sent.model, /gemma/);
  assert.equal(sent.input.messages[0].content[1].image_url.url, image);
  assert.match(sent.input.messages[0].content[0].text, /Promo sepatu lari/);
  assert.equal((await app.handleApi("POST", "/api/describe", async () => ({ image: "data:text/html;base64,AAAA" }))).status, 400);
});


test("tanpa brandId: brand netral, tanpa profil brand di prompt", async () => {
  const ai = fakeAI({ ideas: [{ slot: 0, angle: "tips", title: "Diskon parfum 20%", summary: "S" }] });
  const app = createApp({ client: null, workersAI: ai, knowledgeFiles, brandFiles });
  const out = await app.handleApi("POST", "/api/ideas", async () => ({
    notes: "Promo diskon parfum 20% minggu ini",
    slots: [{ slot: 0, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }],
    angles,
  }));
  assert.equal(out.status, 200);
  assert.equal(out.json.ideas[0].title, "Diskon parfum 20%");
  const prompt = JSON.stringify(ai.inputs[0]);
  assert.match(prompt, /Tidak ada profil brand/);
  assert.doesNotMatch(prompt, /Toko Rapi|<brand>/);
});

test("gambar: art director menyusun prompt, gaya pilihan dominan, shot beda tiap konten", async () => {
  const asked = [];
  const text = { async run(model, input) { asked.push(input.messages[0].content); return { choices: [{ message: { content: "Vibrant saturated colors, a perfume bottle on a sunny balcony, overhead flat lay, amber tones." } }] }; } };
  const img = { calls: [], async run(model, input) { this.calls.push(input.prompt); return { image: "A".repeat(200) }; } };
  const app = createApp({ client: null, workersAI: text, imageAI: img, knowledgeFiles, brandFiles });
  const base = { prompt: "perfume bottle on a balcony", style: "vibrant", reference: "cinematic close-up of an amber perfume bottle, moody film look" };
  const a = await app.handleApi("POST", "/api/image", async () => ({ ...base, variant: 0 }));
  const b = await app.handleApi("POST", "/api/image", async () => ({ ...base, variant: 1 }));
  assert.equal(a.status, 200);
  assert.notEqual(a.json.shot, b.json.shot);
  assert.match(asked[0], /REQUIRED visual style \(must dominate.*vibrant saturated colors/s);
  assert.match(asked[0], /IGNORE its photographic\/lighting style/);
  assert.match(asked[0], new RegExp(a.json.shot));
  assert.match(img.calls[0], /^Vibrant saturated colors.*No text/s);
  // tanpa gaya: gaya foto referensi yang dipakai
  await app.handleApi("POST", "/api/image", async () => ({ ...base, style: "none" }));
  assert.match(asked[2], /follow the reference image's photographic style/);
});
