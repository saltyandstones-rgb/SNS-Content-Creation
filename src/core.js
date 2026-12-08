// Logika inti, dipakai bersama oleh server lokal (server.js) dan Cloudflare Worker (worker.js).
// Tidak memakai API khusus Node atau Workers: sumber knowledge & brand disuntikkan dari luar.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const DEFAULT_MODEL = "claude-opus-5-5";
// Model gratis (kuota harian) di Cloudflare Workers AI, dipakai kalau tidak ada kredensial Claude.
export const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
// Model gambar gratis di Workers AI (±60 neuron per gambar 1024×1024).
export const DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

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
  topics: z.array(TopicSchema).min(1),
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
- stat: angka besar. stat = angkanya, headline = keterangan angka, source = sumber. Hanya jika angkanya ada di knowledge brand.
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
Topik & bahan di knowledge brand (satu-satunya sumber fakta, angka, dan studi kasus yang boleh dipakai; tema, momen, dan promo boleh juga dari arahan konten tim):
${JSON.stringify(brand.topics, null, 2)}
</brand>`;
}

const cleanNotes = (n) => (typeof n === "string" ? n.trim().slice(0, 500) : "");
const arahanBlock = (notes) =>
  cleanNotes(notes)
    ? `<arahan_konten>\n${cleanNotes(notes)}\n</arahan_konten>\nARAHAN KONTEN dari tim adalah KUNCI UTAMA: tema, pesan, promo, dan suasana konten mengikuti arahan ini. Knowledge brand dipakai sebagai bahan fakta pendukung (angka tetap hanya boleh dari knowledge brand).`
    : "Arahan konten: (tidak ada, bebas sesuai knowledge brand)";

// Arahan diulang di AKHIR prompt (model kecil paling patuh pada instruksi terakhir).
function arahanEnd(notes, kind, format) {
  const n = cleanNotes(notes);
  if (!n) return "";
  if (kind === "ide")
    return `\nWAJIB, ARAHAN KONTEN DARI TIM (kunci utama, lebih penting dari angle & momen di knowledge brand):\n"${n}"\nSetiap ide harus jelas menjalankan arahan ini (tema, sasaran, pesan, promo/ajakan). Ide yang tidak nyambung dengan arahan = salah.`;
  const where = format?.slides === 1 ? "headline atau body slide itu" : "slide terakhir (cta)";
  return `\nWAJIB, ARAHAN KONTEN DARI TIM (kunci utama):\n"${n}"\n- Hook dan isi slide membahas arahan ini.\n- Promo/penawaran/ajakan yang disebut di arahan WAJIB tertulis jelas di ${where} dan di caption.\n- Nada & suasana mengikuti arahan.\n- imagePrompt memvisualkan arahan ini.`;
}

const STOP = new Set("yang untuk dengan dalam pada dari akan juga atau agar supaya tapi tetapi karena kalau jika sudah belum masih lagi bisa mau ingin harus sangat lebih paling buat bikin kasih tolong konten tema nada suasana tekankan fokus ajak arahan tentang seperti para semua setiap kami kamu mereka saya kita ini itu sini sana jadi biar banget aja saja lewat via oleh secara".split(" "));
/** Kata khas dari arahan (bukan kata umum dan bukan kata yang sudah ada di knowledge brand). */
export function arahanKeywords(notes, brand) {
  const known = JSON.stringify(brand?.topics || []).toLowerCase() + " " + String(brand?.desc || "").toLowerCase();
  const words = cleanNotes(notes).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter((w) => (w.length >= 4 || /\d/.test(w)) && !STOP.has(w) && !known.includes(w)))];
}
const countHits = (text, keys) => {
  const t = String(text).toLowerCase();
  // cocok juga untuk bentuk berimbuhan sederhana (konsultasi ↔ berkonsultasi)
  return keys.filter((k) => t.includes(k) || (k.length > 6 && t.includes(k.slice(0, -2)))).length;
};
export const hitsArahan = (text, keys, min = 1) => countHits(text, keys) >= Math.min(min, keys.length);

/** Prompt gambar akhir: deskripsi dari AI + gaya agency yang konsisten. */
export function imagePromptFor(desc, brand) {
  const dark = brand.design?.theme === "nocturne";
  const tone = dark ? "moody low-key lighting, deep purple and violet color palette" : "bright soft natural light, clean background";
  return `${String(desc).trim().slice(0, 400)}. Professional editorial photography for an Instagram post, ${tone}, clean minimal composition, high detail. No text, no letters, no words, no numbers, no logos, no watermark, no cartoon.`;
}

// ---------------------------------------------------------------------------
// Rapikan script dari AI (berlaku untuk Claude maupun Workers AI)
// ---------------------------------------------------------------------------
const numbersIn = (s) => (String(s).match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/[.,]/g, ""));

/** Aturan agency yang dijaga di kode, bukan hanya di prompt. */
export function polishScript(sc, brand, format) {
  // Angka di slide stat harus ada di knowledge brand; kalau tidak, slide diubah jadi poin biasa.
  const known = new Set(numbersIn(JSON.stringify(brand.topics)));
  const sources = brand.topics.map((t) => t.stat.src.trim()).filter(Boolean);
  const slides = sc.slides.slice(0, format.slides).map((s) => {
    const out = { ...s, headline: s.headline.trim(), body: s.body.trim(), items: s.items.map((x) => x.trim()).filter(Boolean) };
    if (out.role === "stat") {
      const nums = numbersIn(out.stat);
      if (!nums.length || !nums.every((n) => known.has(n))) Object.assign(out, { role: "point", stat: "", source: "" });
    }
    // Sumber hanya boleh yang tertulis di knowledge brand (halaman menampilkan pengingat kalau kosong).
    if (out.source && !sources.some((src) => src.toLowerCase() === out.source.trim().toLowerCase())) out.source = "";
    // Highlight harus potongan persis dari headline.
    if (out.highlight && !out.headline.toLowerCase().includes(out.highlight.trim().toLowerCase())) out.highlight = "";
    return out;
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
export function createApp({ client, model = DEFAULT_MODEL, knowledgeFiles, brandFiles, missingKeyHint, workersAI, imageAI, imageModel = DEFAULT_IMAGE_MODEL }) {
  const keyHint = missingKeyHint || "Kredensial Claude belum diatur.";
  const useWorkersAI = !client && !!workersAI;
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
  async function askWorkersAI({ schema, userText, normalize, example }) {
    const system = systemPrompt(await knowledgeFiles())
      .map((b) => b.text)
      .join("\n");
    let out;
    try {
      out = await workersAI.run(model, {
        messages: [
          { role: "system", content: `${system}\n\nSelalu tulis dalam bahasa Indonesia yang natural. Jawab HANYA dengan JSON sesuai skema.` },
          { role: "user", content: `${userText}\n\nJawab dengan SATU objek JSON persis berformat seperti contoh ini (ganti isinya, jangan ada teks lain):\n${example}` },
        ],
        response_format: { type: "json_object" },
        max_tokens: 1800, // batasi supaya jawaban yang macet mengulang tidak menghabiskan kuota
        temperature: 0.6,
        // Gemma/Qwen: matikan mode "berpikir" supaya cepat & hemat kuota.
        ...(/gemma|qwen/i.test(model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      });
    } catch (err) {
      const msg = String(err?.message || err);
      if (/3036|daily|allocation|neuron/i.test(msg))
        throw new HttpError(429, "Kuota AI gratis hari ini habis (reset jam 07.00 WIB). Sementara memakai template.");
      if (/JSON Mode couldn't be met/i.test(msg)) throw new HttpError(502, "Jawaban AI tidak sesuai format.");
      throw new HttpError(502, `Workers AI error: ${msg.slice(0, 160)}`);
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
    return { data: parsed.data, usage: out?.usage };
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
  async function generateIdeas({ brand, pillars = [], notes, slots, angles }) {
    const brandPillars = [...new Set(brand.topics.map((t) => t.pillar))];
    pillars = (Array.isArray(pillars) ? pillars : []).filter((p) => brandPillars.includes(p));
    const schema = z.object({
      ideas: z.array(
        z.object({
          slot: z.number().int(),
          pillar: z.string(),
          angle: z.enum(angles.map((a) => a.id)),
          title: z.string(),
          summary: z.string(),
        }),
      ),
    });
    const userText = `${brandBlock(brand)}

