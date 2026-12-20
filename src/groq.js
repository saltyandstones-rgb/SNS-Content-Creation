// Groq: penulis teks utama (API kompatibel OpenAI, free tier tanpa kartu kredit). Kunci: GROQ_API_KEY.
// Bentuknya meniru binding Workers AI — `run(model, { messages, response_format, max_tokens, temperature })`
// mengembalikan `{ choices: [{ message: { content } }], usage }` — supaya bisa dibungkus withRetry (src/retry.js)
// dan dipakai bergantian dengan Workers AI di src/core.js.
// Error membawa `status` dan `retryAfterMs`; batas harian Groq ("tokens per day"/"requests per day") dikenali
// src/retry.js sebagai kuota (tidak diulang), batas per menit diulang dengan backoff.
import { parseRetryAfter } from "./retry.js";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export function groqText(apiKey, defaultModel = DEFAULT_GROQ_MODEL, opts = {}) {
  return chatText({ name: "groq", label: "Groq", url: "https://api.groq.com/openai/v1/chat/completions", apiKey, defaultModel, ...opts });
}

// Gemini (Google AI Studio) lewat endpoint kompatibel OpenAI. Kunci: GEMINI_API_KEY.
// Alias "gemini-flash-latest" selalu menunjuk ke Flash terbaru, jadi tidak perlu ganti nama model tiap rilis.
export const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
export function geminiText(apiKey, defaultModel = DEFAULT_GEMINI_MODEL, opts = {}) {
  return chatText({ name: "gemini", label: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", apiKey, defaultModel, ...opts });
}

// Klien chat kompatibel OpenAI (dipakai Groq & Gemini).
export function chatText({ name, label, url, apiKey, defaultModel, fetchImpl = (...a) => fetch(...a), timeoutMs = 60_000 }) {
  if (!apiKey) return null;
  async function call(model, { messages, response_format, max_tokens = 1800, temperature = 0.6, effort = "low" }) {
    const gemini = name === "gemini";
    const reasoning = gemini || /gpt-oss|qwen3|deepseek-r1/i.test(model);
    const body = {
      model,
      messages,
      temperature,
      // Model reasoning menghitung token "berpikir" di max_tokens: beri ruang lebih dan pakai effort rendah.
      // effort "medium" (dipakai tahap script) butuh ruang berpikir lebih besar.
      // Gemini: tingkat berpikir dibiarkan otomatis (nama tingkatnya beda antar generasi model).
      max_tokens: reasoning ? max_tokens + (effort === "medium" ? 3500 : 1500) : max_tokens,
      ...(/gpt-oss/i.test(model) ? { reasoning_effort: effort === "medium" ? "medium" : "low" } : {}),
      ...(response_format ? { response_format } : {}),
    };
    let r;
    try {
      r = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const e = new Error(`${label} network: ${err?.name === "TimeoutError" ? `timeout ${timeoutMs} ms` : err?.cause?.code || err?.message || err}`);
      e.transient = true;
      throw e;
    }
    const j0 = await r.json().catch(() => ({}));
    const j = Array.isArray(j0) ? j0[0] || {} : j0; // Gemini kadang membungkus error dalam array
    if (!r.ok) {
      const e = new Error(`${label} ${r.status}: ${String(j?.error?.message || "").slice(0, 200)}`);
      e.status = r.status;
      e.code = j?.error?.code;
      e.retryAfterMs = parseRetryAfter(r.headers.get("retry-after"));
      // Kuota gratis Gemini kecil (beberapa permintaan/menit & per hari): jangan menunggu, langsung serahkan ke cadangan (Groq).
      if (name === "gemini" && r.status === 429) e.kind = "quota";
      throw e;
    }
    return { choices: [{ message: { content: String(j?.choices?.[0]?.message?.content ?? "") } }], usage: j?.usage };
  }
  return {
    name,
    model: defaultModel,
    async run(model, input) {
      const m = model && !String(model).startsWith("@") ? model : defaultModel;
      try {
        return await call(m, input);
      } catch (err) {
        // Mode JSON Groq menolak jawaban yang gagal validasinya (json_validate_failed): coba sekali tanpa mode JSON
        // (jawaban tetap dibersihkan & divalidasi di core.js).
        if (input?.response_format && err.status === 400 && /json/i.test(`${err.code} ${err.message}`)) return call(m, { ...input, response_format: undefined });
        throw err;
      }
    },
  };
}
