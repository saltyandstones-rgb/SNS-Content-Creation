// Cloudflare Worker: versi online dari server.js.
// - index.html dan isi knowledge/ dikemas saat deploy (scripts/build-worker-data.mjs).
// - Secret yang wajib diatur di Cloudflare: ANTHROPIC_API_KEY dan APP_PASSWORD.
// - Semua /api/* dikunci dengan APP_PASSWORD supaya kredit Claude tidak dipakai orang lain.
//   Kalau APP_PASSWORD belum diatur, API menolak semua permintaan.

import Anthropic from "@anthropic-ai/sdk";
import { createApp, DEFAULT_MODEL } from "./src/core.js";
import { knowledgeFiles, brandFiles, indexHtml } from "./build/worker-data.js";

let cached = null; // { key, model, app } per isolate

function getApp(env) {
  const model = env.CLAUDE_MODEL || DEFAULT_MODEL;
  if (!cached || cached.key !== env.ANTHROPIC_API_KEY || cached.model !== model) {
    cached = {
      key: env.ANTHROPIC_API_KEY,
      model,
      app: createApp({
        client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY || "", baseURL: env.ANTHROPIC_BASE_URL || undefined }),
        model,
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

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return new Response(indexHtml, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-frame-options": "DENY",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
        },
      });
    }

    if (url.pathname.startsWith("/api/")) {
      const isHealth = url.pathname === "/api/health";
      if (!env.APP_PASSWORD) {
        const reason = "Secret APP_PASSWORD belum diatur di Cloudflare, jadi AI dikunci.";
        return isHealth ? json(200, { ai: false, reason }) : json(503, { error: reason });
      }
      if (!env.ANTHROPIC_API_KEY && isHealth) {
        return json(200, { ai: false, reason: "Secret ANTHROPIC_API_KEY belum diatur di Cloudflare." });
      }
      if (!(await passwordOk(request, env))) {
        return isHealth
          ? json(200, { ai: false, locked: true, reason: "Masukkan kata sandi aplikasi untuk memakai AI." })
          : json(401, { error: "Kata sandi aplikasi salah atau belum dimasukkan." });
      }
      if (request.method === "POST" && Number(request.headers.get("content-length") || 0) > 1_000_000) {
        return json(413, { error: "Permintaan terlalu besar." });
      }
      const out = await getApp(env).handleApi(request.method, url.pathname, async () => {
        try {
          return await request.json();
        } catch {
          return null;
        }
      });
      if (out) return json(out.status, out.json);
    }

    return json(404, { error: "Tidak ditemukan." });
  },
};
