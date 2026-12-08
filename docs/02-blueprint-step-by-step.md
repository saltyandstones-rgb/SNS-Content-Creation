# 02 — Blueprint: Otomasi Create Content (Step by Step)

Tujuan: dari **brief singkat (3 pertanyaan)** → **konten siap posting** (carousel, single image, story, motion) dalam hitungan menit, dengan kualitas yang konsisten karena berdiri di atas *knowledge* yang sudah distandarisasi.

> Prinsip nomor satu dari video: **standarisasi dulu, otomasi belakangan.** 70% kerjanya adalah menyusun knowledge base & template. Kodenya justru bagian yang lebih kecil.

---

## Gambaran arsitektur

```
 ┌───────────────┐   ┌───────────────────┐   ┌──────────────────┐   ┌──────────────┐   ┌───────────┐
 │ 1. Brief      │──▶│ 2. Ide & Angle    │──▶│ 3. Script/Copy   │──▶│ 4. Render    │──▶│ 5. Review │──▶ Unduh / Jadwal
 │ (3 pertanyaan)│   │ (AI + referensi + │   │ (AI + aturan     │   │ (template +  │   │ (ganti    │
 └───────────────┘   │  tren)            │   │  copywriting)    │   │  aset talent)│   │  pose, dll)│
                     └───────────────────┘   └──────────────────┘   └──────────────┘   └───────────┘
                               ▲                       ▲                    ▲
                               └──────────── KNOWLEDGE BASE ────────────────┘
                        (brand, pilar, angle, aturan copy, referensi, template, library talent)
```

---

## TAHAP 0 — Fondasi (tanpa koding, paling penting)

Isi semua ini dulu. Template isiannya ada di [`03-knowledge-base-template.md`](03-knowledge-base-template.md).

| # | Yang dibutuhkan | Contoh dari video | Bentuk file |
|---|-----------------|-------------------|-------------|
| 0.1 | **Profil brand/klien** — siapa, jualan apa, target audiens, tone of voice, kata yang boleh/dilarang | Hillir: jasa e-commerce/marketplace, audiens pemilik toko online | `knowledge/brands/<brand>.md` |
| 0.2 | **Pilar konten** — 3–5 tema besar | operasional toko, affiliate, iklan, event | di file brand |
| 0.3 | **Katalog angle** — "cara membahas" | Checklist & tips, Relatable, Tren & berita, Studi kasus, Bukti & di balik layar, Momentum | `knowledge/angles.md` |
| 0.4 | **Aturan copywriting** — rumus hook, panjang per slide, struktur carousel, CTA, gaya bahasa | Hook "Kamu kirim sampel ke 50 affiliate, yang posting cuma dua" | `knowledge/copywriting.md` |
| 0.5 | **Referensi pilihan** — ±8 konten terbaik (milik sendiri/kompetitor) beserta alasan kenapa bagus | "Diracik dari 8 referensi pilihan" | `knowledge/references/` |
| 0.6 | **Sumber tren** — berita industri, kalender momen (12.12, Harbolnas, Ramadan, akhir tahun) | "Ninja Xpress pamit", "Pemanasan 12.12" | `knowledge/calendar.md` + feed berita |
| 0.7 | **Standar desain** — font, warna, logo, grid, ukuran (1080×1350, 1080×1920), 5–10 layout slide | Ungu + putih, quote besar, angka besar, foto talent | template HTML/Figma/Canva |
| 0.8 | **Library talent** — foto orang (background dihapus) × banyak pose, diberi tag ekspresi | "Razan · pose 7 (skeptis, menunjuk)" | `assets/talents/<nama>/pose_XX.png` + `talents.json` |
| 0.9 | **Template motion** — 2–4 gaya animasi sesuai referensi | "Loop 4:5" | template Remotion / After Effects / Canva |

✅ **Selesai tahap ini kalau:** kamu bisa memberi semua file ini ke copywriter baru dan dia bisa bikin konten on-brand tanpa nanya.

---

## TAHAP 1 — Brief (input user)

Form 3 langkah, tanpa prompt bebas:
1. **Brand/klien mana?** (dropdown)
2. **Fokus apa?** — pilih pilar / momen / "bebas, ikut tren" (+ kolom catatan opsional)
3. **Berapa konten per format?** — Carousel, Single image, Story, Photo carousel TikTok, Motion, Motion static (maks 20)

Output: objek JSON brief, mis.
```json
{ "brand": "hillir", "focus": ["affiliate", "momen:12.12"], "counts": { "carousel": 2, "single_image": 1, "motion": 2 } }
```

---

## TAHAP 2 — Ide & Angle (AI langkah 1)

- Input: brief + profil brand + pilar + katalog angle + referensi + tren/kalender terbaru.
- AI menghasilkan **N ide** = judul + format + angle + ringkasan 1 kalimat.
- Aturan: variasikan angle (jangan semua "tips"), hindari topik yang sudah pernah dibuat (simpan riwayat), wajib sertakan sumber jika pakai data/berita.
- Output terstruktur (JSON schema) supaya bisa langsung tampil sebagai kartu.

