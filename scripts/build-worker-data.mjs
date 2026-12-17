// Mengemas isi knowledge/ dan file public/ (halaman, font, logo) ke satu modul JS untuk Cloudflare Worker.
// Dijalankan otomatis oleh `wrangler deploy` / `wrangler dev` (lihat [build] di wrangler.toml).
// Artinya: setelah mengedit knowledge/ atau public/, versi online baru berubah setelah deploy ulang.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBrandFiles } from "../src/core.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readDir(dir, ext) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(ext)).sort();
  return Promise.all(files.map(async (file) => ({ file, text: await fs.readFile(path.join(dir, file), "utf8") })));
}

const knowledgeFiles = await readDir(path.join(root, "knowledge"), ".md");
const brandFiles = (await readDir(path.join(root, "knowledge", "brands"), ".json")).filter((f) => !f.file.startsWith("_"));

const { brands, problems } = parseBrandFiles(brandFiles);
for (const p of problems) console.warn(`⚠ ${p.file} tidak dimuat: ${p.error}`);

// File public/ disematkan (base64) supaya deploy cukup satu skrip Worker, tanpa unggah static assets.
const TYPES = { ".html": "text/html; charset=utf-8", ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".md": "text/plain; charset=utf-8", ".json": "application/json; charset=utf-8" };
const publicFiles = {};
async function walk(dir, prefix) {
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name), rel = `${prefix}/${ent.name}`;
    if (ent.isDirectory()) await walk(full, rel);
    else if (TYPES[path.extname(ent.name).toLowerCase()]) publicFiles[rel] = { type: TYPES[path.extname(ent.name).toLowerCase()], b64: (await fs.readFile(full)).toString("base64") };
  }
}
await walk(path.join(root, "public"), "");

await fs.mkdir(path.join(root, "build"), { recursive: true });
await fs.writeFile(
  path.join(root, "build", "worker-data.js"),
  `// File ini dibuat otomatis oleh scripts/build-worker-data.mjs. Jangan diedit.
export const knowledgeFiles = ${JSON.stringify(knowledgeFiles)};
export const brandFiles = ${JSON.stringify(brandFiles)};
export const publicFiles = ${JSON.stringify(publicFiles)};
`,
);
console.log(`worker-data: ${knowledgeFiles.length} file aturan, ${brands.length} brand, ${Object.keys(publicFiles).length} file public/`);
