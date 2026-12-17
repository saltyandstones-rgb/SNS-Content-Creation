# SNS-Content-Creation
Tools Konten Agency: dari brief ke desain siap posting

Status: **prototipe dengan AI** — ide & script ditulis AI (Claude, atau Workers AI gratis), desain dari template.
Versi online: https://sns-content-creation.vercel.app (AI dikunci kata sandi tim).

## Mengubah tampilan atau brand
Semua isi aplikasi ada di repo ini. Alurnya:
1. Ubah file (atau minta Claude Code mengubahnya), lalu push ke branch kerja → Vercel membuat **link preview**.
2. Cek di link preview.
3. Gabungkan ke `main` → https://sns-content-creation.vercel.app ikut berubah dalam ±1 menit.

Data brand ada di `knowledge/brands/*.json` (satu file per brand), aturan menulis di `knowledge/*.md`, tampilan & template desain di `public/index.html`.

## Menjalankan lokal
Butuh Node.js 22+.

```bash
npm install
```

```bash
ant auth login   # atau isi ANTHROPIC_API_KEY di file .env (lihat .env.example)
```

```bash
npm start
```

Lalu buka http://localhost:3000. Label hijau "Isi ditulis AI" di halaman awal berarti AI sudah tersambung.
Kalau `public/index.html` dibuka langsung sebagai file (tanpa server) atau kredensial belum ada, isi diambil dari generator template.

## Versi online (Cloudflare Worker)
`worker.js` menjalankan aplikasi yang sama di Cloudflare. Logikanya sama dengan server lokal (`src/core.js`).

- Isi `public/` dan `knowledge/` dikemas ke dalam Worker saat deploy. Setelah mengedit brand atau aturan, jalankan deploy ulang supaya versi online ikut berubah.
- Penulis teks, urut prioritas:
  1. **Claude**, kalau secret `ANTHROPIC_API_KEY` diatur (berbayar, kualitas terbaik).
  2. **Workers AI** (Gemma 4 26B) lewat binding `AI` di `wrangler.toml`. Gratis dengan kuota 10.000 neuron/hari (reset 07.00 WIB), cukup untuk sekitar 80 konten lengkap (teks + gambar) per hari. Bahasa Indonesianya di bawah Claude.
  3. **Template**: dipakai otomatis kalau AI gagal atau kuota habis.
- Secret (dashboard Cloudflare: Workers & Pages → sns-content-studio → Settings → Variables and Secrets):
  - `APP_PASSWORD` (wajib untuk AI): kata sandi tim, supaya kuota/kredit AI tidak dipakai orang lain. Tanpa ini halaman tetap jalan dengan template.
  - `ANTHROPIC_API_KEY` (opsional): API key Claude dari console.anthropic.com.
- Deploy: `npm run deploy` (butuh `CLOUDFLARE_API_TOKEN` atau `npx wrangler login`).

## Versi online (Vercel)
Alternatif kalau domain `workers.dev` diblokir provider internet. `api/index.js` memakai logika yang sama (`src/core.js`, `src/gate.js`); halaman disajikan dari `public/` (lihat `vercel.json`).

Environment Variables di Vercel (Project → Settings → Environment Variables):
- `APP_PASSWORD` (wajib untuk AI): kata sandi tim.
- `CLOUDFLARE_ACCOUNT_ID` dan `CLOUDFLARE_API_TOKEN`: untuk Workers AI gratis di akun Cloudflare. Token dibuat di Cloudflare → My Profile → API Tokens → template "Workers AI".
- `ANTHROPIC_API_KEY` (opsional): kalau diisi, Claude yang dipakai.

Project Vercel tersambung ke repo GitHub: push ke `main` = production, push ke branch lain = link preview.

