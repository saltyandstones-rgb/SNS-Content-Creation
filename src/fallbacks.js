// Provider cadangan gratis untuk saat kuota Workers AI habis.
// - groqText: penulis teks (Groq, API kompatibel OpenAI; free tier tanpa kartu kredit). Kunci: GROQ_API_KEY.
// - aiHorde: pembuat gambar komunitas (AI Horde). Hanya dipakai kalau HORDE_API_KEY diisi: tanpa akun,
//   antrean anonim bisa puluhan menit, jadi tidak cocok sebagai cadangan otomatis.
// Keduanya memakai fetch biasa sehingga jalan di Node (server.js, Vercel) maupun Cloudflare Worker.

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

/** Penulis teks Groq. `chat(messages, opts)` mengembalikan teks jawaban (string). */
export function groqText(apiKey, model = DEFAULT_GROQ_MODEL, fetchImpl = fetch) {
  if (!apiKey) return null;
  const call = async (messages, { json, max_tokens, temperature }) => {
    const reasoning = /gpt-oss/i.test(model);
    const body = {
      model,
      messages,
      temperature,
      // Model reasoning menghitung token "berpikir" di max_tokens: beri ruang lebih dan pakai effort rendah.
      max_tokens: reasoning ? max_tokens + 2000 : max_tokens,
      ...(reasoning ? { reasoning_effort: "low" } : {}),
      ...(json ? { response_format: { type: "json_object" } } : {}),
    };
    const r = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(`Groq ${r.status}: ${String(j?.error?.message || "").slice(0, 160)}`);
      err.status = r.status;
      err.code = j?.error?.code;
      throw err;
    }
    return String(j?.choices?.[0]?.message?.content ?? "");
  };
  return {
    name: "groq",
    model,
    async chat(messages, { json = false, max_tokens = 1800, temperature = 0.6 } = {}) {
      try {
        return await call(messages, { json, max_tokens, temperature });
      } catch (err) {
        // Mode JSON Groq menolak jawaban yang tidak lolos validasinya; coba sekali tanpa mode JSON
        // (jawaban tetap dibersihkan & divalidasi di core.js).
        if (json && err.status === 400 && /json/i.test(`${err.code} ${err.message}`)) return call(messages, { json: false, max_tokens, temperature });
        throw err;
      }
    },
  };
}

// Ukuran kelipatan 64 untuk model SDXL di AI Horde (rasio mendekati 4:5, 9:16, 1:1).
const HORDE_SIZES = { "4:5": [832, 1024], "9:16": [576, 1024], "1:1": [1024, 1024] };
const HORDE_MODELS = ["Juggernaut XL", "AlbedoBase XL (SDXL)", "AlbedoBase XL 3.1", "ICBINP XL", "Dreamshaper"];
const HORDE_NEGATIVE = "text, letters, words, watermark, logo, signature, cartoon, deformed hands, extra fingers, blurry, lowres";

/** AI Horde: kirim job (async), lalu halaman menanyakan statusnya berkala lewat /api/image/horde. */
export function aiHorde(apiKey, fetchImpl = fetch, base = "https://aihorde.net/api/v2") {
  if (!apiKey) return null;
  const headers = { apikey: apiKey, "Client-Agent": "SNS-Content-Studio:1.0:none", "content-type": "application/json" };
  const req = async (path, init = {}) => {
    const r = await fetchImpl(`${base}${path}`, { ...init, headers });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`AI Horde ${r.status}: ${String(j?.message || "").slice(0, 160)}`);
    return j;
  };
  return {
    name: "ai-horde",
    async submit({ prompt, aspect = "4:5" }) {
      const [width, height] = HORDE_SIZES[aspect] || HORDE_SIZES["4:5"];
      // Kalimat "No text, ..." dipindah ke prompt negatif (model SDXL salah paham dengan kata "no").
      const positive = String(prompt).replace(/No text[^.]*\.?/gi, "").trim().slice(0, 1500);
      const j = await req("/generate/async", {
        method: "POST",
        body: JSON.stringify({
          prompt: `${positive} ### ${HORDE_NEGATIVE}`,
          params: { width, height, steps: 24, cfg_scale: 5, sampler_name: "k_euler_a", karras: true, n: 1 },
          nsfw: false,
          censor_nsfw: true,
          r2: false, // gambar dikirim sebagai base64 (tanpa unduhan dari bucket lain)
          models: HORDE_MODELS,
        }),
      });
      if (!j.id) throw new Error("AI Horde tidak memberi id job.");
      return { id: j.id, aspect };
    },
    async check(id) {
      const c = await req(`/generate/check/${encodeURIComponent(id)}`);
      if (c.faulted || c.is_possible === false) return { done: true, failed: true };
      if (!c.done) return { done: false, wait: c.wait_time ?? null, queue: c.queue_position ?? null };
      const st = await req(`/generate/status/${encodeURIComponent(id)}`);
      const g = st?.generations?.[0];
      if (!g?.img || g.censored) return { done: true, failed: true };
      const img = g.img.startsWith("http") ? null : `data:image/webp;base64,${g.img}`;
      return img ? { done: true, image: img, model: g.model } : { done: true, failed: true };
    },
    async cancel(id) {
      await req(`/generate/status/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
      return { cancelled: true };
    },
  };
}
