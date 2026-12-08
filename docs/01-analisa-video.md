# 01 — Analisa Video Contoh

> Sumber: video Instagram (90 detik, 720×1280, split-screen: talking head di atas, rekaman layar aplikasi di bawah).
> Transkrip direkonstruksi dari subtitle yang tertanam di video (bukan audio), jadi beberapa kata bisa sedikit meleset.

## 1. Transkrip (rekonstruksi)

> "Gimana cara kami merubah produksi konten sosmed yang tadinya berhari-hari jadi hanya kurang dari 10 menit — dalam satu program.
> Ini salah satu efisiensi yang kita testing sendiri di Hillir. Sebenarnya bukan karena pengen canggihnya, tapi harapannya kita bisa mangkas beberapa proses yang tadinya bisa berjam-jam, berhari-hari, jadi lebih cepat.
> Contohnya ini adalah **Hillir Super Content**, yang saya desain sendiri. Logikanya adalah: saya pengen bikin konten sosmed yang nggak usah banyak mikir, jadi tinggal klik.
> PR-nya adalah untuk **proses copywriting di belakangnya, knowledge-nya, pembahasannya, sampai desainnya itu harus saya standarisasi dulu**. Jadi bukan semata-mata lempar ke aplikasi atau bahkan mungkin lempar ke AI terus tau-tau jadi, nggak ya. **Jadi ada back-end yang tertanam banyak sekali knowledge yang memang saya sematkan sebagai referensi.**
> Saya coba bikin 2 carousel, ada motion, ada single image. Nah kalau teman-teman lihat di sini, ini mulai nge-process dia. Processing dulu, processing dulu, pun sampai design ya. Nah ini mulai kelihatan.
> Teman-teman, hasilnya nih sudah selesai. Ada beberapa desain yang dia akan nampilin berbagai macam carousel sesuai dengan standar desain yang saya setup.
> Kalau misalnya tim sosmed ngerasa kayaknya layout-nya kurang bagus — 'Mas, tinggal di-randomize aja.' Terus kayaknya fotonya Mas Razan kurang cocok, kita pengen pose yang kaget misalnya — coba kita pilih yang… nah, dia akan keganti sendiri. Ini sudah siap semua.
> Dan bahkan kita coba cek motion-nya: semuanya sudah motion sesuai dengan referensi yang kita pengenin.
> Kalau teman-teman pengen lebih efisien juga, coba ngobrol dulu sama Hillir, barangkali kita bisa speed up tim kamu."

## 2. Alur aplikasi yang terlihat di layar

| # | Layar | Detail yang terlihat |
|---|-------|----------------------|
| 1 | **Landing** | "Konten yang tajam, *tanpa harus jago prompt*." — "Jawab tiga pertanyaan. Sisanya kami racik." — tombol **Mulai** — "Diracik dari 8 referensi pilihan dan tren terbaru." |
| 2 | **Langkah 1 & 2** | Tidak diperlihatkan di video (di-skip saat editing). Dugaan: pilih brand/klien & tujuan/tema/pilar konten. |
| 3 | **Langkah 3 — "Mau bikin berapa konten?"** | Counter per format: Carousel (Feed IG), Single image (Feed IG), Story (IG), Photo carousel (TikTok), Motion (Feed IG), Motion Static (Feed IG). "Maksimal 20 sekali racik". Di demo: 2 carousel + 2 motion (+ single image) → "Total 4 script" lalu **Lanjut**. |
| 4 | **Proses** | Counter "0/6 … 2/6 — *Menulis & mendesain…*", progress bar, tombol **Hentikan**. Kartu muncul satu per satu: **judul + label format + label angle** dulu, lalu thumbnail desain menyusul. |
| 5 | **Hasil (grid)** | Tiap kartu: format · angle (mis. *Checklist & tips, Relatable, Tren & berita, Studi kasus, Bukti & di balik layar, Momentum*), judul, ringkasan, thumbnail. |
| 6 | **Detail konten (modal)** | Preview semua slide (scroll horizontal), dropdown **talent · pose** (mis. "Razan · pose 7", "Fadhiel (topi) · pose 8"), tombol **Acak layout**, **Desain ulang**, **Unduh 5 slide / Unduh 5 video**. Di bawahnya: catatan *"Ekspresi ideal: … Razan_7 (skeptis, menunjuk) paling dekat. Belum ada di library, dipakai yang terdekat"*, **Hook**, lalu script per slide (headline + body + arahan visual/motion, mis. "Loop 4:5 …"). |

