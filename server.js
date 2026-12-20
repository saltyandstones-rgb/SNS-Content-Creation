// Server lokal: menyajikan index.html dan menyambungkannya ke Claude.
// Jalankan: npm install && npm start  → buka http://localhost:3000
//
// Kredensial: `ant auth login` / ANTHROPIC_API_KEY di .env, atau CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
// di .env untuk Workers AI gratis.
// Server hanya mendengarkan di 127.0.0.1 (tidak terbuka ke jaringan).
// Versi online (Cloudflare Worker) ada di worker.js; logika keduanya sama, di src/core.js.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { createApp, DEFAULT_MODEL } from "./src/core.js";
import { workersAIRest } from "./src/workers-ai-rest.js";
import { groqText, geminiText } from "./src/groq.js";

const here = path.dirname(fileURLToPath(import.meta.url));
await loadDotEnv(path.join(here, ".env"));

const PORT = Number(process.env.PORT || 3000);
// Tanpa kredensial Claude tapi ada akun Cloudflare → pakai Workers AI gratis (sama seperti versi online).
const env = process.env;
const USE_WORKERS_AI = !env.ANTHROPIC_API_KEY && !!((env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) || env.GROQ_API_KEY || env.GEMINI_API_KEY);
const MODEL = USE_WORKERS_AI ? env.WORKERS_AI_MODEL || "" : env.CLAUDE_MODEL || DEFAULT_MODEL;

// Semua file di knowledge/ dibaca ulang tiap permintaan, jadi bisa diedit tanpa restart.
async function readDir(dir, ext) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(ext));
  return Promise.all(files.map(async (file) => ({ file, text: await fs.readFile(path.join(dir, file), "utf8") })));
}

const CF = env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN ? workersAIRest(env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_API_TOKEN) : null;
const app = createApp({
  client: USE_WORKERS_AI ? null : new Anthropic(),
  workersAI: USE_WORKERS_AI ? CF : null,
  imageAI: CF, // gambar cover dari Workers AI (butuh akun Cloudflare)
  textAI: USE_WORKERS_AI ? [geminiText(env.GEMINI_API_KEY, env.GEMINI_MODEL || undefined), groqText(env.GROQ_API_KEY, env.GROQ_MODEL || undefined)] : null, // Gemini → Groq → Workers AI
  model: MODEL || undefined,
  knowledgeFiles: () => readDir(path.join(here, "knowledge"), ".md"),
  brandFiles: () => readDir(path.join(here, "knowledge", "brands"), ".json"),
  missingKeyHint: "Jalankan `ant auth login` atau isi ANTHROPIC_API_KEY di .env.",
});

// File statis dari public/ (index.html, font, logo brand). Path di luar public/ ditolak.
const PUBLIC = path.join(here, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".md": "text/plain; charset=utf-8", ".json": "application/json; charset=utf-8" };
async function staticFile(pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    return null; // URL dengan % yang tidak valid
  }
  const full = path.normalize(path.join(PUBLIC, rel));
  if (!full.startsWith(PUBLIC + path.sep)) return null;
  const type = TYPES[path.extname(full).toLowerCase()];
  if (!type) return null;
  try {
    return { type, data: await fs.readFile(full) };
  } catch {
    return null;
  }
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new Error("too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
      const file = await staticFile(url.pathname);
      if (file) {
        res.writeHead(200, { "content-type": file.type, "cache-control": "no-cache", "x-content-type-options": "nosniff" });
        return res.end(file.data);
      }
    }
    if (url.pathname.startsWith("/api/")) {
      const out = await app.handleApi(req.method, url.pathname, async () => {
        try {
          return await readJson(req);
        } catch {
          return null;
        }
      });
      if (out) return send(res, out.status, out.json);
    }
    send(res, 404, { error: "Tidak ditemukan." });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: "Terjadi kesalahan di server." });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`SNS Content Studio berjalan di http://localhost:${PORT}  (${USE_WORKERS_AI ? "Workers AI" : `Claude: ${MODEL}`})`);
});

// Pembaca .env sederhana (tanpa dependensi). Variabel yang sudah ada di environment tidak ditimpa.
async function loadDotEnv(file) {
  let text;
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (value && process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
