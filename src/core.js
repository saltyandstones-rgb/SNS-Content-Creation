// Logika inti, dipakai bersama oleh server lokal (server.js) dan Cloudflare Worker (worker.js).
// Tidak memakai API khusus Node atau Workers: sumber knowledge & brand disuntikkan dari luar.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const DEFAULT_MODEL = "claude-opus-5-5";
// Model gratis (kuota harian) di Cloudflare Workers AI, dipakai kalau tidak ada kredensial Claude.
export const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
// Model gambar di Workers AI (kuota gratis harian). FLUX.2 klein: ukuran bebas (4:5, 9:16) dan
// bisa menerima sampai 4 gambar referensi gaya. ±75-95 neuron per gambar.
export const DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
// Cadangan kalau klein gagal (bukan karena kuota/filter): selalu 1024×1024, tanpa referensi gambar.
// Ukuran gambar per rasio konten (kelipatan 16, sisi terpanjang ±1280 supaya hemat kuota).
export const IMAGE_SIZES = { "4:5": [768, 960], "9:16": [720, 1280], "1:1": [896, 896] };
export const MAX_REF_IMAGES = 5; // diunggah tim (dibaca AI vision)
export const MAX_REF_INPUTS = 4; // dikirim ke FLUX.2 klein (batas model)

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Validasi data brand (knowledge/brands/*.json)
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
  // Opsional & TIDAK dipakai AI: hanya bahan template cadangan saat AI tidak tersedia.
  topics: z.array(TopicSchema).default([]),
  // Opsional: gaya desain slide. "nocturne" = tema gelap-ungu (lihat knowledge/brands/README.md).
  design: z
    .object({
      theme: z.enum(["klasik", "nocturne"]).default("klasik"),
      wordmark: z.string().optional(),
      badge: z.string().optional(),
      logo: z.string().optional(),
    })
    .optional(),
});

// Pesan validasi dalam bahasa Indonesia untuk orang yang mengedit file brand.
function friendlyIssue(issue) {
  if (issue.code === "invalid_type")
    return /undefined/.test(issue.message)
      ? "wajib diisi"
      : `harus berupa ${issue.expected === "array" ? "daftar [ ... ]" : issue.expected === "object" ? "objek { ... }" : "teks"}`;
  if (issue.code === "too_small") return issue.origin === "string" ? "tidak boleh kosong" : `minimal ${issue.minimum} item`;
  if (issue.code === "too_big") return `maksimal ${issue.maximum} item`;
  return issue.message;
}

/** files: [{ file: "tokorapi.json", text: "..." }] → { brands, problems } */
export function parseBrandFiles(files) {
  const brands = [];
  const problems = [];
  for (const { file, text: raw } of [...files].sort((a, b) => a.file.localeCompare(b.file))) {
    if (!file.endsWith(".json") || file.startsWith("_")) continue;
    const id = file.replace(/\.json$/, "");
    try {
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("nama file hanya boleh huruf kecil, angka, dan tanda -");
      const parsed = BrandSchema.safeParse(JSON.parse(raw));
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

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------
const ROLE_GUIDE = `Role slide yang tersedia (desainnya sudah ada sebagai template, kamu hanya mengisi teks):
- cover: slide pertama carousel/motion. headline = hook. body boleh kosong.
- single: satu-satunya slide (single image, story, motion static). headline = hook, body = 1 kalimat penjelas.
- stat: angka besar. stat = angkanya, headline = keterangan angka, source = sumber. Hanya jika angkanya tertulis di arahan konten tim.
- quote: kalimat kutipan/analogi besar. headline = kutipannya, body = penjelasan singkat.
- point: satu poin penting. headline = poinnya, body = penjelasan.
- list: headline pendek + items berisi 2-4 poin.
- cta: penutup. headline = ringkasan manfaat, body = ajakan singkat.
Field yang tidak dipakai sebuah role diisi string kosong "" (atau array kosong untuk items).`;

/** files: [{ file: "copywriting.md", text: "..." }] */
function systemPrompt(knowledgeFiles) {
  const kb = [...knowledgeFiles]
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((f) => `<file name="${f.file}">\n${f.text}\n</file>`)
    .join("\n\n");
  return [
    {
      type: "text",
      text: `Kamu adalah copywriter senior di sebuah agency konten media sosial di Indonesia.
Tugasmu menulis isi konten (ide, hook, teks per slide, caption) yang nantinya otomatis dimasukkan ke template desain.
Ikuti knowledge base di bawah ini dengan ketat; itu standar agency yang tidak boleh dilanggar.

<knowledge_base>
${kb}
</knowledge_base>

${ROLE_GUIDE}`,
      cache_control: { type: "ephemeral" },
    },
  ];
}

// Dipakai halaman (tanpa pilihan brand): konten tanpa nama/handle brand, semua dari arahan.
export const NEUTRAL_BRAND = { id: "umum", name: "", handle: "", color: "#ff5a36", desc: "", cta: "", audience: "", tone: [], avoid: [], hashtags: [], topics: [] };

function brandBlock(brand) {
  if (!brand.name)
    return `Tidak ada profil brand. Nama brand/produk, sasaran, nada, dan ajakan (CTA) diambil dari arahan konten tim; kalau arahan tidak menyebut nama brand, jangan mengarang nama. Jangan mengarang angka, nama klien, atau berita yang tidak tertulis di arahan.`;
  return `<brand>
Nama: ${brand.name}
Handle: ${brand.handle}
Bidang: ${brand.desc}
Target audiens: ${brand.audience || "(tidak diisi)"}
Gaya bahasa: ${brand.tone.length ? brand.tone.join(", ") : "(ikuti aturan umum)"}
Kata/klaim yang dilarang: ${brand.avoid.length ? brand.avoid.join(", ") : "(tidak ada tambahan)"}
Hashtag wajib: ${brand.hashtags.length ? brand.hashtags.join(", ") : "(tidak ada)"}
CTA standar: ${brand.cta}
</brand>
Identitas brand di atas hanya untuk nada & ajakan. ISI konten (tema, pesan, fakta, promo, momen) 100% dari arahan konten tim. Jangan mengarang angka, nama klien, atau berita yang tidak tertulis di arahan.`;
}

const cleanNotes = (n) => (typeof n === "string" ? n.trim().slice(0, 500) : "");
const arahanBlock = (notes) =>
  cleanNotes(notes)
    ? `<arahan_konten>\n${cleanNotes(notes)}\n</arahan_konten>\nARAHAN KONTEN dari tim adalah KUNCI UTAMA dan SATU-SATUNYA sumber isi: tema, pesan, fakta, angka, promo, dan suasana konten mengikuti arahan ini.`
    : "Arahan konten: (tidak ada)";

// Arahan diulang di AKHIR prompt (model kecil paling patuh pada instruksi terakhir).
function arahanEnd(notes, kind, format) {
  const n = cleanNotes(notes);
  if (!n) return "";
  if (kind === "ide")
    return `\nWAJIB, ARAHAN KONTEN DARI TIM (kunci utama, lebih penting dari angle):\n"${n}"\nSetiap ide harus jelas menjalankan arahan ini (tema, sasaran, pesan, promo/ajakan). Ide yang tidak nyambung dengan arahan = salah.`;
  const where = format?.slides === 1 ? "headline atau body slide itu" : "slide terakhir (cta)";
  return `\nWAJIB, ARAHAN KONTEN DARI TIM (kunci utama):\n"${n}"\n- Hook dan isi slide membahas arahan ini.\n- Promo/penawaran/ajakan yang disebut di arahan WAJIB tertulis jelas di ${where} dan di caption.\n- Nada & suasana mengikuti arahan.\n- imagePrompt memvisualkan arahan ini.`;
}

const STOP = new Set("yang untuk dengan dalam pada dari akan juga atau agar supaya tapi tetapi karena kalau jika sudah belum masih lagi bisa mau ingin harus sangat lebih paling buat bikin kasih tolong konten tema nada suasana tekankan fokus ajak arahan tentang seperti para semua setiap kami kamu mereka saya kita ini itu sini sana jadi biar banget aja saja lewat via oleh secara".split(" "));
/** Kata khas dari arahan (bukan kata umum dan bukan kata yang sudah ada di deskripsi brand). */
export function arahanKeywords(notes, brand) {
  const known = `${brand?.name || ""} ${brand?.desc || ""}`.toLowerCase();
  const words = cleanNotes(notes).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter((w) => (w.length >= 4 || /\d/.test(w)) && !STOP.has(w) && !known.includes(w)))];
}
const countHits = (text, keys) => {
  const t = String(text).toLowerCase();
  // cocok juga untuk bentuk berimbuhan sederhana (konsultasi ↔ berkonsultasi)
  return keys.filter((k) => t.includes(k) || (k.length > 6 && t.includes(k.slice(0, -2)))).length;
};
export const hitsArahan = (text, keys, min = 1) => countHits(text, keys) >= Math.min(min, keys.length);

// Gaya gambar (mirip preset di aplikasi gambar AI), diterjemahkan jadi kata kunci prompt.
export const IMAGE_STYLES = {
  none: "",
  cinematic: "cinematic film still, dramatic lighting, anamorphic lens, shallow depth of field, rich color grading, atmospheric",
  creative: "creative artistic concept, imaginative composition, unusual perspective, artistic lighting, surreal touches",
  dynamic: "dynamic composition, sense of motion, energetic diagonal angle, high contrast, vivid details",
  fashion: "high-fashion editorial photography, styled wardrobe, studio lighting, glossy magazine look",
  portrait: "portrait photography, 85mm lens, soft key light, creamy bokeh background, sharp focus on the subject",
  stock: "clean commercial stock photo, bright even lighting, natural colors, simple uncluttered background",
  vibrant: "vibrant saturated colors, bold punchy palette, bright lighting, high energy",
};

// Variasi shot: tiap konten dalam satu racikan mendapat shot berbeda supaya gambar tidak monoton.
export const SHOT_VARIANTS = [
  "close-up shot focusing on the main subject",
  "wide establishing shot showing the full setting",
  "overhead flat lay, top-down view",
  "low angle shot looking up at the subject",
  "over-the-shoulder lifestyle shot of the subject in use",
  "macro detail shot of textures and small details",
  "eye-level medium shot with the subject off-center (rule of thirds)",
  "candid in-the-moment shot with natural motion",
  "symmetrical centered composition with negative space",
  "dramatic side view silhouette against the light",
];
export const shotFor = (variant) =>
  SHOT_VARIANTS[Number.isInteger(variant) && variant >= 0 ? variant % SHOT_VARIANTS.length : Math.floor(Math.random() * SHOT_VARIANTS.length)];

const NO_TEXT = "No text, no letters, no words, no numbers, no logos, no watermark, no cartoon.";

// Spesifikasi desain slide yang dibaca dari gambar referensi (dipakai halaman untuk font, posisi teks, warna).
export const DESIGN_ENUMS = {
  font: ["serif-elegant", "serif-display", "sans-modern", "sans-condensed", "handwritten", "mono", "rounded"],
  case: ["upper", "normal"],
  weight: ["light", "regular", "bold", "black"],
  textPosition: ["top", "center", "bottom"],
  align: ["left", "center", "right"],
  overlay: ["gradient", "box", "band", "none"],
  layout: ["full-photo", "split", "framed", "minimal"],
};
export const DEFAULT_DESIGN = { font: "sans-modern", case: "normal", weight: "bold", textPosition: "bottom", align: "left", textColor: "#FFFFFF", accentColor: "#FF5A36", bgColor: "#16151A", overlay: "gradient", layout: "full-photo" };
const HEX = /^#[0-9a-f]{6}$/i;
const toHex = (v) => {
  const t = String(v || "").trim();
  if (HEX.test(t)) return t.toUpperCase();
  const m = t.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toUpperCase() : "";
};
/** Rapikan spec desain dari AI: nilai di luar pilihan diganti bawaan. */
export function cleanDesign(d) {
  const out = { ...DEFAULT_DESIGN };
  if (!d || typeof d !== "object") return out;
  for (const [k, opts] of Object.entries(DESIGN_ENUMS)) {
    const v = String(d[k] ?? "").trim().toLowerCase();
    if (opts.includes(v)) out[k] = v;
  }
  for (const k of ["textColor", "accentColor", "bgColor"]) out[k] = toHex(d[k]) || out[k];
  return out;
}

// Gambar referensi untuk FLUX.2 klein: JPEG data URL, maks 512×512 (dikecilkan di halaman).
function jpegSize(bytes) {
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) return null;
    const mk = bytes[i + 1];
    if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc)
      return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  return null;
}
export function refInputs(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new HttpError(400, "refImages harus berupa daftar gambar.");
  return list.slice(0, MAX_REF_INPUTS).map((u) => {
    const m = typeof u === "string" && u.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) throw new HttpError(400, "Gambar referensi untuk pembuat gambar harus JPEG.");
    if (m[1].length > 400_000) throw new HttpError(413, "Gambar referensi terlalu besar.");
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const sz = jpegSize(bytes);
    if (!sz || sz.w > 512 || sz.h > 512) throw new HttpError(400, "Gambar referensi maksimal 512×512 piksel.");
    return bytes;
  });
}
// Nama warna kasar dari hex (FLUX lebih paham "deep red" daripada "#8B1A1A").
export function colorName(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return "";
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (sat < 0.15 || d < 0.08) return l > 0.9 ? "white" : l > 0.7 ? "light grey" : l > 0.35 ? "grey" : l > 0.12 ? "charcoal" : "black";
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  const hue = h < 15 || h >= 345 ? "red" : h < 40 ? "orange" : h < 65 ? "yellow" : h < 160 ? "green" : h < 195 ? "teal" : h < 255 ? "blue" : h < 290 ? "purple" : "pink";
  const tone = l > 0.82 ? "pale " : l > 0.62 ? "light " : l < 0.35 ? "deep " : "";
  if (hue === "orange" && l > 0.6 && sat < 0.6) return "warm beige";
  if (hue === "orange" && l < 0.4) return "brown";
  return tone + hue;
}
export function graphicPrompt(kind, desc, palette) {
  const cols = (Array.isArray(palette) ? palette : []).slice(0, 3).map(colorName).filter(Boolean);
  const [bg, ...rest] = cols;
  const plain = `plain solid ${bg || "soft neutral"} background`;
  const tones = rest.length ? `Color accents: ${[...new Set(rest)].join(" and ")}.` : "";
  const clean = "No text, no letters, no words, no numbers, no logos, no watermark.";
  return kind === "icon"
    ? `A single 3D icon of ${desc}, centered, glossy clay 3D render, soft rounded shapes, soft studio lighting, gentle shadow, ${plain}, minimal, generous empty space around it. ${tones} ${clean}`
    : `Flat editorial vector illustration of ${desc}, simple bold shapes, clean minimal composition, centered, ${plain}. ${tones} ${clean}`;
}
// Kalimat pembuka prompt saat gambar referensi ikut dikirim ke FLUX.2 klein.
export function refStyleLead(n, style = "none") {
  const imgs = n > 1 ? `images ${Array.from({ length: n }, (_, i) => i).join(", ")}` : "image 0";
  return IMAGE_STYLES[style]
    ? `A new photo inspired by the color palette and mood of reference ${imgs}, but in the visual style described below. Different composition and scene from the references.`
    : `A new photo in the exact visual style of reference ${imgs} (color grading, lighting, mood, texture, palette). Different composition and scene from the references.`;
}

