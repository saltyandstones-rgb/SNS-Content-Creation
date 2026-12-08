# SNS-Content-Creation
Tools Konten Agency: dari brief ke desain siap posting

Status: **prototipe dengan AI** — ide & script ditulis Claude, desain dari template. Berjalan lokal saja, belum ada yang di-deploy.

## Menjalankan
Butuh Node.js 20+.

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
Kalau `index.html` dibuka langsung sebagai file (tanpa server) atau kredensial belum ada, isi diambil dari generator template.

## Cara kerjanya
1. **Brief**: tim menjawab 3 pertanyaan (brand, pilar + catatan, jumlah per format).
2. **Ide** (1 panggilan AI): Claude membuat judul + angle + ringkasan untuk semua slot sekaligus, supaya topiknya bervariasi.
3. **Script** (1 panggilan AI per konten, 3 berjalan bersamaan): hook, teks per slide, ekspresi talent, caption & hashtag. Format JSON dikunci dengan structured outputs.
4. **Desain**: teks dimasukkan ke template HTML; pose talent dipilih dari ekspresi yang diminta AI.
5. **Review**: ganti pose, acak layout, tulis ulang (AI), unduh PNG, salin caption.

| File | Isi |
|------|-----|
| `server.js` | Server lokal (127.0.0.1) + panggilan ke Claude (`claude-opus-5-5`) |
| `knowledge/brands/*.json` | **Data klien**, satu file per brand. Cara mengisi: [`knowledge/brands/README.md`](knowledge/brands/README.md) |
| `knowledge/*.md` | Aturan copywriting & katalog angle yang dibaca AI tiap permintaan |
| `index.html` | UI wizard, template desain slide, library pose (`POSES`), salinan data contoh untuk mode offline |

Semua file di `knowledge/` dibaca ulang setiap permintaan, jadi bisa diedit tanpa restart server.

## Menambah klien
1. Salin `knowledge/brands/_contoh-brand-baru.json`, beri nama baru (mis. `kopikita.json`).
2. Isi profil, gaya bahasa, dan topik (dengan angka & studi kasus asli).
3. Muat ulang halaman: brand langsung muncul di langkah 1. Kalau ada yang salah format, halaman menunjukkan file dan kolomnya.

Catatan: Toko Rapi & Dapur Senja adalah brand contoh; angkanya bukan data asli. AI diinstruksikan untuk tidak mengarang angka, hanya memakai yang ada di knowledge brand.

## Dokumen
1. [Analisa video contoh](docs/01-analisa-video.md) — apa yang terjadi di video, transkrip, dan apa yang aku tangkap (+ pertanyaan konfirmasi)
2. [Blueprint step by step](docs/02-blueprint-step-by-step.md) — arsitektur, tahapan, stack, roadmap, checklist kebutuhan
3. [Template knowledge base](docs/03-knowledge-base-template.md) — "otak" yang harus diisi sebelum otomasi
