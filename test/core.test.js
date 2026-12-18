// Tes logika inti tanpa memanggil AI sungguhan: `node --test` (atau `npm test`).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, parseBrandFiles, polishScript, cleanDesign } from "../src/core.js";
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

test("polishScript: kata kunci ikon dirapikan jadi nama gaya Lucide", () => {
  const out = polishScript(
    { hook: "h", expression: [], caption: "c", hashtags: [], slides: [slide({ icon: " Shopping Bag! " }), slide({ icon: "<svg>" }), slide({})] },
    brand,
    { slides: 3 },
  );
  assert.equal(out.slides[0].icon, "shopping-bag");
  assert.equal(out.slides[1].icon, "svg");
  assert.equal(out.slides[2].icon, "");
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

// imageAI palsu: membaca multipart FLUX.2 (prompt, width, height, input_image_N) jadi objek biasa.
const fakeImageAI = (onRun) => ({
  calls: [],
  async run(model, input) {
    let rec = { model, input };
    if (input?.multipart) {
      const fd = await new Response(input.multipart.body, { headers: { "content-type": input.multipart.contentType } }).formData();
      rec = { model, prompt: fd.get("prompt"), width: +fd.get("width"), height: +fd.get("height"), refs: [...fd.keys()].filter((k) => k.startsWith("input_image_")).length };
    } else rec.prompt = input?.prompt;
    this.calls.push(rec);
    if (onRun) return onRun(rec);
    return { image: "A".repeat(200) };
  },
});
// JPEG kecil sungguhan (SOF0 dengan ukuran w×h) untuk tes referensi.
const tinyJpeg = (w, h) => {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  return "data:image/jpeg;base64," + b.toString("base64");
};

test("gambar: sesi baru tiap panggilan, gaya & referensi masuk prompt, tanpa tema brand, error kuota jelas", async () => {
  const img = fakeImageAI();
  const sent = img.calls;
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: img, knowledgeFiles, brandFiles });
  const body = { brandId: "contohgo", prompt: "a calm desk at night", style: "cinematic", reference: "red sneakers on wet asphalt, low angle" };
  const ok = await app.handleApi("POST", "/api/image", async () => body);
  assert.equal(ok.status, 200);
  assert.match(ok.json.image, /^data:image\/jpeg;base64,/);
  assert.match(sent[0].model, /flux-2-klein/);
  assert.deepEqual([sent[0].width, sent[0].height], [768, 960]); // bawaan 4:5
  // penyusun prompt gagal (jawaban kosong) → cadangan: gaya di depan, referensi hanya subjek/warna/mood
  assert.match(sent[0].prompt, /^Cinematic film still.*a calm desk at night.*Composition: .*NOT its exact composition.*red sneakers on wet asphalt.*No text/s);
  assert.doesNotMatch(sent[0].prompt, /purple|violet/);
  // tanpa riwayat: tiap permintaan hanya membawa prompt-nya sendiri
  await app.handleApi("POST", "/api/image", async () => ({ prompt: "a beach" }));
  assert.doesNotMatch(sent[1].prompt, /desk|sneakers|cinematic/);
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
  assert.equal(out.json.design.font, "sans-modern"); // bukan JSON → spec desain bawaan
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
  const system = [];
  const text = { async run(model, input) { system.push(input.messages[0]); asked.push(input.messages[1].content); return { choices: [{ message: { content: "A perfume bottle on a sunny balcony, overhead flat lay, amber tones, masterpiece, 8k. Vibrant saturated colors." } }] }; } };
  const img = fakeImageAI();
  const app = createApp({ client: null, workersAI: text, imageAI: img, knowledgeFiles, brandFiles });
  const base = { prompt: "perfume bottle on a balcony", style: "vibrant", reference: "cinematic close-up of an amber perfume bottle, moody film look" };
  const a = await app.handleApi("POST", "/api/image", async () => ({ ...base, variant: 0 }));
  const b = await app.handleApi("POST", "/api/image", async () => ({ ...base, variant: 1 }));
  assert.equal(a.status, 200);
  assert.notEqual(a.json.shot, b.json.shot);
  assert.match(asked[0], /REQUIRED visual style \(must dominate.*vibrant saturated colors/s);
  assert.match(asked[0], /IGNORE its photographic\/lighting style/);
  assert.match(asked[0], new RegExp(a.json.shot));
  assert.equal(system[0].role, "system");
  assert.match(system[0].content, /expert prompt engineer.*NO BUZZWORDS.*STRUCTURE THE SCENE.*OUTPUT ONLY THE PROMPT/s);
  assert.match(img.calls[0].prompt, /^A perfume bottle.*Vibrant saturated colors.*No text/s);
  assert.doesNotMatch(img.calls[0].prompt, /masterpiece|8k/i);
  // tanpa gaya: gaya foto referensi yang dipakai
  await app.handleApi("POST", "/api/image", async () => ({ ...base, style: "none" }));
  assert.match(asked[2], /SAME photographic style, lighting, color grading, and mood as the reference/);
});

test("gambar: rasio sesuai format, gambar referensi ikut dikirim, tanpa cadangan schnell", async () => {
  const img = fakeImageAI();
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: img, knowledgeFiles, brandFiles });
  const refImages = [tinyJpeg(448, 300), tinyJpeg(400, 400), tinyJpeg(300, 448), tinyJpeg(448, 448), tinyJpeg(200, 200)];
  const st = await app.handleApi("POST", "/api/image", async () => ({ prompt: "perfume on a shelf", aspect: "9:16", refImages }));
  assert.equal(st.status, 200);
  assert.equal(st.json.aspect, "9:16");
  assert.deepEqual([img.calls[0].width, img.calls[0].height], [720, 1280]);
  assert.equal(img.calls[0].refs, 4); // maks 4 input untuk klein
  assert.match(img.calls[0].prompt, /^A new photo in the exact visual style of reference images 0, 1, 2, 3/);
  // referensi terlalu besar / bukan JPEG / rasio aneh ditolak
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "x", refImages: [tinyJpeg(1024, 800)] }))).status, 400);
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "x", refImages: ["data:image/png;base64,AAAA"] }))).status, 400);
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "x", aspect: "3:7" }))).status, 400);
  // klein gagal → TIDAK ada cadangan schnell (boros neuron): error, halaman memakai grafis ikon
  const flaky = fakeImageAI(() => { throw new Error("5006: bad input"); });
  const fb = createApp({ client: null, workersAI: fakeAI({}), imageAI: flaky, knowledgeFiles, brandFiles });
  const r = await fb.handleApi("POST", "/api/image", async () => ({ prompt: "x", aspect: "4:5" }));
  assert.equal(r.status, 502);
  assert.equal(flaky.calls.length, 1);
  // filter keamanan → 422, tidak dicoba ulang ke model lain
  const nsfw = fakeImageAI(() => { throw new Error("3030: NSFW content detected"); });
  const n = createApp({ client: null, workersAI: fakeAI({}), imageAI: nsfw, knowledgeFiles, brandFiles });
  assert.equal((await n.handleApi("POST", "/api/image", async () => ({ prompt: "x" }))).status, 422);
  assert.equal(nsfw.calls.length, 1);
});

