# 03 — Template Knowledge Base (isi ini dulu)

Salin bagian yang relevan ke folder `knowledge/` saat mulai membangun. Ini "otak" yang di video disebut *back-end yang tertanam banyak knowledge*.

---

## A. Profil Brand — `knowledge/brands/<brand>.md`

```markdown
# <Nama Brand>
- Bidang usaha:
- Produk/jasa utama:
- Target audiens (siapa, umur, masalah utamanya):
- Janji/positioning (1 kalimat):
- Tone of voice (3 kata, mis. santai, tajam, data-driven):
- Sapaan ke audiens (kamu / kalian / Kak):
- Kata/topik yang WAJIB dihindari:
- Istilah khas brand:
- CTA standar (mis. "Ngobrol dulu sama Hillir"):
- Pilar konten:
  1. <pilar> — contoh topik:
  2.
  3.
- Talent yang boleh dipakai:
```

## B. Katalog Angle — `knowledge/angles.md`

| Angle | Tujuan | Pola judul | Format cocok |
|-------|--------|-----------|--------------|
| Checklist & tips | Disimpan (save) | "N hal yang harus … sebelum …" | Carousel |
| Relatable | Dibagikan (share) | "X itu kayak Y: …" | Carousel, single |
| Tren & berita | Relevansi | "<Berita>, kamu punya …?" | Single image |
| Studi kasus | Kepercayaan | "Klien X berhenti …, ini yang menggantikannya" | Single, carousel |
| Bukti & di balik layar | Kredibilitas | "Yang kami cek sebelum …" | Motion |
| Momentum | Timing | "<Momen>: hitung dulu sebelum …" | Motion, story |
| *(tambah sendiri)* | | | |

## C. Aturan Copywriting — `knowledge/copywriting.md`

```markdown
## Hook (slide 1)
- Maks 12 kata. Mulai dari situasi/masalah konkret audiens, bukan dari brand.
- Rumus yang dipakai: [angka mengejutkan] / [analogi] / [pertanyaan menohok] / [kesalahan umum]
- Contoh bagus: "Kamu kirim sampel ke 50 affiliate, yang posting cuma dua."

## Struktur carousel (5–7 slide)
1. Hook  2. Validasi masalah / data  3–5. Isi (1 ide per slide)  6. Ringkasan  7. CTA

## Batas karakter per layout
- Headline: maks 60 karakter · Body: maks 140 karakter · Angka besar: maks 5 karakter

## Data & klaim
- Setiap angka WAJIB ada sumber + bulan/tahun. Tidak boleh mengarang data.

## Caption
- 3 baris pertama = ulang hook dengan kata lain · 1 CTA · 3–5 hashtag dari daftar brand
```

## D. Referensi — `knowledge/references/<nn>-<judul>.md`

```markdown
- Link / screenshot:
- Format & angle:
- Kenapa bagus (hook, visual, struktur):
- Performa (kalau ada):
- Yang boleh ditiru / yang tidak:
```

## E. Kalender & Tren — `knowledge/calendar.md`

| Tanggal | Momen | Relevan untuk brand? | Ide angle |
|---------|-------|----------------------|-----------|
| 12 Des | 12.12 | Ya | Momentum, Bukti |
| | | | |

Sumber berita industri yang dipantau: *(daftar situs/akun)*

## F. Standar Desain — `templates/README.md`

- Ukuran: Feed 1080×1350 (4:5), Story/Reels 1080×1920 (9:16)
- Font judul / body:
- Warna utama / aksen / latar:
- Posisi logo & nomor slide:
- Daftar layout (beri nama tetap, AI hanya boleh memilih dari sini):
  - `cover-talent` — hook besar + foto talent
  - `big-stat` — angka besar + keterangan + sumber
  - `quote` — kutipan besar dengan tanda petik
  - `list` — 3–4 poin
  - `cta` — penutup + ajakan

## G. Library Talent — `assets/talents/talents.json`

```json
[
  { "id": "razan_07", "talent": "Razan", "file": "razan/pose_07.png",
    "expression": ["skeptis", "menunjuk"], "mood": "menantang", "framing": "half-body" },
  { "id": "fadhiel_08", "talent": "Fadhiel", "variant": "topi", "file": "fadhiel/pose_08.png",
    "expression": ["kaget", "tangan di kepala"], "mood": "panik", "framing": "half-body" }
]
```

Tips foto: background polos (mudah dihapus), cahaya rata, minimal 10 ekspresi per orang — senang, kaget, skeptis, menunjuk, berpikir, kecewa, tepuk jidat, jempol, menjelaskan, serius.