## TAHAP 3 — Script / Copy (AI langkah 2, per ide)

- Input: 1 ide + aturan copywriting + contoh referensi untuk format itu.
- Output JSON per slide:
  - `hook`
  - `slides[]`: `layout` (dipilih dari daftar layout yang ada), `headline`, `highlight` (kata yang diwarnai), `body`, `stat` (opsional, + sumber), `talent_expression` (mis. "skeptis, menunjuk"), `motion_note` (untuk video)
  - `caption` + `hashtags`
- Validasi otomatis: panjang karakter per layout, tidak ada kata terlarang, data punya sumber.

## TAHAP 4 — Render desain

- **Pilih talent & pose:** cocokkan `talent_expression` dengan tag di `talents.json` (pencarian kemiripan sederhana / embedding). Kalau skor rendah → tandai "belum ada di library, dipakai yang terdekat" (persis seperti di video).
- **Isi template:** template HTML/CSS (atau Canva brand template) diisi teks + foto → di-render jadi PNG.
  - Opsi teknis yang disarankan: **HTML + Playwright/Satori → PNG** (gratis, fleksibel), atau **Canva Brand Template autofill** kalau tim sudah di Canva.
- **Motion:** template **Remotion** (React → MP4) dengan props dari script. Satu template = satu gaya animasi.

## TAHAP 5 — Review & kontrol (human-in-the-loop)

Tombol yang perlu ada per konten (semua tanpa memanggil ulang AI penulis, kecuali "Desain ulang"):
- **Ganti talent/pose** → render ulang saja
- **Acak layout** → pilih varian layout lain yang muat teksnya → render ulang
- **Desain ulang** → panggil ulang tahap 3 untuk ide itu
- **Edit teks manual** (inline)
- **Unduh** (ZIP slide PNG / MP4) + salin caption

## TAHAP 6 — (Opsional) Distribusi & belajar

- Kirim ke penjadwal (mis. Metricool / Buffer) sebagai **draft untuk di-approve**, bukan langsung posting.
- Tarik performa (reach, save, share) → simpan per angle/format → jadikan referensi baru di knowledge base. Ini yang bikin sistemnya makin pintar.

---

## Rekomendasi stack (bisa diganti)

| Bagian | Pilihan sederhana | Catatan |
|--------|-------------------|---------|
| UI wizard & hasil | Next.js (React) | Satu repo dengan backend |
| AI penulis | Claude API (structured output / JSON) | Prompt disimpan di repo, bukan diketik user |
| Knowledge base | File Markdown/JSON di repo → nanti pindah ke database | Mudah diedit & di-version |
| Render gambar | HTML template + Playwright → PNG | Kontrol penuh atas desain |
| Render motion | Remotion | Template animasi berbasis kode |
| Aset talent | Folder + `talents.json` (tag ekspresi) | Background dihapus dulu |
| Penyimpanan hasil | Lokal dulu → object storage nanti | |
| Jadwal posting | Metricool (sudah ada konektornya) | Fase akhir |

---

## Roadmap bertahap (saran)

| Fase | Isi | Hasil |
|------|-----|-------|
| **Fase 0** | Isi knowledge base 1 brand + 3 layout carousel + 10 foto pose | Fondasi |
| **Fase 1 (MVP)** | Script CLI: brief JSON → ide → script → PNG carousel | Bukti konsep, belum ada UI |
| **Fase 2** | UI wizard 3 langkah + grid hasil + unduh | Bisa dipakai tim |
| **Fase 3** | Library talent + ganti pose + acak layout + desain ulang | Seperti di video |
| **Fase 4** | Single image, story, TikTok photo carousel | Format lengkap |
| **Fase 5** | Motion (Remotion) | Video |
| **Fase 6** | Multi-brand, riwayat topik, tren otomatis, kirim ke penjadwal, loop analitik | Skala agency |

---

## Checklist "aku butuh apa saja"

**Konten & brand (dari kamu/tim):**
- [ ] Profil tiap brand/klien + tone of voice
- [ ] Pilar konten & daftar angle
- [ ] Aturan copywriting (bisa dibantu disusun dari konten terbaik yang sudah ada)
- [ ] 8–10 referensi konten terbaik + alasannya
- [ ] Kalender momen & sumber berita industri
- [ ] Brand kit: logo, font, warna
- [ ] 5–10 layout slide yang disetujui
- [ ] Foto talent: tiap orang 10–20 pose dengan ekspresi berbeda (background polos)
- [ ] Referensi gaya motion

**Teknis:**
- [ ] API key AI (mis. Anthropic)
- [ ] Tempat menjalankan aplikasi (lokal dulu; hosting nanti — **belum di-deploy**)
- [ ] (Nanti) akun penjadwal sosmed

**Proses:**
- [ ] Siapa yang review & approve sebelum posting
- [ ] Cara mengukur sukses: waktu produksi per konten, jumlah revisi, performa post