test("referensi ganda: maks 5 gambar dibaca sekaligus jadi prompt gaya + spec desain", async () => {
  let sent;
  const spec = { imageStyle: "Moody cinematic low-key light, warm amber grading", subject: "amber perfume bottles on dark marble", font: "serif-display", case: "UPPER", weight: "black", textPosition: "top", align: "center", textColor: "#fff", accentColor: "#E6A15C", bgColor: "zzz", overlay: "band", layout: "ngawur" };
  const vis = { async run(model, input) { sent = input; return { choices: [{ message: { content: "```json\n" + JSON.stringify(spec) + "\n```" } }] }; } };
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: vis, knowledgeFiles, brandFiles });
  const image = "data:image/jpeg;base64," + "A".repeat(400);
  const out = await app.handleApi("POST", "/api/describe", async () => ({ images: [image, image, image] }));
  assert.equal(out.status, 200);
  assert.equal(sent.messages[0].content.filter((c) => c.type === "image_url").length, 3);
  assert.match(out.json.prompt, /^Moody cinematic.*Subject: amber perfume/);
  assert.deepEqual(out.json.design, { font: "serif-display", case: "upper", weight: "black", textPosition: "top", align: "center", textColor: "#FFFFFF", accentColor: "#E6A15C", bgColor: "#16151A", overlay: "band", layout: "full-photo" });
  assert.equal((await app.handleApi("POST", "/api/describe", async () => ({ images: Array(6).fill(image) }))).status, 400);
  assert.equal(cleanDesign(null).font, "sans-modern");
});

test("visual per slide: cover foto, slide lain foto baru/ikon/ilustrasi dibatasi, highlight diisi", () => {
  const sl = (o) => slide({ headline: "Diskon 20% minggu ini", ...o });
  const out = polishScript(
    { hook: "h", caption: "c", hashtags: [], slides: [
      sl({ role: "cover", visual: "none" }),
      sl({ visual: "photo", visualPrompt: "wool scarf close-up" }),
      sl({ role: "list", visual: "photo", visualPrompt: "suitcase" }),
      sl({ visual: "photo", visualPrompt: "snowy street" }),
      sl({ role: "cta", visual: "illustration", visualPrompt: "gift box" }),
    ] },
    { hashtags: [] }, { slides: 5 }, "Diskon 20% minggu ini",
  );
  assert.deepEqual(out.slides.map((x) => x.visual), ["photo", "photo", "icon", "icon", "none"]); // maks 1 foto tambahan, maks 3 visual
  assert.equal(out.slides[0].visualPrompt, "");
  assert.equal(out.slides[4].visualPrompt, "");
  assert.equal(out.slides[1].highlight, "20%"); // highlight kosong → angka dari headline
  const one = polishScript({ hook: "h", caption: "c", hashtags: [], slides: [sl({ role: "single", visual: "icon", visualPrompt: "x" })] }, { hashtags: [] }, { slides: 1 });
  assert.equal(one.slides[0].visual, "photo");
});

