// Logika inti, dipakai bersama oleh server lokal (server.js) dan Cloudflare Worker (worker.js).
// Tidak memakai API khusus Node atau Workers: sumber knowledge & brand disuntikkan dari luar.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { withRetry, isQuotaError, isNsfwError } from "./retry.js";

export const DEFAULT_MODEL = "claude-opus-5-5";
// Model gratis (kuota harian) di Cloudflare Workers AI, dipakai kalau tidak ada kredensial Claude.
export const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
// Model gambar di Workers AI (kuota gratis harian). FLUX.2 klein: ukuran bebas (4:5, 9:16) dan
// bisa menerima sampai 4 gambar referensi gaya. ±75-95 neuron per gambar.
export const DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
// Cadangan kalau klein gagal (bukan karena kuota/filter): selalu 1024×1024, tanpa referensi gambar.
export const FALLBACK_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
// Ukuran gambar per rasio konten (kelipatan 16, sisi terpanjang ±1280 supaya hemat kuota).
export const IMAGE_SIZES = { "4:5": [768, 960], "9:16": [720, 1280], "1:1": [896, 896] };
export const MAX_REF_IMAGES = 3; // diunggah tim (dibaca AI vision)
export const MAX_REF_INPUTS = 3; // dikirim ke FLUX.2 klein (batas model)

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

// Ringkas tata letak markdown panjang (SOP) tanpa membuang kata: baris yang terpotong disambung, daftar "- a / - b"
// jadi satu baris "a; b", baris kosong dibuang. Menghemat ±20% token input di setiap panggilan (kuota Groq per menit).
export function compactMd(md) {
  const out = [];
  for (const raw of String(md).split("\n")) {
    const line = raw.trim();
    if (!line) { out.push(""); continue; }
    const prev = out.length - 1;
    if (line.startsWith("- ")) {
      if (out[prev]?.startsWith("• ")) out[prev] += (/[.?!]$/.test(out[prev]) ? " " : "; ") + line.slice(2);
      else out.push("• " + line.slice(2));
    } else if (prev >= 0 && out[prev] && !out[prev].startsWith("#") && !line.startsWith("#") && !/[.:?!]$/.test(out[prev])) out[prev] += " " + line;
    else out.push(line);
  }
  return out.filter(Boolean).join("\n");
}

/** files: [{ file: "copywriting.md", text: "..." }] */
function systemPrompt(knowledgeFiles) {
  // SOP copywriting paling depan (standar utama), lalu aturan teknis & katalog angle.
  const rank = (f) => (f.file.startsWith("sop") ? 0 : 1);
  // angles.md tidak ikut: tahap ide memakai prompt ringkas sendiri, tahap script cukup satu baris angle (hemat token).
  const kb = [...knowledgeFiles]
    .filter((f) => f.file !== "angles.md")
    .sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file))
    .map((f) => `<file name="${f.file}">\n${f.file.startsWith("sop") ? compactMd(f.text) : f.text}\n</file>`)
    .join("\n\n");
  return [
    {
      type: "text",
      text: `Peran dan standar kerjamu ditetapkan oleh SOP copywriting di knowledge base (sop-copywriting.md): ikuti SOP itu untuk setiap ide, hook, teks slide, dan caption.
Tugas teknismu di aplikasi ini: menulis isi konten media sosial yang otomatis dimasukkan ke template desain, dalam format JSON yang diminta. Patuhi batas panjang dan aturan data di copywriting.md.

<knowledge_base>
${kb}
</knowledge_base>

${ROLE_GUIDE}`,
      cache_control: { type: "ephemeral" },
    },
  ];
}

// Versi ringkas untuk tahap ide: cukup katalog angle + gaya bahasa (aturan slide/caption baru dipakai saat script).
// Hemat ±60% token input per panggilan ide.
function systemPromptLite(knowledgeFiles) {
  const angles = knowledgeFiles.find((f) => f.file === "angles.md")?.text || "";
  return `Kamu senior creative copywriter, brand strategist, dan creative director. Ikuti SOP agency berikut untuk ide konten:
- Jelajahi beberapa wilayah kreatif yang benar-benar berbeda (insight manusia, observasi sehari-hari, humor situasional, analogi, mitos, cerita orang pertama, demonstrasi, sudut pandang tak terduga, dll.) lalu pilih yang paling orisinal, relevan dengan brand, dan bermakna buat audiens.
- Tiap ide dalam satu racikan wajib beda konsep, sudut, emosi, dan cara membuka; bukan satu ide yang ditulis ulang.
- Berangkat dari insight manusia yang spesifik dan bisa dipercaya, bukan klaim pemasaran umum. Jangan memancing rasa tidak aman.
- Hindari klise ("Tahukah kamu", "Pernah nggak sih", "Ini dia rahasianya", "Bukan sekadar..., tapi...", "Ternyata selama ini", dsb.) dan jangan ganti klise dengan klise lain.
- Nada mengikuti brand & arahan; tanpa info nada: bahasa Indonesia natural, sapa "kamu", tidak kaku dan tidak alay.
- Jangan mengarang angka, klien, testimoni, klaim, promo, atau berita.

${angles}`;
}

