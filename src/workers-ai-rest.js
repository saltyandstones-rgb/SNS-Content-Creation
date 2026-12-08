// Pengganti binding env.AI Cloudflare: memanggil Workers AI lewat REST API.
// Dipakai versi Vercel (api/index.js) dan server lokal (server.js).
// Butuh CLOUDFLARE_ACCOUNT_ID dan CLOUDFLARE_API_TOKEN (token dengan izin Workers AI).
export function workersAIRest(accountId, token) {
  return {
    async run(model, input) {
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) {
        const e = (j.errors || []).map((x) => `${x.code}: ${x.message}`).join("; ") || `HTTP ${r.status}`;
        throw new Error(e);
      }
      return j.result;
    },
  };
}
