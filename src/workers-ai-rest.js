// Pengganti binding env.AI Cloudflare: memanggil Workers AI lewat REST API.
// Dipakai versi Vercel (api/index.js) dan server lokal (server.js).
// Butuh CLOUDFLARE_ACCOUNT_ID dan CLOUDFLARE_API_TOKEN (token dengan izin Workers AI).
// Input biasa dikirim sebagai JSON. Input { multipart: { body, contentType } } (model seperti FLUX.2)
// dikirim apa adanya sebagai multipart/form-data, sama seperti bentuk yang diterima binding env.AI.
// Error membawa `status`, `codes` dan `retryAfterMs` (dari header Retry-After) supaya src/retry.js
// bisa memutuskan apakah layak diulang. Retry-nya sendiri dipasang di createApp (src/core.js).
import { parseRetryAfter } from "./retry.js";

export function workersAIRest(accountId, token, { timeoutMs = 90_000 } = {}) {
  return {
    async run(model, input) {
      const mp = input?.multipart;
      const body = mp ? await new Response(mp.body).arrayBuffer() : JSON.stringify(input);
      let r;
      try {
        r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": mp ? mp.contentType : "application/json" },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const e = new Error(`network: ${err?.name === "TimeoutError" ? `timeout ${timeoutMs} ms` : err?.cause?.code || err?.message || err}`);
        e.transient = true;
        throw e;
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) {
        const errors = j.errors || [];
        const e = new Error(errors.map((x) => `${x.code}: ${x.message}`).join("; ") || `HTTP ${r.status}`);
        e.status = r.status;
        e.codes = errors.map((x) => x.code);
        e.retryAfterMs = parseRetryAfter(r.headers.get("retry-after"));
        throw e;
      }
      return j.result;
    },
  };
}
