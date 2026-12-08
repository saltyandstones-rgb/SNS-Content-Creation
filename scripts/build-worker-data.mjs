// Mengemas isi knowledge/ ke satu modul JS untuk Cloudflare Worker (public/ disajikan sebagai static assets).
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

await fs.mkdir(path.join(root, "build"), { recursive: true });
await fs.writeFile(
  path.join(root, "build", "worker-data.js"),
  `// File ini dibuat otomatis oleh scripts/build-worker-data.mjs. Jangan diedit.
export const knowledgeFiles = ${JSON.stringify(knowledgeFiles)};
export const brandFiles = ${JSON.stringify(brandFiles)};
`,
);
console.log(`worker-data: ${knowledgeFiles.length} file aturan, ${brands.length} brand`);
