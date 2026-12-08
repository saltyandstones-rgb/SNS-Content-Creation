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
| `knowledge/*.md` | Aturan copywriting & katalog angle yang dibaca AI tiap permintaan; edit tanpa restart |
| `index.html` | UI wizard, template desain slide, data brand contoh (`BRANDS`), library pose (`POSES`) |

Catatan: data brand & angka di `BRANDS` masih contoh, bukan data asli. AI diinstruksikan untuk tidak mengarang angka, hanya memakai yang ada di knowledge brand.

## Dokumen
1. [Analisa video contoh](docs/01-analisa-video.md) — apa yang terjadi di video, transkrip, dan apa yang aku tangkap (+ pertanyaan konfirmasi)
2. [Blueprint step by step](docs/02-blueprint-step-by-step.md) — arsitektur, tahapan, stack, roadmap, checklist kebutuhan
3. [Template knowledge base](docs/03-knowledge-base-template.md) — "otak" yang harus diisi sebelum otomasi