// Dipakai halaman (tanpa pilihan brand): konten tanpa nama/handle brand, semua dari arahan.
export const NEUTRAL_BRAND = { id: "umum", name: "", handle: "", color: "#ff5a36", desc: "", cta: "", audience: "", tone: [], avoid: [], hashtags: [], topics: [] };

/** Profil brand dari Brand Kit di halaman (disimpan di browser tim, dikirim per permintaan). Dirapikan & dibatasi
 *  panjangnya karena datang dari klien; tanpa nama brand → profil netral. */
export function inlineBrand(b) {
  if (!b || typeof b !== "object") return NEUTRAL_BRAND;
  const t = (v, n = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const list = (v, n = 12, m = 40) => (Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/)).map((x) => t(x, m)).filter(Boolean).slice(0, n);
  const name = t(b.name, 60);
  if (!name) return NEUTRAL_BRAND;
  return {
    ...NEUTRAL_BRAND,
    id: "kit",
    name,
    handle: t(b.handle, 40),
    color: /^#[0-9a-f]{6}$/i.test(String(b.color || "")) ? b.color : NEUTRAL_BRAND.color,
    desc: t(b.desc, 300),
    cta: t(b.cta, 80),
    audience: t(b.audience, 200),
    tone: list(b.tone),
    avoid: list(b.avoid),
    hashtags: list(b.hashtags, 8, 40).map((h) => h.replace(/^#+/, "").replace(/\s+/g, "")).filter(Boolean),
  };
}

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
  return `\nWAJIB, ARAHAN KONTEN DARI TIM (kunci utama):\n"${n}"\n- Slide pertama langsung menyentuh inti arahan (sebut subjek, produk, atau masalahnya secara konkret), bukan kalimat umum yang bisa dipakai topik apa saja.
- Hook dan isi slide membahas arahan ini.\n- Promo/penawaran/ajakan yang disebut di arahan WAJIB tertulis jelas di ${where} dan di caption.\n- Nada & suasana mengikuti arahan.\n- imagePrompt memvisualkan arahan ini.`;
}


// Gaya tulis per format: tiap format punya cara baca yang berbeda (bukan sekadar jumlah slide).
export function formatVoice(format) {
  const n = String(format?.name || "").toLowerCase();
  if (n.includes("static")) return "Motion Static: SATU kalimat pendek dan kuat (maks 9 kata) yang terasa hidup saat dianimasikan. body opsional, maks 1 kalimat sangat singkat. Tanpa daftar.";
  if (n.includes("motion")) return "Motion: tiap slide satu ketukan seperti teks di video pendek: kalimat sangat pendek (maks 7 kata per headline), dibaca berurutan setup → belokan → penutup. body sebaiknya kosong.";
  if (n.includes("story")) return "Story: bahasa ngobrol seperti bicara ke satu teman, kalimat pendek, boleh orang pertama. headline maks 8 kata. body = pancingan interaksi yang nyambung dengan topik (pertanyaan untuk polling/kuis/balas DM), bukan ringkasan.";
  if (n.includes("single")) return "Single image: SATU pernyataan tajam yang selesai di satu gambar (tanpa 'geser'). headline membawa seluruh pesan; body 1 kalimat yang memberi alasan, bukti, atau konteks konkret.";
  return "Carousel: alur yang membangun, bukan kumpulan poin terpisah. Slide pertama menimbulkan pertanyaan yang dijawab bertahap; tiap slide maju satu langkah dan memberi alasan untuk geser; slide terakhir memberi penutup yang memuaskan (kesimpulan, takeaway yang bisa dipakai, atau ajakan bila memang perlu).";
}
// Pola alur cerita. Dua usulan dipilih dari judul supaya konten dalam satu racikan tidak memakai pola yang sama.
export const NARRATIVES = [
  "mitos lalu fakta (luruskan anggapan yang umum dipercaya)",
  "masalah kecil sehari-hari → penyebab yang jarang disadari → cara mengatasinya",
  "sebelum vs sesudah (perubahan konkret yang bisa dibayangkan)",
  "urutan langkah yang benar-benar dilakukan, masing-masing dengan alasannya",
  "satu cerita/situasi spesifik → pelajaran yang bisa dipakai",
  "pernyataan tegas → bukti/alasan → apa artinya buat audiens",
  "pertanyaan yang sering muncul → jawaban jujur → saran praktis",
  "perbandingan dua pilihan → kapan pilih yang mana",
];
export function narrativeHint(seed) {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const a = h % NARRATIVES.length, b = (a + 3 + (h >> 5) % 4) % NARRATIVES.length;
  return [NARRATIVES[a], NARRATIVES[b]];
}
// Frasa klise/template di isi konten (hook, slide, caption). Dipakai untuk meminta tulis ulang sekali.
const CLICHE = /\b(tahukah kamu|pernah (nggak|gak|ga) sih|ini dia|yuk,? simak|simak (yuk|baik-baik)|jangan lewatkan|wajib tahu|rahasia(nya)? (sukses|cantik)|kunci sukses|bukan sekadar|ternyata selama ini|di era (digital|modern)|solusi (terbaik|tepat)|game ?changer|level up|cek sekarang juga|tunggu apa lagi|siapa di sini yang|sobat \w+)\b/gi;
export function clicheHits(sc) {
  const text = [sc.hook, ...(sc.slides || []).flatMap((x) => [x.headline, x.body, ...(x.items || [])]), sc.caption].join(" \n ");
  return [...new Set((text.match(CLICHE) || []).map((x) => x.toLowerCase()))];
}

// Tanggal hari ini (WIB) untuk prompt: momen/hari peringatan harus relevan dengan waktu sekarang.
export function todayID(now = new Date()) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
}
// Judul yang memakai pola template (dilarang di aturan ide). Dipakai untuk meminta ulang sekali kalau banyak yang melanggar.
export function templatedTitles(titles) {
  const bad = /^(\d+|lima|tiga|empat|tujuh|sepuluh)\s+(langkah|cara|hal|tips?|trik|kesalahan|alasan)\b|\bitu\s+(kayak|seperti|ibarat)\b|^di balik layar\b|(udah|sudah)\s+(coba|tahu|cek)\s*\?$|\b(simpel|ampuh|rahasia)\b|^(tahukah|pernah nggak|pernah gak|siapa di sini|yuk|ini dia|saatnya)\b|^[^:]{3,40}:\s/i;
  const flagged = titles.filter((t) => bad.test(String(t).trim()));
  const numbered = titles.filter((t) => /^\d/.test(String(t).trim()));
  if (numbered.length > 1) for (const t of numbered.slice(1)) if (!flagged.includes(t)) flagged.push(t);
  return flagged;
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
    ? `One single abstract 3D object representing ${desc}, centered, premium glossy or frosted-glass material, smooth rounded form, soft studio lighting with a bright rim highlight, subtle soft contact shadow, ${plain}, nothing else in the frame, minimal, lots of empty space around it. ${tones} ${clean}`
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
    // Kata kunci ikon (Phosphor) untuk visual tanpa API gambar; dicocokkan ke koleksi ikon di halaman.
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
 * @param {object} [opts.textAI]  penulis teks utama gratis (Groq, src/groq.js); Workers AI jadi cadangannya
 * @param {object|false} [opts.retry]  opsi withRetry (src/retry.js) untuk panggilan Workers AI; false = tanpa retry
 */
export function createApp({ client, model = DEFAULT_MODEL, knowledgeFiles, brandFiles, missingKeyHint, workersAI, imageAI, imageModel = DEFAULT_IMAGE_MODEL, textAI = null, retry = {} }) {
  // textAI boleh satu penulis atau daftar berurutan (mis. Gemini → Groq); Workers AI selalu cadangan terakhir.
  let textAIs = (Array.isArray(textAI) ? textAI : [textAI]).filter(Boolean);
  // Gangguan sementara (rate limit per menit, 5xx, timeout) diulang dengan exponential backoff;
  // kuota harian habis langsung gagal (dan panggilan berikutnya ditolak cepat selama 60 detik).
  if (retry !== false) {
    const same = workersAI && workersAI === imageAI;
    workersAI = withRetry(workersAI, retry);
    imageAI = same ? workersAI : withRetry(imageAI, retry);
    // Groq: batas per menit (TPM) bisa meminta tunggu belasan detik → jeda & budget lebih longgar.
    textAIs = textAIs.map((t) => ({ ...withRetry(t, { maxDelayMs: 20_000, budgetMs: 45_000, ...retry }), name: t.name, model: t.model }));
  }
  const keyHint = missingKeyHint || "Kredensial Claude belum diatur.";
  const useWorkersAI = !client && !!(workersAI || textAIs.length);
  if (useWorkersAI && !model.startsWith("@")) model = DEFAULT_WORKERS_AI_MODEL;

  async function loadBrands() {
    return parseBrandFiles(await brandFiles());
  }

  async function getBrand(id) {
    const brand = (await loadBrands()).brands.find((b) => b.id === id);
    if (!brand) throw new HttpError(404, `Brand "${id}" tidak ditemukan di knowledge/brands/.`);
    return brand;
  }

  // Rantai penulis teks gratis: Groq (kalau GROQ_API_KEY ada) → Workers AI. Hasil: { out, provider }.
  const textChain = [...textAIs.map((t) => ({ ai: t, model: t.model, name: t.name })), workersAI && { ai: workersAI, model, name: "workers-ai" }].filter(Boolean);
  async function runText(messages, { json = false, max_tokens = 1800, temperature = 0.6, effort = "low" } = {}) {
    const errors = [];
    for (const p of textChain) {
      try {
        const out = await p.ai.run(p.model, {
          messages,
          ...(json ? { response_format: { type: "json_object" } } : {}),
          max_tokens,
          temperature,
          ...(p.name === "groq" || p.name === "gemini" ? { effort } : {}),
          // Gemma/Qwen di Workers AI: matikan mode "berpikir" supaya cepat & hemat kuota.
          ...(/^@cf\/.*(gemma|qwen)/i.test(p.model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        });
        return { out, provider: p.name };
      } catch (err) {
        errors.push({ name: p.name, err });
        if (p !== textChain.at(-1)) console.warn(`[teks] ${p.name} gagal (${String(err?.message || err).slice(0, 120)}), pindah ke cadangan`);
      }
    }
    const e = new Error(errors.map((x) => `${x.name}: ${String(x.err?.message || x.err).slice(0, 140)}`).join(" | ") || "Belum ada penulis teks.");
    e.allQuota = errors.length > 0 && errors.every((x) => isQuotaError(x.err));
    e.anyQuota = errors.some((x) => isQuotaError(x.err));
    throw e;
  }

  // Workers AI: mode JSON bebas + contoh format di prompt, lalu dirapikan (`normalize`) dan divalidasi zod.
  // (Mode json_schema yang ketat membuat model kecil menjawab array kosong atau mengulang tanpa henti.)
  async function askWorkersAI({ schema, userText, normalize, example, lite = false, maxTokens = 1800, effort = "low", temperature = 0.6 }) {
    const kb = await knowledgeFiles();
    const system = lite ? systemPromptLite(kb) : systemPrompt(kb).map((b) => b.text).join("\n");
    let out, provider;
    try {
      ({ out, provider } = await runText(
        [
          { role: "system", content: `${system}\n\nJawab HANYA dengan JSON sesuai skema.` },
          { role: "user", content: `${userText}\n\nJawab dengan SATU objek JSON persis berformat seperti contoh ini (ganti isinya, jangan ada teks lain):\n${example}` },
        ],
        { json: true, max_tokens: maxTokens, temperature, effort }, // batasi supaya jawaban yang macet mengulang tidak menghabiskan kuota
      ));
    } catch (err) {
      const msg = String(err?.message || err);
      if (err.allQuota)
        throw new HttpError(429, `Kuota AI gratis hari ini habis (${textChain.map((p) => (p.name === "groq" ? "Groq" : p.name === "gemini" ? "Gemini" : "Workers AI")).join(" & ")}). Sementara memakai template.`);
      if (/JSON Mode couldn't be met/i.test(msg)) throw new HttpError(502, "Jawaban AI tidak sesuai format.");
      throw new HttpError(502, `AI error: ${msg.slice(0, 200)}`);
    }
    // Llama mengembalikan `response`; model lain memakai format OpenAI (`choices[0].message.content`).
    let data = out?.response ?? out?.choices?.[0]?.message?.content;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data.slice(data.indexOf("{"), data.lastIndexOf("}") + 1));
      } catch {
        throw new HttpError(502, "Jawaban AI bukan JSON yang valid.");
      }
    }
    const parsed = schema.safeParse(normalize ? normalize(data) : data);
    if (!parsed.success) throw new HttpError(502, `Jawaban AI tidak sesuai format (${parsed.error.issues[0].path.join(".")}).`);
    return { data: parsed.data, usage: out?.usage, provider };
  }

  async function askClaude({ schema, userText, effort = "medium", normalize, example, lite, maxTokens, temperature, textEffort }) {
    if (useWorkersAI) return askWorkersAI({ schema, userText, normalize, example, lite, maxTokens, effort: textEffort, temperature });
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

Tanggal hari ini: ${todayID()} (dipakai untuk angle momentum; jangan menyebut hari peringatan yang tanggalnya jauh dari ini).

Aturan judul (paling penting):
- Judul = kalimat yang bikin orang berhenti scroll, maks 90 karakter. Spesifik, punya gambaran konkret (benda, momen, kebiasaan, angka dari arahan), dan berangkat dari insight audiens, bukan dari nama angle.
- Tiap judul memakai MEKANISME pembuka yang berbeda: misalnya observasi kecil yang tajam, pengakuan, situasi konkret, konsekuensi tak terduga, pernyataan berani yang bisa dipertanggungjawabkan, kontradiksi, kalimat dialog, pertanyaan yang tidak retoris. Jangan ada dua judul dengan struktur sama.
- DILARANG pola template ini: "N langkah/cara/hal/tips…" (paling banyak satu judul boleh berangka, dan angkanya harus bermakna), "X itu kayak Y", "<Nama momen>: …", "Di balik layar …", judul yang diakhiri "kamu udah coba?/kamu sudah …?", kata "simpel/mudah/ampuh/rahasia", dan semua klise di SOP.
- Contoh arah (topik lain, jangan ditiru): buruk "5 tips hemat listrik di rumah"; lebih baik "Charger yang nggak pernah dicabut itu ikut bayar tagihan bulanan".
- Jangan mengarang fakta: kegiatan tim/brand, klien, berita, tren, atau hari peringatan yang tidak ada di arahan.
- summary 1 kalimat (maks 120 karakter): insight atau sudut yang membuat ide ini berbeda.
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
    const ideaOpts = { lite: true, maxTokens: Math.min(1800, 150 + 80 * slots.length) }; // ±60 token per ide
    let { data, usage } = await askClaude({ schema, userText, normalize, example, ...ideaOpts });
    // Pemeriksaan: mayoritas ide harus memuat kata kunci khas arahan. Kalau lebih dari separuh melenceng, minta ulang sekali
    // (ulang = token input penuh lagi, jadi tidak dipakai untuk 1 ide yang sedikit melenceng).
    const keys = arahanKeywords(notes, brand);
    const offIdeas = (d) => d.ideas.filter((x) => !hitsArahan(`${x.title} ${x.summary}`, keys, 2));
    if (keys.length && offIdeas(data).length * 2 > data.ideas.length) {
      const off = offIdeas(data).map((x) => `"${x.title}"`).join(", ");
      const retry = await askClaude({ schema, normalize, example, ...ideaOpts, userText: `${userText}\n\nTEGURAN: ide ini tidak menjalankan arahan konten: ${off}. Ulangi semua ide; tiap judul/ringkasan harus jelas membahas arahan (mis. menyebut: ${keys.slice(0, 6).join(", ")}).` }).catch(() => null);
      if (retry && offIdeas(retry.data).length < offIdeas(data).length) ({ data, usage } = retry);
    }
    // Judul berpola template (N langkah…, X itu kayak Y, Momen: …): minta ulang sekali kalau lebih dari satu.
    const tmpl = templatedTitles(data.ideas.map((x) => x.title));
    if (tmpl.length > 1) {
      const retry = await askClaude({ schema, normalize, example, ...ideaOpts, userText: `${userText}\n\nTEGURAN: judul ini masih memakai pola template yang dilarang: ${tmpl.map((t) => `"${t}"`).join(", ")}. Tulis ulang SEMUA ide dengan mekanisme pembuka yang berbeda-beda, spesifik, dan tanpa pola tersebut.` }).catch(() => null);
      if (retry && templatedTitles(retry.data.ideas.map((x) => x.title)).length < tmpl.length) ({ data, usage } = retry);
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
    return { ideas, missing, usage };
  }

  // 2) Script per ide: hook, teks per slide, ekspresi talent, caption.
  async function generateScript({ brand, idea, format, previous, notes, reference, recent, engine }) {
    // Mode Simple: tidak ada foto AI, jadi AI tidak diminta menulis imagePrompt/visualPrompt/referensi (hemat token input & output).
    const lean = engine === "simple";
    const angleRow = ((await knowledgeFiles()).find((f) => f.file === "angles.md")?.text || "")
      .split("\n").find((l) => l.startsWith(`| ${idea.angle} |`))?.split("|").slice(2, -1).map((c) => c.trim()).filter(Boolean).join("; ") || "";
    const ref = !lean && typeof reference === "string" ? reference.trim().slice(0, 700) : "";
    // Hook konten lain di racikan yang sama: supaya pembuka, struktur, dan CTA tidak seragam (SOP bagian 12).
    const recentHooks = (Array.isArray(recent) ? recent : []).map((h) => String(h ?? "").replace(/\s+/g, " ").trim().slice(0, 120)).filter(Boolean).slice(-6);
    const recentBlock = recentHooks.length ? `\n- Konten lain di racikan ini sudah memakai hook berikut; buat pembuka, struktur, dan penutup yang jelas berbeda: ${recentHooks.map((h) => `"${h}"`).join("; ")}` : "";
    const schema = z.object({
      pattern: z.string(),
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
- Angle: ${idea.angle}${angleRow ? ` (${angleRow})` : ""}
- Judul: ${idea.title}
- Ringkasan: ${idea.summary}
${previous ? `\nIni permintaan DESAIN ULANG. Versi sebelumnya memakai hook: "${previous}". Buat versi yang jelas berbeda (hook, sudut, dan struktur).` : ""}

Gaya format: ${formatVoice(format)}
${format.slides > 1 ? `Pola alur: pilih SATU pola yang paling cocok dengan isi & arahan (usulan: ${narrativeHint(`${idea.title}|${format.name}`).join(" ATAU ")}; boleh pola lain kalau jelas lebih kuat). Tulis nama polanya di field "pattern". Peran (role) tiap slide mengikuti pola itu, BUKAN urutan tetap; slide terakhir tidak wajib "cta".` : `Isi field "pattern" dengan sudut penyampaian yang kamu pilih (1 frasa).`}

Ketentuan:
- slides harus berisi tepat ${format.slides} item dan mengikuti struktur di aturan copywriting.
- Tulis seperti manusia yang paham topiknya: kalimat konkret (benda, momen, kebiasaan, akibat), bukan kalimat iklan umum. Setiap headline harus masuk akal dibaca tanpa slide lain.
- highlight: potongan PERSIS dari headline slide yang sama (2-5 kata) berisi inti pesan slide itu: benefit, kata kunci, angka, atau promo. Wajib diisi (kecuali slide stat), terutama untuk slide tanpa visual karena highlight jadi penarik matanya.
${lean ? `- visual slide 2 dst.: "icon" (ikon tunggal yang mewakili poinnya) atau "none" (cukup tulisan; minimal satu slide tengah sebaiknya "none"). Slide pertama "photo". Kosongkan imagePrompt & visualPrompt.
` : `- visual per slide (slide pertama otomatis memakai foto cover, isi "photo"). Nilai TIAP slide berikutnya: visual apa yang paling mewakili isinya?
  - "icon": satu objek 3D tunggal (mengkilap/kaca, latar polos) yang mewakili poin itu (contoh: syal rajut, kalender, tas belanja, gembok, jam pasir). Cocok untuk poin, tips, list, cta.
  - "illustration": ilustrasi/grafis datar sederhana untuk konsep atau perbandingan.
  - "photo": foto BARU yang berbeda dari cover (adegan/detail khusus slide itu). Maks satu slide.
  - "none": cukup tulisan (kalimat kuat, kutipan, slide angka). Jangan memaksakan visual; minimal satu slide tengah sebaiknya "none" supaya ritmenya enak.
  visualPrompt: deskripsi visual dalam BAHASA INGGRIS (maks 15 kata, objek konkret, tanpa tulisan/angka), kosongkan kalau visual "none".
`}- icon: untuk SEMUA slide (termasuk slide pertama), 1-2 kata BAHASA INGGRIS untuk ikon yang paling mewakili isi slide itu, gaya nama ikon Phosphor (contoh: snowflake, shopping-bag, clock, gift, map-pin, sparkle, heart). Pakai kata benda umum dan konkret (jacket, luggage, coffee), bukan konsep abstrak.
${lean ? "" : `- imagePrompt: deskripsi gambar untuk cover dalam BAHASA INGGRIS (maks 60 kata) yang memvisualkan ${cleanNotes(notes) ? "arahan konten" : "isi konten"} lewat adegan khas untuk ide/judul ini: objek/produk, setting, aksi atau momen, suasana. Jangan tulis gaya foto, lensa, atau sudut kamera (ditambahkan terpisah sesuai gaya pilihan tim). BUKAN kartun. Jangan sebut kata/tulisan/angka/logo yang harus muncul di gambar, dan hindari layar berisi tulisan.${ref ? `\n- Tim melampirkan GAMBAR REFERENSI, terjemahannya: "${ref}". imagePrompt memakai subjek/produk dan suasana yang senada dengan referensi ini, TAPI adegannya khas untuk konten ini (setting, aksi, momen berbeda dari referensi). Jangan menulis gaya foto/kamera di imagePrompt; gaya ditambahkan terpisah.` : ""}
`}- Tanggal hari ini: ${todayID()}. Jangan menyebut momen/hari peringatan yang jauh dari tanggal ini kecuali ada di arahan, dan jangan mengarang kegiatan tim/brand, klien, berita, atau tren.
- Hook slide pertama tidak wajib sama dengan judul ide; tulis yang paling kuat, tanpa pola template ("N langkah…", "X itu kayak Y", "Momen: …", "Di balik layar…").
- Gaya bahasa, hook, struktur, dan caption: ikuti SOP copywriting (insight spesifik, tanpa klise, CTA hanya kalau berguna), dengan batas panjang di copywriting.md.${recentBlock}
- motion: ${format.motion ? "arahan animasi singkat per slide (contoh: 'headline masuk dari bawah, gambar membesar pelan')." : 'isi "" (bukan konten motion).'}
- hashtags tanpa tanda #.
${arahanEnd(notes, "script", format).replace(lean ? "\n- imagePrompt memvisualkan arahan ini." : "\u0000", "")}`;
    const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
    const roles = ["cover", "single", "stat", "quote", "point", "list", "cta"];
    const normalize = (d) => ({
      pattern: str(d?.pattern),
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
      pattern: "<pola alur yang dipilih>",
      hook: "<hook, maks 15 kata>",
      ...(lean ? {} : { imagePrompt: "<English scene description for the cover photo, max 60 words, no text in image>" }),
      slides: Array.from({ length: format.slides }, (_, i) => ({
        role: format.slides === 1 ? "single" : i === 0 ? "cover" : i === format.slides - 1 ? "<point | quote | cta, sesuai pola>" : "<point | list | quote | stat, sesuai pola>",
        headline: "<teks utama, maks 12 kata>",
        highlight: "<2-4 kata persis dari headline>",
        body: "<maks 20 kata, atau kosong>",
        stat: "",
        source: "",
        items: [],
        motion: "",
        visual: i === 0 ? "photo" : lean ? "<icon | none>" : "<icon | illustration | photo | none>",
        ...(lean ? {} : { visualPrompt: i === 0 ? "" : "<English: what the visual shows, max 15 words, or empty if none>" }),
        icon: "<English icon keyword, e.g. snowflake>",
      })),
      caption: "<caption, 3-5 kalimat pendek>",
      hashtags: ["<hashtag tanpa #>"],
    });
    // Jumlah slide harus sesuai format. Kalau kurang, minta sekali lagi dengan penegasan.
    const sOpts = { textEffort: "medium", temperature: 0.75 }; // tahap script: berpikir lebih matang, bahasa lebih hidup
    let { data, usage } = await askClaude({ schema, userText, normalize, example, ...sOpts });
    if (data.slides.length < format.slides) {
      const retry = await askClaude({
        schema,
        normalize,
        example,
        ...sOpts,
        userText: `${userText}\n\nPENTING: jawaban sebelumnya hanya berisi ${data.slides.length} slide. slides WAJIB berisi tepat ${format.slides} item.`,
      }).catch(() => null);
      if (retry && retry.data.slides.length > data.slides.length) ({ data, usage } = retry);
    }
    if (data.slides.length < format.slides)
      throw new HttpError(502, `AI hanya menulis ${data.slides.length} dari ${format.slides} slide.`);
    // Pemeriksaan arahan: slide & caption harus memuat kata kunci khas arahan. Kalau tidak, tulis ulang sekali.
    const keys = arahanKeywords(notes, brand);
    const scriptText = (d) => [d.hook, ...d.slides.flatMap((x) => [x.headline, x.body, ...x.items]), d.caption].join(" ");
    // Hanya kalau sama sekali tidak menyebut arahan (tulis ulang = ±3.000 token input lagi).
    if (keys.length && countHits(scriptText(data), keys) === 0) {
      const retry = await askClaude({
        schema,
        normalize,
        example,
        ...sOpts,
        userText: `${userText}\n\nTEGURAN: jawaban sebelumnya tidak menjalankan arahan konten (tidak menyebut: ${keys.slice(0, 5).join(", ")}). Tulis ulang supaya isi slide dan caption jelas mengikuti arahan.`,
      }).catch(() => null);
      if (retry && retry.data.slides.length >= format.slides && countHits(scriptText(retry.data), keys) > countHits(scriptText(data), keys)) ({ data, usage } = retry);
    }
    // Isi masih memakai frasa klise/template: tulis ulang sekali dengan teguran yang menyebut frasanya.
    const cl = clicheHits(data);
    if (cl.length) {
      const retry = await askClaude({
        schema,
        normalize,
        example,
        ...sOpts,
        userText: `${userText}\n\nTEGURAN: jawaban sebelumnya memakai frasa klise/template: ${cl.map((x) => `"${x}"`).join(", ")}. Tulis ulang semua teks dengan kalimat yang spesifik untuk topik ini, tanpa frasa tersebut dan tanpa menggantinya dengan klise lain.`,
      }).catch(() => null);
      if (retry && retry.data.slides.length >= format.slides && clicheHits(retry.data).length < cl.length) ({ data, usage } = retry);
    }
    // Mode Simple tidak menulis visualPrompt: kata kunci ikon dipakai sebagai gantinya (supaya slide ikon tetap dipertahankan).
    if (lean) for (const x of data.slides) if (x.visual === "icon" && !x.visualPrompt) x.visualPrompt = x.icon || "icon";
    const script = polishScript(data, brand, format, notes);
    return { script, usage };
  }

  // 3) Gambar (Workers AI FLUX.2 klein, kuota gratis harian).
  // Setiap panggilan adalah sesi baru: tanpa riwayat (noise acak tiap kali), prompt dibangun ulang dari arahan + referensi + gaya.
  // aspect: rasio konten ("4:5" feed, "9:16" story). refImages: gambar referensi (JPEG ≤512px) yang gayanya ditiru.
  async function generateImage({ prompt, style = "none", reference, variant, aspect = "4:5", refImages, kind = "photo", palette }) {
    if (!imageAI) throw new HttpError(501, "Pembuat gambar belum tersambung (butuh Workers AI).");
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
    const nsfw = isNsfwError;
    const quota = isQuotaError;
    let out, model = imageModel;
    try {
      out = await runImage(imageModel, finalPrompt, size, refs);
    } catch (err) {
      if (nsfw(err)) throw new HttpError(422, "Filter keamanan pembuat gambar menolak prompt ini. Ubah arahan atau prompt referensinya, lalu coba lagi.");
      if (quota(err) || imageModel === FALLBACK_IMAGE_MODEL) throw quotaOr(err, "Gagal membuat gambar");
      console.error("klein gagal, pakai cadangan:", String(err?.message || err).slice(0, 200));
      try {
        model = FALLBACK_IMAGE_MODEL;
        out = await imageAI.run(FALLBACK_IMAGE_MODEL, { prompt: finalPrompt.slice(0, 2000), steps: 4 }); // 9,6 neuron per step
      } catch (err2) {
        if (nsfw(err2)) throw new HttpError(422, "Filter keamanan pembuat gambar menolak prompt ini. Ubah arahan atau prompt referensinya, lalu coba lagi.");
        throw quotaOr(err2, "Gagal membuat gambar");
      }
    }
    const b64 = out?.image;
    if (typeof b64 !== "string" || b64.length < 100) throw new HttpError(502, "Gambar dari AI kosong.");
    const fallback = model !== imageModel;
    return { image: `data:image/jpeg;base64,${b64}`, prompt: finalPrompt, shot, kind, aspect: fallback ? "1:1" : aspect, model: model.split("/").pop(), refs: fallback ? 0 : refs.length };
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
    if (!textChain.length && !imageAI) return "";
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
      const out = textChain.length
        ? (await runText(messages, { max_tokens: 420, temperature: 0.9 })).out
        : await imageAI.run(DEFAULT_WORKERS_AI_MODEL, { messages, max_tokens: 420, temperature: 0.9, chat_template_kwargs: { enable_thinking: false } });
      const text = String(out?.choices?.[0]?.message?.content ?? out?.response ?? "")
        .replace(/[*#`]+/g, "")
        .replace(BUZZ, "")
        .replace(/\s*\n+\s*/g, " ")
        .replace(/^["'\s]*(prompt:)?\s*/i, "")
        .replace(/["'\s]+$/, "")
        .trim();
      if (text.length < 40) return "";
      return /no text/i.test(text) ? text.slice(0, 1900) : `${text.slice(0, 1800)} ${NO_TEXT}`;
    } catch (err) {
      if (err.allQuota || (!textChain.length && isQuotaError(err))) throw quotaOr(err, "Kuota");
      return "";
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
    if (isQuotaError(err)) return new HttpError(429, "Kuota AI gratis hari ini habis (reset jam 07.00 WIB).");
    return new HttpError(502, `${label}: ${msg.slice(0, 120)}`);
  }

  // Cek kredensial & akses model lewat Models API (tidak memakan token). Hasil disimpan 60 detik.
  let accessCache = null;
  async function checkAccess() {
    if (useWorkersAI) {
      const names = textChain.map((p) => (p.name === "groq" ? `Groq (${p.model.split("/").pop()})` : p.name === "gemini" ? `Gemini (${p.model})` : `Workers AI (${model.split("/").pop()})`));
      return { ai: true, images: !!imageAI, model: `${names.join(" → ")}, gratis`, provider: textChain[0]?.name || "workers-ai" };
    }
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
        const brand = body.brand ? inlineBrand(body.brand) : body.brandId ? await getBrand(body.brandId) : NEUTRAL_BRAND;
        return { status: 200, json: await generateIdeas({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/script") {
        const body = await readBody();
        requireFields(body, ["idea", "format"]);
        const n = body.format?.slides;
        if (!Number.isInteger(n) || n < 1 || n > 10) throw new HttpError(400, "Jumlah slide harus 1-10.");
        const brand = body.brand ? inlineBrand(body.brand) : body.brandId ? await getBrand(body.brandId) : NEUTRAL_BRAND;
        return { status: 200, json: await generateScript({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/image") {
        const body = await readBody();
        requireFields(body, ["prompt"]);
        return { status: 200, json: await generateImage(body) };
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