/**
 * Prompt gambar akhir tanpa AI (cadangan kalau penyusun prompt gagal).
 * Urutan: GAYA dulu (paling kuat), lalu adegan konten, shot, lalu unsur referensi (subjek, warna, mood) saja.
 * Tidak memakai tema/warna brand.
 */
export function imagePromptFor(desc, { style = "none", reference = "", shot = "" } = {}) {
  const ref = String(reference || "").trim().slice(0, 600);
  const look = IMAGE_STYLES[style];
  return [
    look ? `${look[0].toUpperCase()}${look.slice(1)}` : ref ? "" : "Realistic photography, natural light",
    String(desc || "").trim().slice(0, 500),
    shot && `Composition: ${shot}`,
    ref && `Use the subject, color palette, and mood from this reference, but NOT its exact composition${look ? " or its photographic style" : ""}: ${ref}`,
    `High detail, Instagram post. ${NO_TEXT}`,
  ]
    .filter(Boolean)
    .join(". ")
    .replace(/\.\s*\./g, ".");
}

// ---------------------------------------------------------------------------
// Rapikan script dari AI (berlaku untuk Claude maupun Workers AI)
// ---------------------------------------------------------------------------
export const VISUALS = ["photo", "icon", "illustration", "none"];
const numbersIn = (s) => (String(s).match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/[.,]/g, ""));

