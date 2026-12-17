# Data Brand / Klien

Satu file `.json` = satu brand. Nama file menjadi ID brand (mis. `tokorapi.json` → `tokorapi`).
File yang namanya diawali `_` (seperti `_contoh-brand-baru.json`) diabaikan: pakai sebagai template.

**Menambah klien baru:** salin `_contoh-brand-baru.json`, ganti namanya (huruf kecil, tanpa spasi, mis. `kopikita.json`), isi, lalu muat ulang halaman. Tidak perlu restart server.

Kalau ada file yang salah format, halaman awal akan menampilkan nama file dan kolom yang bermasalah.

## Isi kolom

| Kolom | Wajib | Keterangan |
|-------|-------|-----------|
| `name` | ya | Nama brand, tampil di slide |
| `handle` | ya | Akun sosmed, tampil di kaki slide |
| `color` | ya | Warna aksen desain, format `#rrggbb` |
| `desc` | ya | Bidang usaha, satu kalimat |
| `cta` | ya | Ajakan standar di slide terakhir & caption |
| `audience` | tidak | Target audiens & masalahnya, membantu AI memilih bahasa |
| `tone` | tidak | 2-4 kata gaya bahasa |
| `avoid` | tidak | Kata/klaim yang dilarang |
| `hashtags` | tidak | Hashtag wajib brand (tanpa `#`) |
| `topics` | tidak | Bahan template cadangan saat AI tidak tersedia. AI tidak memakainya: isi konten AI 100% dari arahan konten di langkah 2 |
| `design` | tidak | Gaya desain slide (lihat bagian Desain di bawah). Kosong = desain klasik |

Setiap item `topics`:

| Kolom | Keterangan |
|-------|-----------|
| `pillar` | Pilar konten (untuk template cadangan) |
| `subject` | Topik spesifik, huruf kecil |
| `pain` | Masalah audiens; sering dipakai sebagai hook |
| `stat` | Angka pendukung: `v` (angka, maks 6 karakter), `label` (keterangan), `src` (sumber). **Isi dengan data asli.** Kalau `src` kosong, slide menampilkan "isi sumber data asli" |
| `tips` | 3-4 poin praktis |
| `analogy` | Tiga bagian: subjek, pembanding, kalimat penutup. Contoh: "Affiliate itu" / "calon mertua" / "Kenalan dulu, baru kirim seserahan" |
| `caseStudy` | Studi kasus nyata: `who`, `before`, `after` |
| `trend` | Kabar/tren terbaru yang relevan |
| `moment` | Momen terdekat (12.12, Ramadan, akhir tahun, dll.) |

AI hanya boleh memakai angka, studi kasus, tren, dan momen yang tertulis di sini, jadi semakin lengkap dan akurat isinya, semakin bagus hasilnya.

## Desain (`design`)

```json
"design": { "theme": "nocturne", "wordmark": "contoh", "badge": "GO!", "logo": "logos/contoh.png" }
```

- `theme`: `klasik` (bawaan: latar terang, tipografi tebal, foto cover dari AI) atau `nocturne` (gelap-ungu: judul tipis + kata kunci tebal, checklist ber-ikon, angka di dalam orbit, kalkulator 3D, dashboard + tombol CTA).
- `wordmark`: teks logo kalau belum punya file logo. `badge`: label kecil di samping logo (mis. `GO!`).
- `logo`: file logo di folder `public/` (mis. `public/logos/contoh.png` → tulis `logos/contoh.png`). Kalau diisi, menggantikan `wordmark`.

Di tema nocturne, tiap jenis slide punya satu layout: cover → kalkulator (kalau ada angka), stat → orbit, list → checklist, quote → testimoni (2 slot foto kalau ada), cta → dashboard. Lihat `contohgo.json` dan tombol **Lihat contoh desain** di halaman awal.
