// Cloudflare Worker: versi online dari server.js.
// - File public/ (index.html, font, logo) dan isi knowledge/ dikemas saat deploy (scripts/build-worker-data.mjs).
// - Penulis teks: Claude kalau secret ANTHROPIC_API_KEY ada; kalau tidak, Workers AI gratis
//   (binding "AI", kuota 10.000 neuron/hari). Kalau dua-duanya gagal, halaman memakai template.
// - Gambar: Workers AI (FLUX.2 klein, rasio 4:5/9:16, bisa meniru gambar referensi) sesuai arahan konten.
// - /api/brands dan /api/health terbuka. /api/ideas & /api/script (yang memakai kuota AI)
//   dikunci dengan secret APP_PASSWORD. Tanpa APP_PASSWORD, AI dimatikan dan halaman memakai template.

import Anthropic from "@anthropic-ai/sdk";
import { createApp, DEFAULT_MODEL } from "./src/core.js";
import { groqText, geminiText } from "./src/groq.js";
import { handleApiRequest, json } from "./src/gate.js";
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
  const sig = `${useClaude}|${env.ANTHROPIC_API_KEY || ""}|${model}|${env.GROQ_API_KEY || ""}|${env.GROQ_MODEL || ""}|${env.GEMINI_API_KEY || ""}|${env.GEMINI_MODEL || ""}`;
  if (!cached || cached.sig !== sig) {
    cached = {
      sig,
      app: createApp({
        client: useClaude ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined }) : null,
        workersAI: env.AI,
        imageAI: env.AI, // gambar cover selalu dari Workers AI (gratis), juga saat teks memakai Claude
        textAI: useClaude ? null : [geminiText(env.GEMINI_API_KEY, env.GEMINI_MODEL || undefined), groqText(env.GROQ_API_KEY, env.GROQ_MODEL || undefined)], // Gemini → Groq → Workers AI
        model: model || undefined,
        knowledgeFiles: async () => knowledgeFiles,
        brandFiles: async () => brandFiles,
        missingKeyHint: "Atur secret ANTHROPIC_API_KEY di Cloudflare (Workers → sns-content-studio → Settings → Variables and Secrets).",
      }),
    };
  }
  return cached.app;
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

    return handleApiRequest(request, {
      appPassword: env.APP_PASSWORD,
      aiConfigured: !!(env.ANTHROPIC_API_KEY || env.AI),
      getApp: () => getApp(env),
    });
  },
};