test("gambar ikon 3D / ilustrasi: persegi 512, tanpa referensi, warna dari desain slide", async () => {
  const img = fakeImageAI();
  const app = createApp({ client: null, workersAI: fakeAI({}), imageAI: img, knowledgeFiles, brandFiles });
  const r = await app.handleApi("POST", "/api/image", async () => ({ prompt: "knitted wool scarf", kind: "icon", palette: ["#F7F6F2", "#8B1A1A"], aspect: "9:16", refImages: [tinyJpeg(100, 100)] }));
  assert.equal(r.status, 200);
  assert.equal(r.json.kind, "icon");
  assert.deepEqual([img.calls[0].width, img.calls[0].height, img.calls[0].refs], [512, 512, 0]);
  assert.match(img.calls[0].prompt, /^A single 3D icon of knitted wool scarf.*plain solid (white|pale \w+) background.*deep red.*No text/s);
  const il = await app.handleApi("POST", "/api/image", async () => ({ prompt: "two coats compared", kind: "illustration" }));
  assert.match(img.calls[1].prompt, /^Flat editorial vector illustration of two coats compared/);
  assert.equal(il.status, 200);
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "x", kind: "video" }))).status, 400);
});

test("cadangan teks: kuota Workers AI habis → Groq menulis, provider dilaporkan", async () => {
  const cf = { async run() { throw new Error("AiError: you have used up your daily free allocation of 10,000 neurons (4006)"); } };
  const sent = [];
  const groq = { name: "groq", model: "openai/gpt-oss-120b", async chat(messages, opts) { sent.push({ messages, opts }); return JSON.stringify({ ideas: [{ slot: 0, angle: "tips", title: "Judul dari Groq", summary: "S" }] }); } };
  const app = createApp({ client: null, workersAI: cf, textFallback: groq, knowledgeFiles, brandFiles });
  const out = await app.handleApi("POST", "/api/ideas", async () => ({ slots: [{ slot: 0, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }], angles }));
  assert.equal(out.status, 200);
  assert.equal(out.json.ideas[0].title, "Judul dari Groq");
  assert.equal(out.json.textProvider, "groq");
  assert.equal(sent[0].opts.json, true);
  assert.equal(sent[0].messages[0].role, "system");
  // tanpa cadangan: pesan kuota menyarankan GROQ_API_KEY
  const solo = createApp({ client: null, workersAI: cf, knowledgeFiles, brandFiles });
  const q = await solo.handleApi("POST", "/api/ideas", async () => ({ slots: [{ slot: 0, formatName: "Carousel", platform: "IG", slides: 5, angles: ["tips"] }], angles }));
  assert.equal(q.status, 429);
  assert.match(q.json.error, /GROQ_API_KEY/);
});

test("cadangan gambar: Workers AI gagal → job AI Horde, status ditanyakan lewat /api/image/job", async () => {
  const cf = { async run(model) { throw new Error("daily free allocation (4006)"); } };
  const jobs = [];
  const horde = {
    name: "ai-horde",
    async submit(x) { jobs.push(x); return { id: "job-12345678" }; },
    async check(id) { return { done: true, image: "data:image/webp;base64,QUFB" }; },
    async cancel() { return { cancelled: true }; },
  };
  const app = createApp({ client: null, workersAI: cf, imageAI: cf, imageFallback: horde, knowledgeFiles, brandFiles });
  const r = await app.handleApi("POST", "/api/image", async () => ({ prompt: "iced coffee on a table", aspect: "9:16" }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.pending, { provider: "ai-horde", id: "job-12345678" });
  assert.equal(jobs[0].aspect, "9:16");
  const st = await app.handleApi("POST", "/api/image/job", async () => ({ id: "job-12345678" }));
  assert.equal(st.json.image, "data:image/webp;base64,QUFB");
  assert.equal((await app.handleApi("POST", "/api/image/job", async () => ({ id: "../x" }))).status, 400);
  // ikon/ilustrasi tidak dikirim ke Horde (terlalu lambat): error, halaman memakai ikon Lucide
  assert.equal((await app.handleApi("POST", "/api/image", async () => ({ prompt: "scarf", kind: "icon" }))).status, 429);
  assert.equal(jobs.length, 1);
});

test("groqText: mode JSON ditolak → diulang tanpa mode JSON; gpt-oss memakai reasoning_effort rendah", async () => {
  const { groqText } = await import("../src/fallbacks.js");
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.response_format) return new Response(JSON.stringify({ error: { message: "Failed to validate JSON", code: "json_validate_failed" } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  };
  const g = groqText("gsk_test", undefined, fetchImpl);
  assert.equal(await g.chat([{ role: "user", content: "hi" }], { json: true, max_tokens: 100 }), '{"ok":true}');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].reasoning_effort, "low");
  assert.equal(bodies[0].max_tokens, 2100);
  assert.equal(groqText(""), null);
});