/** Aturan agency yang dijaga di kode, bukan hanya di prompt. */
export function polishScript(sc, brand, format, notes = "") {
  // Angka di slide stat harus tertulis di arahan konten; kalau tidak, slide diubah jadi poin biasa.
  const known = new Set(numbersIn(cleanNotes(notes)));
  const noteText = cleanNotes(notes).toLowerCase();
  const slides = sc.slides.slice(0, format.slides).map((s) => {
    const out = { ...s, headline: s.headline.trim(), body: s.body.trim(), items: s.items.map((x) => x.trim()).filter(Boolean) };
    if (out.role === "stat") {
      const nums = numbersIn(out.stat);
      if (!nums.length || !nums.every((n) => known.has(n))) Object.assign(out, { role: "point", stat: "", source: "" });
    }
    // Sumber hanya boleh yang tertulis di arahan (halaman menampilkan pengingat kalau kosong).
    if (out.source && !(noteText && noteText.includes(out.source.trim().toLowerCase()))) out.source = "";
    // Highlight harus potongan persis dari headline. Kosong → angka/promo di headline (kalau ada).
    if (out.highlight && !out.headline.toLowerCase().includes(out.highlight.trim().toLowerCase())) out.highlight = "";
    if (!out.highlight && out.role !== "stat") out.highlight = (out.headline.match(/\d+(?:[.,]\d+)*\s?(?:%|rb|ribu|jt|juta|k)?/i) || [""])[0].trim();
    return out;
  });
  // Visual per slide: cover selalu foto utama; slide lain foto BARU / ikon 3D / ilustrasi / tanpa visual (teks saja).
  // Dibatasi supaya hemat kuota: maks 1 foto tambahan dan 3 visual tambahan per konten.
  let photos = 0, extras = 0;
  slides.forEach((x, i) => {
    let v = VISUALS.includes(x.visual) ? x.visual : "none";
    const vp = String(x.visualPrompt || "").trim().slice(0, 300);
    if (i === 0) v = "photo";
    else if (format.slides === 1 || x.role === "stat" || vp.length < 3) v = "none";
    else {
      if (v === "photo" && (x.role === "list" || photos >= 1)) v = "icon";
      if (v !== "none" && extras >= 3) v = "none";
    }
    if (i > 0 && v !== "none") { extras++; if (v === "photo") photos++; }
    x.visual = v;
    x.visualPrompt = i > 0 && v !== "none" ? vp : "";
    // Kata kunci ikon garis (Lucide) untuk mode tanpa gambar AI; dicocokkan ke koleksi ikon di halaman.
    x.icon = String(x.icon || "").toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-").slice(0, 40);
  });
  // Hashtag: tanpa #/spasi, tanpa duplikat, hashtag wajib brand selalu ikut, maksimal 10.
  const seen = new Set();
  const hashtags = [...brand.hashtags, ...sc.hashtags]
    .map((h) => String(h).replace(/^#+/, "").replace(/\s+/g, ""))
    .filter((h) => h && !seen.has(h.toLowerCase()) && seen.add(h.toLowerCase()))
    .slice(0, 10);
  // Caption tidak perlu memuat hashtag (ditambahkan dari daftar di atas).
  const caption = sc.caption.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/u, "").trim();
  return { ...sc, hook: sc.hook.trim(), slides, hashtags, caption };
}

// ---------------------------------------------------------------------------
// Aplikasi: router API yang tidak bergantung pada platform
// ---------------------------------------------------------------------------
/**
 * @param {object} opts
 * @param {Anthropic} opts.client
 * @param {string} [opts.model]
 * @param {() => Promise<{file:string,text:string}[]>} opts.knowledgeFiles  aturan .md
 * @param {() => Promise<{file:string,text:string}[]>} opts.brandFiles      file brand .json
 * @param {string} [opts.missingKeyHint]  pesan saat kredensial Claude belum ada
 * @param {object} [opts.workersAI]  binding env.AI Cloudflare; kalau diisi (dan `client` kosong) teks ditulis Workers AI
 */
export function createApp({ client, model = DEFAULT_MODEL, knowledgeFiles, brandFiles, missingKeyHint, workersAI, imageAI, imageModel = DEFAULT_IMAGE_MODEL, textFallback = null, imageFallback = null }) {
  const keyHint = missingKeyHint || "Kredensial Claude belum diatur.";
  // Teks: Workers AI dulu; kalau gagal/kuota habis → penulis cadangan gratis (Groq) kalau kuncinya ada.
  const useWorkersAI = !client && !!(workersAI || textFallback);
  if (useWorkersAI && !model.startsWith("@")) model = DEFAULT_WORKERS_AI_MODEL;

  async function loadBrands() {
    return parseBrandFiles(await brandFiles());
  }

  async function getBrand(id) {
    const brand = (await loadBrands()).brands.find((b) => b.id === id);
    if (!brand) throw new HttpError(404, `Brand "${id}" tidak ditemukan di knowledge/brands/.`);
    return brand;
  }

  // Workers AI: mode JSON bebas + contoh format di prompt, lalu dirapikan (`normalize`) dan divalidasi zod.
  // (Mode json_schema yang ketat membuat model kecil menjawab array kosong atau mengulang tanpa henti.)
  const isQuota = (err) => /3036|4006|daily|allocation|neuron/i.test(String(err?.message || err));
  /** Satu panggilan chat: Workers AI → cadangan (Groq). Hasil: { data (teks/objek), usage, provider }. */
  async function runText(messages, { json = false, max_tokens = 1800, temperature = 0.6 } = {}) {
    let firstErr = null;
    if (workersAI) {
      try {
        const out = await workersAI.run(model, {
          messages,
          ...(json ? { response_format: { type: "json_object" } } : {}),
          max_tokens,
          temperature,
          // Gemma/Qwen: matikan mode "berpikir" supaya cepat & hemat kuota.
          ...(/gemma|qwen/i.test(model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        });
        // Llama mengembalikan `response`; model lain memakai format OpenAI (`choices[0].message.content`).
        return { data: out?.response ?? out?.choices?.[0]?.message?.content, usage: out?.usage, provider: "workers-ai" };
      } catch (err) {
        firstErr = err;
        if (!textFallback) throw err;
        console.warn(`Workers AI gagal (${String(err?.message || err).slice(0, 120)}), pakai ${textFallback.name}`);
      }
    }
    try {
      return { data: await textFallback.chat(messages, { json, max_tokens, temperature }), provider: textFallback.name };
    } catch (err) {
      // Laporkan penyebab utama: kuota Workers AI habis lebih jelas daripada error cadangan.
      if (firstErr && isQuota(firstErr)) {
        const e = new Error(`${firstErr.message} | cadangan ${textFallback.name}: ${err.message}`);
        throw e;
      }
      throw err;
    }
  }

  // Workers AI: mode JSON bebas + contoh format di prompt, lalu dirapikan (`normalize`) dan divalidasi zod.
  // (Mode json_schema yang ketat membuat model kecil menjawab array kosong atau mengulang tanpa henti.)
  async function askWorkersAI({ schema, userText, normalize, example }) {
    const system = systemPrompt(await knowledgeFiles())
      .map((b) => b.text)
      .join("\n");
    let out;
    try {
      out = await runText(
        [
          { role: "system", content: `${system}\n\nSelalu tulis dalam bahasa Indonesia casual ala kreator sosmed (ngobrol, pakai "kamu", gaul ringan seperti gak/banget/sih/nih), bukan bahasa iklan kaku. Jawab HANYA dengan JSON sesuai skema.` },
          { role: "user", content: `${userText}\n\nJawab dengan SATU objek JSON persis berformat seperti contoh ini (ganti isinya, jangan ada teks lain):\n${example}` },
        ],
        { json: true, max_tokens: 1800, temperature: 0.6 }, // batasi supaya jawaban yang macet mengulang tidak menghabiskan kuota
      );
    } catch (err) {
      const msg = String(err?.message || err);
      if (isQuota(msg) && !textFallback)
        throw new HttpError(429, "Kuota AI gratis hari ini habis (reset jam 07.00 WIB). Isi GROQ_API_KEY supaya ada penulis cadangan. Sementara memakai template.");
      if (isQuota(msg)) throw new HttpError(429, `Kuota Workers AI habis dan penulis cadangan gagal (${msg.split("| cadangan ").pop().slice(0, 120)}). Sementara memakai template.`);
      if (/JSON Mode couldn't be met/i.test(msg)) throw new HttpError(502, "Jawaban AI tidak sesuai format.");
      throw new HttpError(502, `AI error: ${msg.slice(0, 160)}`);
    }
    let data = out.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data.slice(data.indexOf("{"), data.lastIndexOf("}") + 1));
      } catch {
        throw new HttpError(502, "Jawaban AI bukan JSON yang valid.");
      }
    }
    const parsed = schema.safeParse(normalize ? normalize(data) : data);
    if (!parsed.success) throw new HttpError(502, `Jawaban AI tidak sesuai format (${parsed.error.issues[0].path.join(".")}).`);
    return { data: parsed.data, usage: out.usage, provider: out.provider };
  }

  async function askClaude({ schema, userText, effort = "medium", normalize, example }) {
    if (useWorkersAI) return askWorkersAI({ schema, userText, normalize, example });
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort, format: betaZodOutputFormat(schema) },
      system: systemPrompt(await knowledgeFiles()),
      messages: [{ role: "user", content: userText }],
    });
    if (response.stop_reason === "refusal") {
      throw new HttpError(422, `AI menolak permintaan ini (${response.stop_details?.category ?? "tanpa kategori"}).`);
    }
    if (response.stop_reason === "max_tokens") {
      throw new HttpError(502, "Jawaban AI terpotong (max_tokens). Coba kurangi jumlah konten.");
    }
    if (!response.parsed_output) throw new HttpError(502, "Jawaban AI tidak sesuai format.");
    return { data: response.parsed_output, usage: response.usage };
  }

  // 1) Ide: satu panggilan untuk semua slot, supaya angle & topik bervariasi.
  async function generateIdeas({ brand, notes, slots, angles }) {
    const schema = z.object({
      ideas: z.array(
        z.object({
          slot: z.number().int(),
          angle: z.enum(angles.map((a) => a.id)),
          title: z.string(),
          summary: z.string(),
        }),
      ),
    });
    const userText = `${brandBlock(brand)}

${arahanBlock(notes)}

Buat tepat ${slots.length} ide konten, satu untuk setiap slot berikut. Untuk tiap slot, pilih angle HANYA dari daftar angle yang diizinkan di slot itu.${cleanNotes(notes) ? "\nAngle hanyalah GAYA penyampaian (checklist, relatable, studi kasus, dst.). TOPIK setiap ide WAJIB diambil dari arahan konten tim, bukan topik lain." : ""}
${slots.map((s) => `- slot ${s.slot}: ${s.formatName} (${s.platform}), ${s.slides} slide, angle yang diizinkan: ${s.angles.join(", ")}`).join("\n")}

Aturan:
- Judul maksimal 90 karakter, tajam, spesifik, bahasa casual ala kreator sosmed (bukan bahasa iklan kaku), tidak clickbait murahan.
- summary 1 kalimat (maks 120 karakter).
- ${cleanNotes(notes) ? "SETIAP ide harus menjalankan ARAHAN KONTEN di atas (tema, promo, momen, atau pesan yang diminta). Ide yang tidak nyambung dengan arahan = salah." : "Jangan ada dua ide dengan topik DAN angle yang sama."}
- Variasikan sudut pandang antar-ide (angle berbeda, sisi arahan yang berbeda).
${arahanEnd(notes, "ide")}`;
    const allowed = new Map(slots.map((s) => [s.slot, s.angles]));
    const normalize = (d) => ({
      ideas: (Array.isArray(d?.ideas) ? d.ideas : []).map((x, i) => {
        const ok = allowed.get(x?.slot) || slots[i]?.angles || [];
        return { slot: Number.isInteger(x?.slot) ? x.slot : i, angle: ok.includes(x?.angle) ? x.angle : ok[0], title: String(x?.title || ""), summary: String(x?.summary || "") };
      }),
    });
    const example = JSON.stringify({
      ideas: slots.map((sl) => ({ slot: sl.slot, angle: sl.angles[0], title: "<judul, maks 12 kata>", summary: "<1 kalimat, maks 20 kata>" })),
    });
    let { data, usage, provider } = await askClaude({ schema, userText, normalize, example });
    // Pemeriksaan: mayoritas ide harus memuat kata kunci khas arahan. Kalau tidak, minta ulang sekali.
    const keys = arahanKeywords(notes, brand);
    const offIdeas = (d) => d.ideas.filter((x) => !hitsArahan(`${x.title} ${x.summary}`, keys, 2));
    if (keys.length && offIdeas(data).length) {
      const off = offIdeas(data).map((x) => `"${x.title}"`).join(", ");
      const retry = await askClaude({ schema, normalize, example, userText: `${userText}\n\nTEGURAN: ide ini tidak menjalankan arahan konten: ${off}. Ulangi semua ide; tiap judul/ringkasan harus jelas membahas arahan (mis. menyebut: ${keys.slice(0, 6).join(", ")}).` }).catch(() => null);
      if (retry && offIdeas(retry.data).length < offIdeas(data).length) ({ data, usage } = retry);
    }
    // Satu ide per slot: slot kembar/salah dipindah ke slot yang masih kosong. Slot yang tetap kosong
    // dikembalikan di `missing` supaya halaman mengisinya dari template (jumlah konten tetap sesuai brief).
    const good = data.ideas.filter((x) => x.title.trim());
    const bySlot = new Map();
    const rest = [];
    for (const x of good) (allowed.has(x.slot) && !bySlot.has(x.slot) ? bySlot.set(x.slot, x) : rest.push(x));
    for (const s of slots) if (!bySlot.has(s.slot) && rest.length) bySlot.set(s.slot, rest.shift());
    const ideas = slots
      .filter((s) => bySlot.has(s.slot))
      .map((s) => {
        const x = bySlot.get(s.slot);
        return { ...x, slot: s.slot, angle: s.angles.includes(x.angle) ? x.angle : s.angles[0] };
      });
    if (!ideas.length) throw new HttpError(502, "AI tidak menghasilkan ide.");
    const missing = slots.filter((s) => !bySlot.has(s.slot)).map((s) => s.slot);
    return { ideas, missing, usage, textProvider: provider || null };
  }

  // 2) Script per ide: hook, teks per slide, ekspresi talent, caption.
  async function generateScript({ brand, idea, format, previous, notes, reference }) {
    const ref = typeof reference === "string" ? reference.trim().slice(0, 700) : "";
    const schema = z.object({
      hook: z.string(),
      imagePrompt: z.string(),
      slides: z.array(
        z.object({
          role: z.enum(["cover", "single", "stat", "quote", "point", "list", "cta"]),
          headline: z.string(),
          highlight: z.string(),
          body: z.string(),
          stat: z.string(),
          source: z.string(),
          items: z.array(z.string()),
          motion: z.string(),
          visual: z.enum(["photo", "icon", "illustration", "none"]),
          visualPrompt: z.string(),
          icon: z.string(),
        }),
      ),
      caption: z.string(),
      hashtags: z.array(z.string()),
    });
    const userText = `${brandBlock(brand)}

${arahanBlock(notes)}

Tulis script lengkap untuk konten ini:
- Format: ${format.name} (${format.plat}), TEPAT ${format.slides} slide${format.motion ? ", berupa video motion pendek (loop 4:5)" : ""}
- Angle: ${idea.angle}
- Judul: ${idea.title}
- Ringkasan: ${idea.summary}
${previous ? `\nIni permintaan DESAIN ULANG. Versi sebelumnya memakai hook: "${previous}". Buat versi yang jelas berbeda (hook, sudut, dan struktur).` : ""}

Ketentuan:
- slides harus berisi tepat ${format.slides} item dan mengikuti struktur di aturan copywriting.
- highlight: potongan PERSIS dari headline slide yang sama (2-5 kata) berisi inti pesan slide itu: benefit, kata kunci, angka, atau promo. Wajib diisi (kecuali slide stat), terutama untuk slide tanpa visual karena highlight jadi penarik matanya.
- visual per slide (slide pertama otomatis memakai foto cover, isi "photo"). Nilai TIAP slide berikutnya: visual apa yang paling mewakili isinya?
  - "icon": ikon/objek 3D tunggal yang mewakili poin itu (contoh: syal rajut, kalender, tas belanja, gembok, jam pasir). Cocok untuk poin, tips, list, cta.
  - "illustration": ilustrasi/grafis datar sederhana untuk konsep atau perbandingan.
  - "photo": foto BARU yang berbeda dari cover (adegan/detail khusus slide itu). Maks satu slide.
  - "none": cukup tulisan (kalimat kuat, kutipan, slide angka). Jangan memaksakan visual; minimal satu slide tengah sebaiknya "none" supaya ritmenya enak.
  visualPrompt: deskripsi visual dalam BAHASA INGGRIS (maks 15 kata, objek konkret, tanpa tulisan/angka), kosongkan kalau visual "none".
- icon: untuk SEMUA slide (termasuk slide pertama), 1-2 kata BAHASA INGGRIS untuk ikon garis sederhana yang paling mewakili isi slide itu, gaya nama ikon Lucide (contoh: snowflake, shopping-bag, clock, gift, map-pin, sparkles, heart). Pakai kata benda umum dan konkret (jacket, luggage, coffee), bukan konsep abstrak.
- imagePrompt: deskripsi gambar untuk cover dalam BAHASA INGGRIS (maks 60 kata) yang memvisualkan ${cleanNotes(notes) ? "arahan konten" : "isi konten"} lewat adegan khas untuk ide/judul ini: objek/produk, setting, aksi atau momen, suasana. Jangan tulis gaya foto, lensa, atau sudut kamera (ditambahkan terpisah sesuai gaya pilihan tim). BUKAN kartun. Jangan sebut kata/tulisan/angka/logo yang harus muncul di gambar, dan hindari layar berisi tulisan.${ref ? `\n- Tim melampirkan GAMBAR REFERENSI, terjemahannya: "${ref}". imagePrompt memakai subjek/produk dan suasana yang senada dengan referensi ini, TAPI adegannya khas untuk konten ini (setting, aksi, momen berbeda dari referensi). Jangan menulis gaya foto/kamera di imagePrompt; gaya ditambahkan terpisah.` : ""}
- Gaya bahasa: casual ala kreator sosmed Indonesia yang lagi works sekarang (ngobrol, "kamu", gaul ringan: gak, udah, banget, sih, nih). Hook pakai pola yang bikin berhenti scroll (POV:, Jujur ya, Ternyata, Gak ada yang bilang…). Hindari bahasa iklan kaku (Anda, dapatkan, solusi terbaik).
- motion: ${format.motion ? "arahan animasi singkat per slide (contoh: 'headline masuk dari bawah, gambar membesar pelan')." : 'isi "" (bukan konten motion).'}
- hashtags tanpa tanda #.
${arahanEnd(notes, "script", format)}`;
    const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
    const roles = ["cover", "single", "stat", "quote", "point", "list", "cta"];
    const normalize = (d) => ({
      hook: str(d?.hook),
      imagePrompt: str(d?.imagePrompt),
      slides: (Array.isArray(d?.slides) ? d.slides : []).map((x) => ({
        role: roles.includes(x?.role) ? x.role : "point",
        headline: str(x?.headline),
        highlight: str(x?.highlight),
        body: str(x?.body),
        stat: str(x?.stat),
        source: str(x?.source),
        items: Array.isArray(x?.items) ? x.items.map(str) : [],
        motion: str(x?.motion),
        visual: ["photo", "icon", "illustration", "none"].includes(x?.visual) ? x.visual : "none",
        visualPrompt: str(x?.visualPrompt),
        icon: str(x?.icon),
      })),
      caption: str(d?.caption),
      hashtags: Array.isArray(d?.hashtags) ? d.hashtags.map(str) : [],
    });
    const example = JSON.stringify({
      hook: "<hook, maks 15 kata>",
      imagePrompt: "<English scene description for the cover photo, max 60 words, no text in image>",
      slides: Array.from({ length: format.slides }, (_, i) => ({
        role: format.slides === 1 ? "single" : i === 0 ? "cover" : i === format.slides - 1 ? "cta" : ["stat", "point", "list", "quote"][(i - 1) % 4],
        headline: "<teks utama, maks 12 kata>",
        highlight: "<2-4 kata persis dari headline>",
        body: "<maks 20 kata, atau kosong>",
        stat: "",
        source: "",
        items: [],
        motion: "",
        visual: i === 0 ? "photo" : "<icon | illustration | photo | none>",
        visualPrompt: i === 0 ? "" : "<English: what the visual shows, max 15 words, or empty if none>",
        icon: "<English icon keyword, e.g. snowflake>",
      })),
      caption: "<caption, 3-5 kalimat pendek>",
      hashtags: ["<hashtag tanpa #>"],
    });
    // Jumlah slide harus sesuai format. Kalau kurang, minta sekali lagi dengan penegasan.
    let { data, usage, provider } = await askClaude({ schema, userText, normalize, example });
    if (data.slides.length < format.slides) {
      const retry = await askClaude({
        schema,
        normalize,
        example,
        userText: `${userText}\n\nPENTING: jawaban sebelumnya hanya berisi ${data.slides.length} slide. slides WAJIB berisi tepat ${format.slides} item.`,
      }).catch(() => null);
      if (retry && retry.data.slides.length > data.slides.length) ({ data, usage } = retry);
    }
    if (data.slides.length < format.slides)
      throw new HttpError(502, `AI hanya menulis ${data.slides.length} dari ${format.slides} slide.`);
    // Pemeriksaan arahan: slide & caption harus memuat kata kunci khas arahan. Kalau tidak, tulis ulang sekali.
    const keys = arahanKeywords(notes, brand);
    const scriptText = (d) => [d.hook, ...d.slides.flatMap((x) => [x.headline, x.body, ...x.items]), d.caption].join(" ");
    if (keys.length && !hitsArahan(scriptText(data), keys, 2)) {
      const retry = await askClaude({
        schema,
        normalize,
        example,
        userText: `${userText}\n\nTEGURAN: jawaban sebelumnya tidak menjalankan arahan konten (tidak menyebut: ${keys.slice(0, 5).join(", ")}). Tulis ulang supaya isi slide dan caption jelas mengikuti arahan.`,
      }).catch(() => null);
      if (retry && retry.data.slides.length >= format.slides && countHits(scriptText(retry.data), keys) > countHits(scriptText(data), keys)) ({ data, usage } = retry);
    }
    const script = polishScript(data, brand, format, notes);
    return { script, usage, textProvider: provider || null };
  }

  // 3) Gambar (Workers AI FLUX.2 klein, kuota gratis harian).
  // Setiap panggilan adalah sesi baru: tanpa riwayat (noise acak tiap kali), prompt dibangun ulang dari arahan + referensi + gaya.
  // aspect: rasio konten ("4:5" feed, "9:16" story). refImages: gambar referensi (JPEG ≤512px) yang gayanya ditiru.
  async function generateImage({ prompt, style = "none", reference, variant, aspect = "4:5", refImages, kind = "photo", palette }) {
    if (!imageAI && !imageFallback) throw new HttpError(501, "Pembuat gambar belum tersambung (butuh Workers AI).");
    if (typeof prompt !== "string" || !prompt.trim()) throw new HttpError(400, "Deskripsi gambar kosong.");
    if (style != null && !(style in IMAGE_STYLES)) throw new HttpError(400, "Gaya gambar tidak dikenal.");
    if (!["photo", "icon", "illustration"].includes(kind)) throw new HttpError(400, "Jenis gambar tidak dikenal.");
    let size = IMAGE_SIZES[aspect];
    if (!size) throw new HttpError(400, "Rasio gambar tidak dikenal.");
    const scene = prompt.trim().slice(0, 500);
    let refs = [], shot = "", finalPrompt;
    if (kind === "photo") {
      refs = refInputs(refImages);
      const ref = typeof reference === "string" ? reference.trim().slice(0, 700) : "";
      shot = shotFor(variant);
      finalPrompt = (await composeImagePrompt({ scene, style, reference: ref, shot, refCount: refs.length })) || imagePromptFor(prompt, { style, reference: ref, shot });
      if (refs.length) finalPrompt = `${refStyleLead(refs.length, style)} ${finalPrompt}`;
    } else {
      // Ikon 3D / ilustrasi untuk slide dalam: persegi kecil (±26 neuron), tanpa referensi foto, warna dari desain slide.
      size = [512, 512];
      aspect = "1:1";
      finalPrompt = graphicPrompt(kind, scene, palette);
    }
    const nsfw = (err) => /NSFW|flagged|safety/i.test(String(err?.message || err));
    const blocked = () => new HttpError(422, "Filter keamanan pembuat gambar menolak prompt ini. Ubah arahan atau prompt referensinya, lalu coba lagi.");
    // Tidak ada cadangan FLUX schnell lagi: per gambar lebih boros neuron daripada klein dan menghabiskan kuota.
    // Gagal → foto: job AI Horde (kalau HORDE_API_KEY ada) yang ditunggu halaman; selain itu halaman memakai grafis ikon.
    let out, firstErr = null;
    if (imageAI) {
      try {
        out = await runImage(imageModel, finalPrompt, size, refs);
      } catch (err) {
        if (nsfw(err)) throw blocked();
        firstErr = err;
        console.error("gambar Workers AI gagal:", String(err?.message || err).slice(0, 200));
      }
    }
    if (!out) {
      if (kind === "photo" && imageFallback) {
        try {
          const job = await imageFallback.submit({ prompt: finalPrompt, aspect });
          return { pending: { provider: imageFallback.name, id: job.id }, prompt: finalPrompt, shot, kind, aspect, model: imageFallback.name, refs: 0 };
        } catch (err) {
          console.error("cadangan gambar gagal:", String(err?.message || err).slice(0, 200));
          if (!firstErr) firstErr = err;
        }
      }
      throw quotaOr(firstErr, "Gagal membuat gambar");
    }
    const b64 = out?.image;
    if (typeof b64 !== "string" || b64.length < 100) throw new HttpError(502, "Gambar dari AI kosong.");
    return { image: `data:image/jpeg;base64,${b64}`, prompt: finalPrompt, shot, kind, aspect, model: imageModel.split("/").pop(), refs: refs.length };
  }

  // Status job gambar cadangan (AI Horde). cancel:true membatalkan job yang tidak ditunggu lagi.
  async function imageJob({ id, cancel }) {
    if (!imageFallback) throw new HttpError(501, "Pembuat gambar cadangan belum diatur.");
    if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id)) throw new HttpError(400, "Id job tidak valid.");
    if (cancel) return imageFallback.cancel(id);
    return imageFallback.check(id);
  }

  // Model FLUX.2 menerima multipart/form-data (binding env.AI dan REST sama-sama memakai { multipart }).
  async function runImage(m, prompt, [width, height], refs) {
    if (m !== DEFAULT_IMAGE_MODEL && !/flux-2/.test(m)) return imageAI.run(m, { prompt, steps: 6 });
    const form = new FormData();
    form.append("prompt", prompt.slice(0, 2000));
    form.append("width", String(width));
    form.append("height", String(height));
    refs.forEach((bytes, i) => form.append(`input_image_${i}`, new Blob([bytes], { type: "image/jpeg" }), `ref${i}.jpg`));
    const r = new Response(form);
    return imageAI.run(m, { multipart: { body: r.body, contentType: r.headers.get("content-type") } });
  }

  // System prompt tahap text-generation sebelum API gambar (dari tim): prompt naratif 5 elemen, tanpa buzzword.
  const IMAGE_PROMPT_SYSTEM = `You are an expert prompt engineer specialized in modern text-to-image models (such as FLUX and Leonardo). Your task is to transform the user's brief input into a rich, descriptive, natural-language image prompt in English.

Follow these strict rules:
1. NO BUZZWORDS: Never use outdated tags like "8k", "4k", "masterpiece", "best quality", "ultra-detailed", or "trending on artstation". Instead, describe actual visual details that imply high quality (e.g., skin pores, fabric weave, dust particles in light).
2. USE NATURAL SENTENCES: Write in clear, descriptive English sentences rather than comma-separated keyword lists.
3. STRUCTURE THE SCENE: Always expand the prompt to cover these 5 elements in order:
   - [Subject & Action]: Specific appearance, clothing, pose, and expression.
   - [Environment & Background]: Foreground, midground, and background details.
   - [Composition & Camera]: Shot type (e.g., medium close-up, wide-angle), camera angle, and depth of field.
   - [Lighting & Atmosphere]: Light source, direction, shadows, and color palette.
   - [Artistic Medium/Style]: Specify whether it is a candid photograph, 3D render, oil painting, anime, etc. (Default to realistic photography unless another style is implied).
4. TEXT RENDERING: If the user wants specific text inside the image, enclose that exact text in double quotes (e.g., a neon sign that reads "OPEN 24 HOURS").
5. OUTPUT ONLY THE PROMPT: Do not include introductions, explanations, markdown formatting, or conversational filler. Output ONLY the final expanded prompt.`;
  const BUZZ = /,?\s*\b(8k|4k|masterpiece|best quality|ultra[- ]detailed|trending on artstation)\b/gi;

  // "Art director": AI teks menggabungkan adegan + referensi + gaya + shot jadi satu prompt FLUX.
  // Tanpa gaya pilihan + ada gambar referensi → gaya referensi yang dipakai. Gaya pilihan tim menang atas gaya referensi.
  // Kalau gagal (kuota, format), dipakai imagePromptFor (tanpa AI).
  async function composeImagePrompt({ scene, style, reference, shot, refCount = 0 }) {
    if (!workersAI && !textFallback && !imageAI) return "";
    const look = IMAGE_STYLES[style];
    const ask = `Brief for ONE image (a social media post visual):
Scene for this post: ${scene}
${reference ? `Reference images (translated to text): ${reference}\nFrom the reference, keep: the subject/product look, key objects, color palette, and mood${look ? "" : ", and its photographic style, lighting, and color grading"}. Do NOT copy its exact composition, framing, or camera angle${look ? ", and IGNORE its photographic/lighting style" : ""}.` : ""}
${look ? `REQUIRED visual style (must dominate the whole image): ${look}.` : reference || refCount ? "Visual style: the SAME photographic style, lighting, color grading, and mood as the reference images." : "Visual style: realistic photography, natural light."}
REQUIRED composition: ${shot}.
Leave calm negative space for a headline (sky, wall, table, or soft background). The headline is added later by the designer, so the image itself must contain NO text, letters, numbers, signs with writing, or logos.
Write one paragraph of 90-150 words; do not mention people's ages.`;
    try {
      const messages = [{ role: "system", content: IMAGE_PROMPT_SYSTEM }, { role: "user", content: ask }];
      let raw;
      if (workersAI || textFallback) raw = (await runText(messages, { max_tokens: 420, temperature: 0.9 })).data;
      else {
        const out = await imageAI.run(DEFAULT_WORKERS_AI_MODEL, { messages, max_tokens: 420, temperature: 0.9, chat_template_kwargs: { enable_thinking: false } });
        raw = out?.choices?.[0]?.message?.content ?? out?.response;
      }
      const text = String(raw ?? "")
        .replace(/[*#`]+/g, "")
        .replace(BUZZ, "")
        .replace(/\s*\n+\s*/g, " ")
        .replace(/^["'\s]*(prompt:)?\s*/i, "")
        .replace(/["'\s]+$/, "")
        .trim();
      if (text.length < 40) return "";
      return /no text/i.test(text) ? text.slice(0, 1900) : `${text.slice(0, 1800)} ${NO_TEXT}`;
    } catch {
      return ""; // kuota/format gagal → imagePromptFor (tanpa AI)
    }
  }

  // 4) Gambar referensi (1-5) → prompt gaya + spesifikasi desain slide (model vision gratis, ±4 neuron per gambar).
  async function describeImage({ image, images, notes }) {
    const list = Array.isArray(images) ? images : image != null ? [image] : [];
    if (!list.length) throw new HttpError(400, "Gambar referensi kosong.");
    if (list.length > MAX_REF_IMAGES) throw new HttpError(400, `Maksimal ${MAX_REF_IMAGES} gambar referensi.`);
    let total = 0;
    for (const u of list) {
      const m = typeof u === "string" && u.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!m) throw new HttpError(400, "Gambar referensi harus JPG, PNG, atau WEBP.");
      total += m[2].length;
    }
    if (total > 1_300_000) throw new HttpError(413, "Gambar referensi terlalu besar.");
    const ai = imageAI || workersAI;
    if (!ai) throw new HttpError(501, "Penerjemah gambar belum tersambung (butuh Workers AI).");
    const n = cleanNotes(notes);
    const many = list.length > 1;
    const ask = `You are an art director. Study ${many ? `these ${list.length} reference images as ONE mood board` : "this reference image"} for an Instagram post design.
Return ONLY a JSON object with these keys:
- "imageStyle": English prompt (max 60 words) describing the shared photographic/artistic style: lighting, color grading, palette, texture, mood, camera feel. No specific objects.
- "subject": English (max 30 words): the main subject/product and setting that appear.
- "font": one of ${DESIGN_ENUMS.font.join(" | ")}
- "case": upper | normal
- "weight": light | regular | bold | black
- "textPosition": top | center | bottom
- "align": left | center | right
- "textColor", "accentColor", "bgColor": hex colors (#RRGGBB) taken from the images
- "overlay": gradient | box | band | none
- "layout": full-photo | split | framed | minimal
If the references contain text/typography, copy its font feel, case, weight, placement, and colors. Otherwise choose typography that fits their mood.
Never mention the actual words, logos, or watermarks.${n ? `\nThe design will be used for this content brief (keep it in mind, but describe what you SEE): "${n}"` : ""}`;
    let out;
    try {
      out = await ai.run(DEFAULT_WORKERS_AI_MODEL, {
        messages: [{ role: "user", content: [{ type: "text", text: ask }, ...list.map((url) => ({ type: "image_url", image_url: { url } }))] }],
        max_tokens: 500,
        temperature: 0.3,
        chat_template_kwargs: { enable_thinking: false },
      });
    } catch (err) {
      throw quotaOr(err, "Gagal membaca gambar referensi");
    }
    const raw = String(out?.choices?.[0]?.message?.content ?? out?.response ?? "");
    let d = null;
    try {
      d = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    } catch {}
    const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    const imageStyle = str(d?.imageStyle, 450).replace(/[.\s]+$/, "");
    const subject = str(d?.subject, 250);
    let prompt = [imageStyle, subject && `Subject: ${subject}`].filter(Boolean).join(". ");
    // Kalau AI tidak membalas JSON, teks balasannya dipakai sebagai prompt (spec desain memakai bawaan).
    if (!d) prompt = raw.replace(/^["'\s]*(prompt:)?\s*/i, "").replace(/["'\s]+$/, "").trim().slice(0, 700);
    if (prompt.length < 20) throw new HttpError(502, "AI tidak bisa menerjemahkan gambar ini.");
    return { prompt: prompt.slice(0, 700), design: cleanDesign(d), count: list.length };
  }

  function quotaOr(err, label) {
    const msg = String(err?.message || err);
    if (isQuota(msg)) return new HttpError(429, "Kuota AI gratis hari ini habis (reset jam 07.00 WIB).");
    return new HttpError(502, `${label}: ${msg.slice(0, 120)}`);
  }

  // Cek kredensial & akses model lewat Models API (tidak memakan token). Hasil disimpan 60 detik.
  let accessCache = null;
  async function checkAccess() {
    if (useWorkersAI)
      return {
        ai: true,
        images: !!(imageAI || imageFallback),
        model: workersAI ? `Workers AI (${model.split("/").pop()}, gratis)` : `${textFallback.name} (${textFallback.model})`,
        provider: workersAI ? "workers-ai" : textFallback.name,
        backup: { text: textFallback ? `${textFallback.name} (${textFallback.model})` : null, image: imageFallback?.name || null },
      };
    if (accessCache && Date.now() - accessCache.at < 60_000) return accessCache.result;
    let result;
    try {
      await client.models.retrieve(model);
      result = { ai: true, images: !!imageAI, model };
    } catch (err) {
      result = { ai: false, model, reason: describeError(err).message };
    }
    accessCache = { at: Date.now(), result };
    return result;
  }

  function describeError(err) {
    if (err instanceof HttpError) return { status: err.status, message: err.message };
    if (err instanceof Anthropic.AuthenticationError) return { status: 401, message: `Kredensial Claude tidak valid. ${keyHint}` };
    if (err instanceof Anthropic.PermissionDeniedError) return { status: 403, message: "Akun Claude ini tidak punya akses ke model yang dipakai." };
    if (err instanceof Anthropic.RateLimitError) return { status: 429, message: "Batas pemakaian Claude tercapai. Coba lagi sebentar lagi." };
    if (err instanceof Anthropic.BadRequestError) return { status: 400, message: `Permintaan ke Claude ditolak: ${err.message}` };
    if (err instanceof Anthropic.APIConnectionError) return { status: 502, message: "Tidak bisa terhubung ke Claude." };
    if (err instanceof Anthropic.APIError) return { status: 502, message: `Error dari Claude (${err.status}).` };
    if (err?.message?.includes("Could not resolve authentication")) return { status: 401, message: `Belum ada kredensial Claude. ${keyHint}` };
    return { status: 500, message: "Terjadi kesalahan di server." };
  }

  function requireFields(body, fields) {
    for (const f of fields) if (body?.[f] == null) throw new HttpError(400, `Field "${f}" wajib diisi.`);
  }

  /** Menangani /api/*. Mengembalikan { status, json } atau null kalau rute tidak dikenal. */
  async function handleApi(method, pathname, readBody) {
    try {
      if (method === "GET" && pathname === "/api/health") return { status: 200, json: await checkAccess() };
      if (method === "GET" && pathname === "/api/brands") return { status: 200, json: await loadBrands() };
      if (method === "POST" && pathname === "/api/ideas") {
        const body = await readBody();
        requireFields(body, ["slots", "angles"]);
        if (!Array.isArray(body.slots) || body.slots.length < 1 || body.slots.length > 20)
          throw new HttpError(400, "Jumlah konten harus 1-20.");
        if (!Array.isArray(body.angles) || !body.angles.length || !body.angles.every((a) => typeof a?.id === "string" && a.id))
          throw new HttpError(400, "Daftar angle tidak valid.");
        if (!body.slots.every((s) => Number.isInteger(s?.slot) && Array.isArray(s.angles) && s.angles.length))
          throw new HttpError(400, "Data slot tidak valid.");
        const brand = body.brandId ? await getBrand(body.brandId) : NEUTRAL_BRAND;
        return { status: 200, json: await generateIdeas({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/script") {
        const body = await readBody();
        requireFields(body, ["idea", "format"]);
        const n = body.format?.slides;
        if (!Number.isInteger(n) || n < 1 || n > 10) throw new HttpError(400, "Jumlah slide harus 1-10.");
        const brand = body.brandId ? await getBrand(body.brandId) : NEUTRAL_BRAND;
        return { status: 200, json: await generateScript({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/image") {
        const body = await readBody();
        requireFields(body, ["prompt"]);
        return { status: 200, json: await generateImage(body) };
      }
      if (method === "POST" && pathname === "/api/image/job") {
        const body = await readBody();
        return { status: 200, json: await imageJob(body || {}) };
      }
      if (method === "POST" && pathname === "/api/describe") {
        const body = await readBody();
        if (body?.image == null && body?.images == null) throw new HttpError(400, 'Field "images" wajib diisi.');
        return { status: 200, json: await describeImage(body) };
      }
      return null;
    } catch (err) {
      const { status, message } = describeError(err);
      if (status >= 500) console.error(err);
      return { status, json: { error: message } };
    }
  }

  return { handleApi };
}
