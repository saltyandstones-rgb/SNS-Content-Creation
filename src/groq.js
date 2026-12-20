// Groq: penulis teks utama (API kompatibel OpenAI, free tier tanpa kartu kredit). Kunci: GROQ_API_KEY.
// Bentuknya meniru binding Workers AI — `run(model, { messages, response_format, max_tokens, temperature })`
// mengembalikan `{ choices: [{ message: { content } }], usage }` — supaya bisa dibungkus withRetry (src/retry.js)
// dan dipakai bergantian dengan Workers AI di src/core.js.
// Error membawa `status` dan `retryAfterMs`; batas harian Groq ("tokens per day"/"requests per day") dikenali
// src/retry.js sebagai kuota (tidak diulang), batas per menit diulang dengan backoff.
import { parseRetryAfter } from "./retry.js";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export function groqText(apiKey, defaultModel = DEFAULT_GROQ_MODEL, { fetchImpl = (...a) => fetch(...a), timeoutMs = 60_000 } = {}) {
  if (!apiKey) return null;
  async function call(model, { messages, response_format, max_tokens = 1800, temperature = 0.6, effort = "low" }) {
    const reasoning = /gpt-oss|qwen3|deepseek-r1/i.test(model);
    const body = {
      model,
      messages,
      temperature,
      // Model reasoning menghitung token "berpikir" di max_tokens: beri ruang lebih dan pakai effort rendah.
      // effort "medium" (dipakai tahap script) butuh ruang berpikir lebih besar.
      max_tokens: reasoning ? max_tokens + (effort === "medium" ? 3500 : 1500) : max_tokens,
      ...(/gpt-oss/i.test(model) ? { reasoning_effort: effort === "medium" ? "medium" : "low" } : {}),
      ...(response_format ? { response_format } : {}),
    };
    let r;
    try {
      r = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const e = new Error(`Groq network: ${err?.name === "TimeoutError" ? `timeout ${timeoutMs} ms` : err?.cause?.code || err?.message || err}`);
      e.transient = true;
      throw e;
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(`Groq ${r.status}: ${String(j?.error?.message || "").slice(0, 200)}`);
      e.status = r.status;
      e.code = j?.error?.code;
      e.retryAfterMs = parseRetryAfter(r.headers.get("retry-after"));
      throw e;
    }
    return { choices: [{ message: { content: String(j?.choices?.[0]?.message?.content ?? "") } }], usage: j?.usage };
  }
  return {
    name: "groq",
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