## Cara kerjanya
1. **Brief**: tim menjawab 3 pertanyaan: brand, **arahan konten** (wajib, satu-satunya sumber isi: tema, pesan, fakta, promo, suasana), **gambar referensi** (opsional) dan **gaya gambar** (Tanpa gaya, Cinematic, Creative, Dynamic, Fashion, Portrait, Stock Photo, Vibrant), lalu jumlah per format. Knowledge brand (topik/pilar) tidak dipakai AI lagi.
2. **Ide** (1 panggilan AI): Claude membuat judul + angle + ringkasan untuk semua slot sekaligus, supaya topiknya bervariasi.
3. **Script** (1 panggilan AI per konten, 3 berjalan bersamaan): hook, teks per slide, caption & hashtag, dan deskripsi gambar cover. Semuanya mengikuti arahan konten; kalau kata kunci khas arahan tidak muncul di hasil, AI diminta menulis ulang sekali.
4. **Gambar** (Workers AI FLUX schnell, gratis, ±60 neuron per gambar): prompt = adegan dari arahan + terjemahan gambar referensi + kata kunci gaya, tanpa tulisan dan tanpa kartun. Tema/warna brand tidak ikut ke prompt. Setiap gambar adalah permintaan baru tanpa riwayat. Gambar referensi diterjemahkan jadi prompt oleh model vision Gemma 4 di Workers AI (`/api/describe`, ±5 neuron), dan prompt itu bisa diedit di langkah 2. Kalau filter keamanan model menolak prompt, halaman menampilkan pesannya. Dipakai di cover (dan CTA tema klasik). Kalau gagal, slide tetap rapi tanpa gambar.
5. **Desain**: teks & gambar dimasukkan ke template HTML (tema klasik atau nocturne).
6. **Pengaman di kode** (`polishScript` di `src/core.js`): angka di slide stat harus tertulis di arahan konten (kalau tidak, slide diubah jadi poin biasa), sumber hanya yang tertulis di arahan, highlight harus potongan persis dari headline, hashtag wajib brand selalu ikut.
7. **Review**: edit teks langsung (preview ikut berubah), ganti gambar (AI), acak layout, tulis ulang (AI), unduh PNG, salin caption (satu atau semua sekaligus).

Hasil racikan terakhir disimpan di browser, jadi kalau halaman tertutup atau dimuat ulang bisa dibuka lagi lewat tombol **Buka hasil terakhir**.

| File | Isi |
|------|-----|
| `src/core.js` | Logika inti: prompt, panggilan ke Claude (`claude-opus-5-5`) atau Workers AI, validasi brand, pengaman hasil AI |
| `src/gate.js` | Kunci kata sandi untuk `/api/*` (dipakai Vercel & Cloudflare) |
| `server.js` | Server lokal (127.0.0.1) |
| `api/index.js`, `vercel.json` | Versi Vercel |
| `worker.js`, `wrangler.toml` | Versi Cloudflare Worker |
| `test/` | Tes otomatis (`npm test`), tanpa memanggil AI sungguhan |
| `knowledge/brands/*.json` | **Data klien**, satu file per brand. Cara mengisi: [`knowledge/brands/README.md`](knowledge/brands/README.md) |
| `knowledge/*.md` | Aturan copywriting & katalog angle yang dibaca AI tiap permintaan |
| `public/index.html` | UI wizard, template desain slide (tema klasik & nocturne), galeri contoh desain, salinan data contoh untuk mode offline |
| `public/fonts/` | Font tema nocturne (Plus Jakarta Sans, Fira Sans Condensed; lisensi OFL) |

Semua file di `knowledge/` dibaca ulang setiap permintaan, jadi bisa diedit tanpa restart server.

## Menambah klien
1. Salin `knowledge/brands/_contoh-brand-baru.json`, beri nama baru (mis. `kopikita.json`).
2. Isi profil, gaya bahasa, hashtag, dan CTA. `topics` opsional: hanya dipakai template cadangan saat AI tidak tersedia.
3. Muat ulang halaman: brand langsung muncul di langkah 1. Kalau ada yang salah format, halaman menunjukkan file dan kolomnya.

Catatan: Toko Rapi, Dapur Senja, dan Contoh Go adalah brand contoh; angkanya bukan data asli. AI diinstruksikan untuk tidak mengarang angka, hanya memakai yang tertulis di arahan konten.

## Dokumen
1. [Analisa video contoh](docs/01-analisa-video.md) — apa yang terjadi di video, transkrip, dan apa yang aku tangkap (+ pertanyaan konfirmasi)
2. [Blueprint step by step](docs/02-blueprint-step-by-step.md) — arsitektur, tahapan, stack, roadmap, checklist kebutuhan
3. [Template knowledge base](docs/03-knowledge-base-template.md) — "otak" yang harus diisi sebelum otomasi