Bahan pendukung (pilar knowledge brand): ${pillars.length ? pillars.join(", ") : "bebas, pilih yang paling cocok dengan arahan"}

Buat tepat ${slots.length} ide konten, satu untuk setiap slot berikut. Untuk tiap slot, pilih angle HANYA dari daftar angle yang diizinkan di slot itu.${cleanNotes(notes) ? "\nAngle hanyalah GAYA penyampaian (checklist, relatable, studi kasus, dst.). TOPIK setiap ide WAJIB diambil dari arahan konten tim, bukan dari topik lain di knowledge brand." : ""}
${slots.map((s) => `- slot ${s.slot}: ${s.formatName} (${s.platform}), ${s.slides} slide, angle yang diizinkan: ${s.angles.join(", ")}`).join("\n")}

Aturan:
- Judul maksimal 90 karakter, tajam, spesifik, tidak clickbait murahan.
- summary 1 kalimat (maks 120 karakter).
- ${cleanNotes(notes) ? "SETIAP ide harus menjalankan ARAHAN KONTEN di atas (tema, promo, momen, atau pesan yang diminta). Ide yang tidak nyambung dengan arahan = salah." : "Jangan ada dua ide dengan topik DAN angle yang sama."}
- Variasikan sudut pandang antar-ide (angle berbeda, sisi arahan yang berbeda).
- pillar harus ${pillars.length ? `salah satu dari: ${pillars.join(", ")}` : "salah satu pilar dari knowledge brand"}.
${arahanEnd(notes, "ide")}`;
    const allowed = new Map(slots.map((s) => [s.slot, s.angles]));
    const normalize = (d) => ({
      ideas: (Array.isArray(d?.ideas) ? d.ideas : []).map((x, i) => {
        const ok = allowed.get(x?.slot) || slots[i]?.angles || [];
        return { ...x, slot: Number.isInteger(x?.slot) ? x.slot : i, pillar: String(x?.pillar || ""), angle: ok.includes(x?.angle) ? x.angle : ok[0], title: String(x?.title || ""), summary: String(x?.summary || "") };
      }),
    });
    // Pilar harus salah satu pilar yang dipilih tim (atau pilar brand kalau tim tidak memilih).
    const pool = pillars.length ? pillars : brandPillars;
    const fixPillar = (p, i) => pool.find((b) => b.toLowerCase() === String(p).trim().toLowerCase()) || pool[i % pool.length];
    const example = JSON.stringify({
      ideas: slots.map((sl) => ({ slot: sl.slot, pillar: "<pilar dari knowledge brand>", angle: sl.angles[0], title: "<judul, maks 12 kata>", summary: "<1 kalimat, maks 20 kata>" })),
    });
    let { data, usage } = await askClaude({ schema, userText, normalize, example });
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
      .map((s, i) => {
        const x = bySlot.get(s.slot);
        return { ...x, slot: s.slot, angle: s.angles.includes(x.angle) ? x.angle : s.angles[0], pillar: fixPillar(x.pillar, i) };
      });
    if (!ideas.length) throw new HttpError(502, "AI tidak menghasilkan ide.");
    const missing = slots.filter((s) => !bySlot.has(s.slot)).map((s) => s.slot);
    return { ideas, missing, usage };
  }

  // 2) Script per ide: hook, teks per slide, ekspresi talent, caption.
  async function generateScript({ brand, idea, format, previous, notes }) {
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
        }),
      ),
      caption: z.string(),
      hashtags: z.array(z.string()),
    });
    const userText = `${brandBlock(brand)}

