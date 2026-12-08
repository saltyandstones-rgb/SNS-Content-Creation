// Vercel Function: versi online di Vercel (alternatif dari worker.js / Cloudflare).
// Halaman & font disajikan Vercel dari public/ (lihat vercel.json). Semua /api/* diarahkan ke sini.
// Penulis teks: Claude kalau ANTHROPIC_API_KEY ada; kalau tidak, Workers AI gratis di akun Cloudflare
// lewat REST API (butuh CLOUDFLARE_ACCOUNT_ID & CLOUDFLARE_API_TOKEN dengan izin Workers AI).

import fs from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { createApp, DEFAULT_MODEL } from "../src/core.js";
import { handleApiRequest } from "../src/gate.js";

const KNOWLEDGE = path.join(process.cwd(), "knowledge");

async function readDir(dir, ext) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(ext)).sort();
  return Promise.all(files.map(async (file) => ({ file, text: await fs.readFile(path.join(dir, file), "utf8") })));
}

// Pengganti binding env.AI: memanggil Workers AI lewat REST API Cloudflare.
function workersAIRest(accountId, token) {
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

let cached = null;
function getApp() {
  const env = process.env;
  const useClaude = !!env.ANTHROPIC_API_KEY;
  const model = useClaude ? env.CLAUDE_MODEL || DEFAULT_MODEL : env.WORKERS_AI_MODEL || "";
  const sig = `${useClaude}|${model}|${env.CLOUDFLARE_ACCOUNT_ID}`;
  if (!cached || cached.sig !== sig) {
    cached = {
      sig,
      app: createApp({
        client: useClaude ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null,
        workersAI: env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN ? workersAIRest(env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_API_TOKEN) : null,
        model: model || undefined,
        knowledgeFiles: () => readDir(KNOWLEDGE, ".md"),
        brandFiles: () => readDir(path.join(KNOWLEDGE, "brands"), ".json"),
        missingKeyHint: "Atur ANTHROPIC_API_KEY di Vercel (Project → Settings → Environment Variables).",
      }),
    };
  }
  return cached.app;
}

async function handle(request) {
  const env = process.env;
  // vercel.json mengarahkan /api/:path* ke file ini dengan ?route=:path*; pulihkan path aslinya.
  const url = new URL(request.url);
  const route = url.searchParams.get("route");
  if (route && !url.pathname.startsWith(`/api/${route}`)) {
    url.pathname = `/api/${route}`;
    url.searchParams.delete("route");
    request = new Request(url, request);
  }
  return handleApiRequest(request, {
    appPassword: env.APP_PASSWORD,
    aiConfigured: !!(env.ANTHROPIC_API_KEY || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)),
    getApp,
  });
}

export const GET = handle;
export const POST = handle;
