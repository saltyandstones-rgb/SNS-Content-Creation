// Penjaga /api/* yang sama untuk Cloudflare Worker (worker.js) dan Vercel (api/index.js).
// - /api/brands terbuka (dipakai mode template).
// - /api/health menjelaskan status AI.
// - /api/ideas & /api/script memakai kuota/kredit AI, jadi dikunci APP_PASSWORD.

async function sha256(s) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

async function passwordOk(request, password) {
  const given = request.headers.get("x-app-password") || "";
  const a = new Uint8Array(await sha256(given));
  const b = new Uint8Array(await sha256(password));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]; // perbandingan waktu-konstan
  return diff === 0;
}

export function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * @param {Request} request
 * @param {{ appPassword?: string, aiConfigured: boolean, getApp: () => { handleApi: Function } }} opts
 */
export async function handleApiRequest(request, { appPassword, aiConfigured, getApp }) {
  const url = new URL(request.url);
  const readBody = async () => {
    try {
      return await request.json();
    } catch {
      return null;
    }
  };
  const run = async () => {
    const out = await getApp().handleApi(request.method, url.pathname, readBody);
    return out ? json(out.status, out.json) : json(404, { error: "Tidak ditemukan." });
  };

  if (url.pathname === "/api/brands") return run();

  const isHealth = url.pathname === "/api/health";
  if (!aiConfigured) {
    const reason = "Belum ada AI yang tersambung (Claude atau Workers AI).";
    return isHealth ? json(200, { ai: false, reason }) : json(503, { error: reason });
  }
  if (!appPassword) {
    const reason = "APP_PASSWORD belum diatur, jadi AI dikunci.";
    return isHealth ? json(200, { ai: false, reason }) : json(503, { error: reason });
  }
  if (!(await passwordOk(request, appPassword))) {
    // Jeda kecil memperlambat tebak-tebakan kata sandi.
    if (request.headers.get("x-app-password")) await new Promise((r) => setTimeout(r, 600));
    return isHealth
      ? json(200, { ai: false, locked: true, reason: "Masukkan kata sandi aplikasi untuk memakai AI." })
      : json(401, { error: "Kata sandi aplikasi salah atau belum dimasukkan." });
  }
  if (request.method === "POST" && Number(request.headers.get("content-length") || 0) > 1_000_000) {
    return json(413, { error: "Permintaan terlalu besar." });
  }
  return run();
}
