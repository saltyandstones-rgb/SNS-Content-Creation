// Pengganti binding env.AI Cloudflare: memanggil Workers AI lewat REST API.
// Dipakai versi Vercel (api/index.js) dan server lokal (server.js).
// Butuh CLOUDFLARE_ACCOUNT_ID dan CLOUDFLARE_API_TOKEN (token dengan izin Workers AI).
// Input biasa dikirim sebagai JSON. Input { multipart: { body, contentType } } (model seperti FLUX.2)
// dikirim apa adanya sebagai multipart/form-data, sama seperti bentuk yang diterima binding env.AI.
export function workersAIRest(accountId, token) {
  return {
    async run(model, input) {
      const mp = input?.multipart;
      const body = mp ? await new Response(mp.body).arrayBuffer() : JSON.stringify(input);
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": mp ? mp.contentType : "application/json" },
        body,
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