Contoh judul yang dihasilkan (menunjukkan *knowledge* tentang klien/industri & tren):
- "Serah Terima Shift Admin: 4 Baris yang Harus Ada Sebelum Tim Pulang" (Carousel · Checklist & tips)
- "Affiliate Itu Kayak Calon Mertua: Kenalan Dulu, Baru Kirim Seserahan" (Carousel · Relatable) — ada data "+66% transaksi affiliate Tokopedia & TikTok Shop" lengkap dengan sumber
- "Ninja Xpress Pamit, Kamu Punya Berapa Cadangan Vendor?" (Single image · Tren & berita)
- "Klien Fashion Ini Berhenti Cek Iklan Jam 11 Malam…" (Single image · Studi kasus)
- "Pemanasan Toko Sebelum 12.12 …" (Motion · Bukti & di balik layar)
- "Event Offline Akhir Tahun: Hitung Dulu Sebelum Pesan Booth" (Motion · Momentum)

## 3. Apa yang aku tangkap (inti idenya)

1. **Ini bukan "prompt → AI → jadi".** Nilai utamanya ada di *back-end knowledge* yang distandarisasi dulu: cara nulis copy, pengetahuan brand/industri, angle pembahasan, dan standar desain. AI hanya "operator" yang bekerja di dalam pagar itu.
2. **User (tim sosmed) cuma jawab 3 pertanyaan.** Tidak perlu bisa prompting. Semua prompt tersembunyi di sistem.
3. **Pipeline 2 tahap: tulis dulu, baru desain.** Ide/judul + angle → script per slide (hook, body, arahan visual) → render ke template desain.
4. **Desain = template, bukan gambar AI bebas.** Hasilnya konsisten (font, warna ungu, logo, layout quote/angka besar/foto talent). AI memilih *layout* & mengisi teks; "Acak layout" hanya mengganti varian template.
5. **Library foto talent ber-tag.** Foto orang asli (Razan, Fadhiel) dengan banyak pose yang diberi label ekspresi. AI menulis "ekspresi ideal", lalu sistem mencari pose terdekat — dan jujur bilang kalau belum ada yang pas (sinyal untuk foto pose baru).
6. **Human-in-the-loop yang ringan.** Tim tinggal review: ganti pose, acak layout, desain ulang, lalu unduh. Tidak ada auto-posting di demo.
7. **Motion juga dari template.** Video pendek (loop 4:5) dirender dari template animasi sesuai referensi, bukan video AI generatif.
8. **Sumber ide = 8 referensi pilihan + tren terbaru.** Ada input riset (berita/tren, momen seperti 12.12, akhir tahun) yang dicampur dengan pilar konten brand.

## 4. Apakah sesuai dengan pikiranmu? — pertanyaan untuk dikonfirmasi

Silakan jawab/koreksi di bawah tiap poin:

- [ ] Kamu mau bikin tool seperti ini **untuk agency (banyak klien/brand)** atau untuk satu brand saja? *(README repo bilang "Tools Konten Agency", jadi aku asumsikan multi-klien.)*
- [ ] Output yang paling penting dulu: **carousel & single image** (paling gampang), atau langsung **motion/video** juga?
- [ ] Ada **talent/foto orang asli** yang mau dipakai, atau cukup ilustrasi/foto produk?
- [ ] Platform: Instagram saja, atau juga TikTok / LinkedIn?
- [ ] Hasil akhir cukup **diunduh** (seperti di video), atau mau sampai **dijadwalkan/auto-post** (mis. lewat Metricool)?
- [ ] Siapa yang pakai: kamu sendiri, atau tim yang tidak paham AI?
- [ ] Sudah punya **brand guideline / template desain** (Canva/Figma) atau perlu dibuat dulu?
