// Retry + exponential backoff untuk panggilan Workers AI (binding env.AI maupun REST).
//
// Prinsip:
// - Hanya gangguan sementara yang diulang: rate limit per menit / kapasitas penuh (429 bukan kuota harian),
//   5xx, timeout, koneksi putus. Jeda = backoff eksponensial dengan "full jitter" (acak 0..batas),
//   atau ikut header Retry-After kalau server memberi.
// - Kuota harian habis (kode 4006/3036, "daily free allocation") TIDAK diulang: tidak akan pulih sebelum
//   reset 00.00 UTC, mengulang hanya membuat pengguna menunggu. Setelah sekali kena, panggilan berikutnya
//   langsung gagal selama `quotaCooldownMs` (circuit breaker) tanpa menghubungi Cloudflare.
// - Filter keamanan (NSFW) dan error input (400/401/403/404/413) juga tidak diulang.
// - Ada batas total waktu (`budgetMs`) supaya fungsi serverless tidak menggantung.

const QUOTA_RE = /\b(4006|3036)\b|daily free allocation|daily|allocation|neurons?\b|per ?day|\b(TPD|RPD)\b/i; // Groq: "tokens per day (TPD)"
const NSFW_RE = /NSFW|flagged|safety/i;
const TRANSIENT_RE = /\b(3040|3043|3007|3046)\b|capacity|rate.?limit|too many requests|temporar|overload|timed? ?out|timeout|internal server error|bad gateway|service unavailable|gateway time|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|aborted/i;

const msgOf = (err) => String(err?.message || err || "");

export const isQuotaError = (err) => err?.kind === "quota" || QUOTA_RE.test(msgOf(err));
export const isNsfwError = (err) => NSFW_RE.test(msgOf(err));

/** 'quota' | 'nsfw' | 'client' | 'transient' */
export function classifyAIError(err) {
  if (isQuotaError(err)) return "quota";
  if (isNsfwError(err)) return "nsfw";
  if (err?.transient) return "transient";
  const status = err?.status;
  if (status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599)) return "transient";
  if (status >= 400 && status < 500) return "client";
  return TRANSIENT_RE.test(msgOf(err)) ? "transient" : "client";
}

/** Jeda percobaan ke-`attempt` (0 = jeda sebelum ulangan pertama): full jitter, dibatasi `maxDelayMs`. */
export function backoffDelay(attempt, { baseDelayMs = 700, maxDelayMs = 8000, random = Math.random } = {}) {
  const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2); // setengah tetap + setengah acak: tidak pernah ~0 ms
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Membungkus objek `{ run(model, input) }` dengan retry. Input multipart (FLUX.2) di-buffer sekali supaya
 * bisa dikirim ulang (stream hanya bisa dibaca satu kali).
 */
export function withRetry(ai, {
  retries = 3,
  baseDelayMs = 700,
  maxDelayMs = 8000,
  budgetMs = 25_000,
  quotaCooldownMs = 60_000,
  sleep = realSleep,
  now = Date.now,
  random = Math.random,
  log = (m) => console.warn(m),
} = {}) {
  if (!ai || ai.__retrying) return ai;
  let quotaUntil = 0, quotaError = null;

  return {
    __retrying: true,
    async run(model, input) {
      if (now() < quotaUntil) throw quotaError;
      let buffered = null;
      if (input?.multipart) buffered = await new Response(input.multipart.body).arrayBuffer();
      const fresh = () => (buffered ? { ...input, multipart: { ...input.multipart, body: new Response(buffered).body } } : input);
      const started = now();
      for (let attempt = 0; ; attempt++) {
        try {
          return await ai.run(model, fresh());
        } catch (err) {
          const kind = classifyAIError(err);
          if (kind === "quota") {
            quotaUntil = now() + quotaCooldownMs;
            quotaError = err;
            throw err;
          }
          if (kind !== "transient" || attempt >= retries) throw err;
          let wait = backoffDelay(attempt, { baseDelayMs, maxDelayMs, random });
          if (Number.isFinite(err?.retryAfterMs)) {
            if (err.retryAfterMs > maxDelayMs) throw err; // diminta menunggu terlalu lama: menyerah sekarang
            wait = Math.max(wait, err.retryAfterMs);
          }
          if (now() - started + wait > budgetMs) throw err;
          log(`[retry] ${model.split("/").pop()} percobaan ${attempt + 2}/${retries + 1} dalam ${wait} ms: ${msgOf(err).slice(0, 120)}`);
          await sleep(wait);
        }
      }
    },
  };
}

/** Header Retry-After (detik atau tanggal HTTP) → milidetik, atau undefined. */
export function parseRetryAfter(value, now = Date.now()) {
  if (!value) return undefined;
  const s = Number(value);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const t = Date.parse(value);
  return Number.isFinite(t) ? Math.max(0, t - now) : undefined;
}
