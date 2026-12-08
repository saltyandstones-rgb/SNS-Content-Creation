// Server lokal: menyajikan index.html dan menyambungkannya ke Claude.
// Jalankan: npm install && npm start  → buka http://localhost:3000
//
// Kredensial: `ant auth login` (disarankan) atau ANTHROPIC_API_KEY di .env / environment.
// Server hanya mendengarkan di 127.0.0.1 (tidak terbuka ke jaringan) dan tidak di-deploy ke mana pun.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
await loadDotEnv(path.join(here, ".env"));

const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const client = new Anthropic();

// ---------------------------------------------------------------------------
// Knowledge base: semua file .md di knowledge/ dibaca ulang tiap permintaan,
// jadi aturan bisa diedit tanpa restart.
// ---------------------------------------------------------------------------
async function loadKnowledge() {
  const dir = path.join(here, "knowledge");
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  const parts = await Promise.all(
    files.map(async (f) => `<file name="${f}">\n${await fs.readFile(path.join(dir, f), "utf8")}\n</file>`),
  );
  return parts.join("\n\n");
}

const ROLE_GUIDE = `Role slide yang tersedia (desainnya sudah ada sebagai template, kamu hanya mengisi teks):
- cover: slide pertama carousel/motion. headline = hook. body boleh kosong.
- single: satu-satunya slide (single image, story, motion static). headline = hook, body = 1 kalimat penjelas.
- stat: angka besar. stat = angkanya, headline = keterangan angka, source = sumber. Hanya jika angkanya ada di knowledge brand.
- quote: kalimat kutipan/analogi besar. headline = kutipannya, body = penjelasan singkat.
- point: satu poin penting. headline = poinnya, body = penjelasan.
- list: headline pendek + items berisi 2-4 poin.
- cta: penutup. headline = ringkasan manfaat, body = ajakan singkat.
Field yang tidak dipakai sebuah role diisi string kosong "" (atau array kosong untuk items).`;

async function systemPrompt() {
  return [
    {
      type: "text",
      text: `Kamu adalah copywriter senior di sebuah agency konten media sosial di Indonesia.
Tugasmu menulis isi konten (ide, hook, teks per slide, caption) yang nantinya otomatis dimasukkan ke template desain.
Ikuti knowledge base di bawah ini dengan ketat; itu standar agency yang tidak boleh dilanggar.

<knowledge_base>
${await loadKnowledge()}
</knowledge_base>

${ROLE_GUIDE}`,
      cache_control: { type: "ephemeral" },
    },
  ];
}

// ---------------------------------------------------------------------------
// Data brand: satu file JSON per brand di knowledge/brands/ (file berawalan "_" diabaikan).
// Dibaca ulang tiap permintaan, jadi klien baru langsung muncul tanpa restart.
// ---------------------------------------------------------------------------
const text = z.string().trim().min(1);
const TopicSchema = z.object({
  pillar: text,
  subject: text,
  pain: text,
  stat: z.object({ v: text, label: text, src: z.string().default("") }),
  tips: z.array(text).min(1),
  analogy: z.array(text).length(3),
  caseStudy: z.object({ who: text, before: text, after: text }),
  trend: text,
  moment: text,
});
const BrandSchema = z.object({
  name: text,
  handle: text,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "harus format #rrggbb"),
  desc: text,
  cta: text,
  audience: z.string().default(""),
  tone: z.array(z.string()).default([]),
  avoid: z.array(z.string()).default([]),
  hashtags: z.array(z.string()).default([]),
  topics: z.array(TopicSchema).min(1),
});
const BRANDS_DIR = path.join(here, "knowledge", "brands");

async function loadBrands() {
  const files = (await fs.readdir(BRANDS_DIR)).filter((f) => f.endsWith(".json") && !f.startsWith("_")).sort();
  const brands = [];
  const problems = [];
  for (const file of files) {
    const id = file.replace(/\.json$/, "");
    try {
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("nama file hanya boleh huruf kecil, angka, dan tanda -");
      const raw = JSON.parse(await fs.readFile(path.join(BRANDS_DIR, file), "utf8"));
      const parsed = BrandSchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`kolom "${issue.path.join(".")}" ${friendlyIssue(issue)}`);
      }
      brands.push({ id, ...parsed.data });
    } catch (err) {
      problems.push({ file, error: err instanceof SyntaxError ? `JSON tidak valid (${err.message})` : err.message });
    }
  }
  return { brands, problems };
}

