// Cloudflare Worker: versi online dari server.js.
// - File public/ (index.html, font, logo) dan isi knowledge/ dikemas saat deploy (scripts/build-worker-data.mjs).
// - Penulis teks: Claude kalau secret ANTHROPIC_API_KEY ada; kalau tidak, Workers AI gratis
//   (binding "AI", kuota 10.000 neuron/hari). Kalau dua-duanya gagal, halaman memakai template.
// - /api/brands dan /api/health terbuka. /api/ideas & /api/script (yang memakai kuota AI)
//   dikunci dengan secret APP_PASSWORD. Tanpa APP_PASSWORD, AI dimatikan dan halaman memakai template.

import Anthropic from "@anthropic-ai/sdk";
import { createApp, DEFAULT_MODEL } from "./src/core.js";
import { knowledgeFiles, brandFiles, publicFiles } from "./build/worker-data.js";

const SECURITY_HEADERS = { "x-frame-options": "DENY", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

function servePublic(pathname) {
  const f = publicFiles[pathname === "/" ? "/index.html" : pathname];
  if (!f) return null;
  const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
  const cache = f.type.startsWith("text/html") ? "no-cache" : "public, max-age=86400";
  return new Response(bytes, { headers: { "content-type": f.type, "cache-control": cache, ...SECURITY_HEADERS } });
}

let cached = null; // { sig, app } per isolate

function getApp(env) {
  const useClaude = !!env.ANTHROPIC_API_KEY;
  const model = useClaude ? env.CLAUDE_MODEL || DEFAULT_MODEL : env.WORKERS_AI_MODEL || "";
  const sig = `${useClaude}|${env.ANTHROPIC_API_KEY || ""}|${model}`;
  if (!cached || cached.sig !== sig) {
    cached = {
      sig,
      app: createApp({
        client: useClaude ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined }) : null,
        workersAI: env.AI,
        model: model || undefined,
        knowledgeFiles: async () => knowledgeFiles,
        brandFiles: async () => brandFiles,
        missingKeyHint: "Atur secret ANTHROPIC_API_KEY di Cloudflare (Workers → sns-content-studio → Settings → Variables and Secrets).",
      }),
    };
  }
  return cached.app;
}

async function sha256(s) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

async function passwordOk(request, env) {
  const given = request.headers.get("x-app-password") || "";
  const [a, b] = await Promise.all([sha256(given), sha256(env.APP_PASSWORD)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      if (request.method === "GET" || request.method === "HEAD") {
        let pathname = url.pathname;
        try {
          pathname = decodeURIComponent(pathname);
        } catch {}
        const res = servePublic(pathname);
        if (res) return res;
      }
      return json(404, { error: "Tidak ditemukan." });
    }

    const readBody = async () => {
      try {
        return await request.json();
      } catch {
        return null;
      }
    };
    const run = async () => {
      const out = await getApp(env).handleApi(request.method, url.pathname, readBody);
      return out ? json(out.status, out.json) : json(404, { error: "Tidak ditemukan." });
    };

    if (url.pathname === "/api/brands") return run();

    const isHealth = url.pathname === "/api/health";
    if (!env.ANTHROPIC_API_KEY && !env.AI) {
      const reason = "Belum ada AI yang tersambung (ANTHROPIC_API_KEY atau binding Workers AI).";
      return isHealth ? json(200, { ai: false, reason }) : json(503, { error: reason });
    }
    if (!env.APP_PASSWORD) {
      const reason = "Secret APP_PASSWORD belum diatur di Cloudflare, jadi AI dikunci.";
      return isHealth ? json(200, { ai: false, reason }) : json(503, { error: reason });
    }
    if (!(await passwordOk(request, env))) {
      return isHealth
        ? json(200, { ai: false, locked: true, reason: "Masukkan kata sandi aplikasi untuk memakai AI." })
        : json(401, { error: "Kata sandi aplikasi salah atau belum dimasukkan." });
    }
    if (request.method === "POST" && Number(request.headers.get("content-length") || 0) > 1_000_000) {
      return json(413, { error: "Permintaan terlalu besar." });
    }
    return run();
  },
};