Tulis script lengkap untuk konten ini:
- Format: ${format.name} (${format.plat}), TEPAT ${format.slides} slide${format.motion ? ", berupa video motion pendek (loop 4:5)" : ""}
- Angle: ${idea.angle}
- Pilar: ${idea.pillar} (ambil fakta, angka, dan contoh dari topik dengan pilar ini)
- Judul: ${idea.title}
- Ringkasan: ${idea.summary}
${previous ? `\nIni permintaan DESAIN ULANG. Versi sebelumnya memakai hook: "${previous}". Buat versi yang jelas berbeda (hook, sudut, dan struktur).` : ""}

Ketentuan:
- slides harus berisi tepat ${format.slides} item dan mengikuti struktur di aturan copywriting.
- highlight harus potongan persis dari headline slide yang sama (kosongkan untuk slide stat).
- imagePrompt: deskripsi gambar untuk cover dalam BAHASA INGGRIS (maks 60 kata) yang memvisualkan ${cleanNotes(notes) ? "arahan konten" : "isi konten"}: objek, suasana, setting, cahaya, gaya foto. Gambar adalah foto/ilustrasi realistis yang rapi, BUKAN kartun. Jangan sebut kata/tulisan/angka/logo yang harus muncul di gambar, dan hindari layar berisi tulisan.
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
      })),
      caption: "<caption, 3-5 kalimat pendek>",
      hashtags: ["<hashtag tanpa #>"],
    });
    // Jumlah slide harus sesuai format. Kalau kurang, minta sekali lagi dengan penegasan.
    let { data, usage } = await askClaude({ schema, userText, normalize, example });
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
    const script = polishScript(data, brand, format);
    return { script, usage };
  }

  // 3) Gambar cover dari deskripsi AI (Workers AI FLUX, gratis dengan kuota harian).
  async function generateImage({ brand, prompt }) {
    if (!imageAI) throw new HttpError(501, "Pembuat gambar belum tersambung (butuh Workers AI).");
    if (typeof prompt !== "string" || !prompt.trim()) throw new HttpError(400, "Deskripsi gambar kosong.");
    let out;
    try {
      out = await imageAI.run(imageModel, { prompt: imagePromptFor(prompt, brand), steps: 6 });
    } catch (err) {
      const msg = String(err?.message || err);
      if (/3036|daily|allocation|neuron/i.test(msg)) throw new HttpError(429, "Kuota AI gratis hari ini habis (reset jam 07.00 WIB).");
      throw new HttpError(502, `Gagal membuat gambar: ${msg.slice(0, 120)}`);
    }
    const b64 = out?.image;
    if (typeof b64 !== "string" || b64.length < 100) throw new HttpError(502, "Gambar dari AI kosong.");
    return { image: `data:image/jpeg;base64,${b64}` };
  }

  // Cek kredensial & akses model lewat Models API (tidak memakan token). Hasil disimpan 60 detik.
  let accessCache = null;
  async function checkAccess() {
    if (useWorkersAI) return { ai: true, images: !!imageAI, model: `Workers AI (${model.split("/").pop()}, gratis)`, provider: "workers-ai" };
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
        requireFields(body, ["brandId", "slots", "angles"]);
        if (!Array.isArray(body.slots) || body.slots.length < 1 || body.slots.length > 20)
          throw new HttpError(400, "Jumlah konten harus 1-20.");
        if (!Array.isArray(body.angles) || !body.angles.length || !body.angles.every((a) => typeof a?.id === "string" && a.id))
          throw new HttpError(400, "Daftar angle tidak valid.");
        if (!body.slots.every((s) => Number.isInteger(s?.slot) && Array.isArray(s.angles) && s.angles.length))
          throw new HttpError(400, "Data slot tidak valid.");
        const brand = await getBrand(body.brandId);
        return { status: 200, json: await generateIdeas({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/script") {
        const body = await readBody();
        requireFields(body, ["brandId", "idea", "format"]);
        const n = body.format?.slides;
        if (!Number.isInteger(n) || n < 1 || n > 10) throw new HttpError(400, "Jumlah slide harus 1-10.");
        const brand = await getBrand(body.brandId);
        return { status: 200, json: await generateScript({ ...body, brand }) };
      }
      if (method === "POST" && pathname === "/api/image") {
        const body = await readBody();
        requireFields(body, ["brandId", "prompt"]);
        const brand = await getBrand(body.brandId);
        return { status: 200, json: await generateImage({ brand, prompt: body.prompt }) };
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