// Pesan validasi dalam bahasa Indonesia untuk orang yang mengedit file brand.
function friendlyIssue(issue) {
  if (issue.code === "invalid_type") return /undefined/.test(issue.message) ? "wajib diisi" : `harus berupa ${issue.expected === "array" ? "daftar [ ... ]" : issue.expected === "object" ? "objek { ... }" : "teks"}`;
  if (issue.code === "too_small") return issue.origin === "string" ? "tidak boleh kosong" : `minimal ${issue.minimum} item`;
  if (issue.code === "too_big") return `maksimal ${issue.maximum} item`;
  return issue.message;
}

async function getBrand(id) {
  const { brands } = await loadBrands();
  const brand = brands.find((b) => b.id === id);
  if (!brand) throw new HttpError(404, `Brand "${id}" tidak ditemukan di knowledge/brands/.`);
  return brand;
}

function brandBlock(brand) {
  return `<brand>
Nama: ${brand.name}
Handle: ${brand.handle}
Bidang: ${brand.desc}
Target audiens: ${brand.audience || "(tidak diisi)"}
Gaya bahasa: ${brand.tone.length ? brand.tone.join(", ") : "(ikuti aturan umum)"}
Kata/klaim yang dilarang: ${brand.avoid.length ? brand.avoid.join(", ") : "(tidak ada tambahan)"}
Hashtag wajib: ${brand.hashtags.length ? brand.hashtags.join(", ") : "(tidak ada)"}
CTA standar: ${brand.cta}
Topik & bahan di knowledge brand (satu-satunya sumber fakta, angka, studi kasus, tren, dan momen yang boleh dipakai):
${JSON.stringify(brand.topics, null, 2)}
</brand>`;
}

// ---------------------------------------------------------------------------
// Panggilan ke Claude
// ---------------------------------------------------------------------------
async function askClaude({ schema, userText, effort = "medium" }) {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system: await systemPrompt(),
    messages: [{ role: "user", content: userText }],
  });
  if (response.stop_reason === "refusal") {
    throw new HttpError(422, `AI menolak permintaan ini (${response.stop_details?.category ?? "tanpa kategori"}).`);
  }
  if (response.stop_reason === "max_tokens") {
    throw new HttpError(502, "Jawaban AI terpotong (max_tokens). Coba kurangi jumlah konten.");
  }
  if (!response.parsed_output) throw new HttpError(502, "Jawaban AI tidak sesuai format.");
  return { data: response.parsed_output, usage: response.usage, model: response.model };
}

// 1) Ide: satu panggilan untuk semua slot, supaya angle & topik bervariasi.
async function generateIdeas({ brand, pillars, notes, slots, angles }) {
  const angleIds = angles.map((a) => a.id);
  const schema = z.object({
    ideas: z.array(
      z.object({
        slot: z.number().int(),
        pillar: z.string(),
        angle: z.enum(angleIds),
        title: z.string(),
        summary: z.string(),
      }),
    ),
  });
  const userText = `${brandBlock(brand)}

Fokus pilar: ${pillars.length ? pillars.join(", ") : "bebas, campur semua pilar"}
Catatan dari tim: ${notes?.trim() ? notes.trim() : "(tidak ada)"}

Buat tepat ${slots.length} ide konten, satu untuk setiap slot berikut. Untuk tiap slot, pilih angle HANYA dari daftar angle yang diizinkan di slot itu.
${slots.map((s) => `- slot ${s.slot}: ${s.formatName} (${s.platform}), ${s.slides} slide, angle yang diizinkan: ${s.angles.join(", ")}`).join("\n")}

Aturan:
- Judul maksimal 90 karakter, tajam, spesifik, tidak clickbait murahan.
- summary 1 kalimat (maks 120 karakter).
- Jangan ada dua ide dengan topik DAN angle yang sama.
- pillar harus salah satu pilar dari knowledge brand.`;
  const { data, usage } = await askClaude({ schema, userText, effort: "medium" });
  return { ideas: data.ideas, usage };
}

// 2) Script per ide: hook, teks per slide, ekspresi talent, caption.
async function generateScript({ brand, idea, format, expressionTags, previous }) {
  const roles = ["cover", "single", "stat", "quote", "point", "list", "cta"];
  const schema = z.object({
    hook: z.string(),
    expression: z.array(z.enum(expressionTags)),
    slides: z.array(
      z.object({
        role: z.enum(roles),
        headline: z.string(),
        highlight: z.string(),
        body: z.string(),
        stat: z.string(),
        source: z.string(),
        items: z.array(z.string()),
        motion: z.string(),
      }),
    ),
    caption: z.string(),
    hashtags: z.array(z.string()),
  });
  const userText = `${brandBlock(brand)}

Tulis script lengkap untuk konten ini:
- Format: ${format.name} (${format.plat}), TEPAT ${format.slides} slide${format.motion ? ", berupa video motion pendek (loop 4:5)" : ""}
- Angle: ${idea.angle}
- Pilar: ${idea.pillar}
- Judul: ${idea.title}
- Ringkasan: ${idea.summary}
${previous ? `\nIni permintaan DESAIN ULANG. Versi sebelumnya memakai hook: "${previous}". Buat versi yang jelas berbeda (hook, sudut, dan struktur).` : ""}

Ketentuan:
- slides harus berisi tepat ${format.slides} item dan mengikuti struktur di aturan copywriting.
- highlight harus potongan persis dari headline slide yang sama (kosongkan untuk slide stat).
- expression: 1-3 tag ekspresi wajah/gestur talent yang paling cocok untuk slide cover, dipilih dari daftar yang tersedia.
- motion: ${format.motion ? "arahan animasi singkat per slide (contoh: 'headline masuk dari bawah, talent slide dari kanan')." : 'isi "" (bukan konten motion).'}
- hashtags tanpa tanda #.`;
  const { data, usage } = await askClaude({ schema, userText, effort: "medium" });
  return { script: data, usage };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, "Permintaan terlalu besar.");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "Body bukan JSON yang valid.");
  }
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function requireFields(body, fields) {
  for (const f of fields) if (body[f] == null) throw new HttpError(400, `Field "${f}" wajib diisi.`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return send(res, 200, await fs.readFile(path.join(here, "index.html"), "utf8"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      return send(res, 200, await checkAccess());
    }
    if (req.method === "GET" && url.pathname === "/api/brands") {
      return send(res, 200, await loadBrands());
    }
    if (req.method === "POST" && url.pathname === "/api/ideas") {
      const body = await readJson(req);
      requireFields(body, ["brandId", "slots", "angles"]);
      if (!Array.isArray(body.slots) || body.slots.length < 1 || body.slots.length > 20)
        throw new HttpError(400, "Jumlah konten harus 1-20.");
      const brand = await getBrand(body.brandId);
      return send(res, 200, await generateIdeas({ pillars: [], ...body, brand }));
    }
    if (req.method === "POST" && url.pathname === "/api/script") {
      const body = await readJson(req);
      requireFields(body, ["brandId", "idea", "format", "expressionTags"]);
      const brand = await getBrand(body.brandId);
      return send(res, 200, await generateScript({ ...body, brand }));
    }
    send(res, 404, { error: "Tidak ditemukan." });
  } catch (err) {
    const { status, message } = describeError(err);
    if (status >= 500) console.error(err);
    send(res, status, { error: message });
  }
});

// Cek kredensial & akses model lewat Models API (tidak memakan token). Hasil disimpan 60 detik.
let accessCache = null;
async function checkAccess() {
  if (accessCache && Date.now() - accessCache.at < 60_000) return accessCache.result;
  let result;
  try {
    await client.models.retrieve(MODEL);
    result = { ai: true, model: MODEL };
  } catch (err) {
    result = { ai: false, model: MODEL, reason: describeError(err).message };
  }
  accessCache = { at: Date.now(), result };
  return result;
}

function describeError(err) {
  if (err instanceof HttpError) return { status: err.status, message: err.message };
  if (err instanceof Anthropic.AuthenticationError)
    return { status: 401, message: "Kredensial Claude tidak valid atau belum diatur. Jalankan `ant auth login` atau isi ANTHROPIC_API_KEY." };
  if (err instanceof Anthropic.PermissionDeniedError)
    return { status: 403, message: "Akun Claude ini tidak punya akses ke model yang dipakai." };
  if (err instanceof Anthropic.RateLimitError) return { status: 429, message: "Batas pemakaian Claude tercapai. Coba lagi sebentar lagi." };
  if (err instanceof Anthropic.BadRequestError) return { status: 400, message: `Permintaan ke Claude ditolak: ${err.message}` };
  if (err instanceof Anthropic.APIConnectionError) return { status: 502, message: "Tidak bisa terhubung ke Claude. Cek koneksi internet." };
  if (err instanceof Anthropic.APIError) return { status: 502, message: `Error dari Claude (${err.status}).` };
  if (err?.message?.includes("Could not resolve authentication"))
    return { status: 401, message: "Belum ada kredensial Claude. Jalankan `ant auth login` atau isi ANTHROPIC_API_KEY di .env." };
  return { status: 500, message: "Terjadi kesalahan di server." };
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`SNS Content Studio berjalan di http://localhost:${PORT}  (model: ${MODEL})`);
});

// Pembaca .env sederhana (tanpa dependensi). Variabel yang sudah ada di environment tidak ditimpa.
async function loadDotEnv(file) {
  let text;
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (value && process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
