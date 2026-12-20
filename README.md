# SNS-Content-Creation
Tools Konten Agency: dari brief ke desain siap posting

Status: **prototipe dengan AI** — ide & script ditulis AI (Claude, atau Workers AI gratis) dari arahan tim, desain dari template slide.
Versi online: https://sns-content-creation.vercel.app (AI dikunci kata sandi tim).

## Mengubah tampilan atau brand
Semua isi aplikasi ada di repo ini. Alurnya:
1. Ubah file (atau minta Claude Code mengubahnya), lalu push ke branch kerja → Vercel membuat **link preview**.
2. Cek di link preview.
3. Gabungkan ke `main` → https://sns-content-creation.vercel.app ikut berubah dalam ±1 menit.

Aturan menulis ada di `knowledge/*.md`, tampilan & template desain di `public/index.html`. Data brand diatur lewat **Brand Kit** di halaman (lihat di bawah), bukan file di repo.

## Brand Kit (banyak brand)
Di Langkah 1 ada baris **Brand**: pilih brand yang sudah ada, **+ Brand baru**, atau **Tanpa brand**.
- Isi: nama, handle, bidang/produk, target audiens, gaya bahasa, kata/klaim yang dilarang, hashtag wajib, CTA standar, logo, 3 warna (latar, teks, aksen), dan font judul. Pratinjau cover & slide berubah langsung.
- **Logo** (PNG/JPG/WebP/SVG, maks 3 MB) dikecilkan ke 320px di browser, lalu warna dominannya diambil jadi pilihan palet (aksen otomatis ikut logo kalau belum diubah). Logo tampil di pojok setiap slide dan ikut ke PNG.
- Profil teks (tanpa logo) dikirim ke AI sebagai `brand` di `/api/ideas` & `/api/script`, dibersihkan server oleh `inlineBrand` (`src/core.js`). Warna & font dipakai desain; hasil lama menyimpan salinan brand-nya sendiri.
- Disimpan di **browser ini** (localStorage), tidak di server. Untuk berbagi ke tim/perangkat lain: **Ekspor semua (.json)** lalu **Impor** di perangkat lain.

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
Tanpa AI (file dibuka langsung, kredensial belum ada, atau belum memasukkan kata sandi) konten tidak bisa diracik; halaman awal menunjukkan statusnya.

## Versi online (Cloudflare Worker)
`worker.js` menjalankan aplikasi yang sama di Cloudflare. Logikanya sama dengan server lokal (`src/core.js`).

- Isi `public/` dan `knowledge/` dikemas ke dalam Worker saat deploy. Setelah mengedit brand atau aturan, jalankan deploy ulang supaya versi online ikut berubah.
- Penulis teks, urut prioritas:
  1. **Claude**, kalau secret `ANTHROPIC_API_KEY` diatur (berbayar, kualitas terbaik).
  2. **Workers AI** (Gemma 4 26B) lewat binding `AI` di `wrangler.toml`. Gratis dengan kuota 10.000 neuron/hari (reset 07.00 WIB), cukup untuk sekitar 70 konten lengkap (teks + gambar) per hari. Bahasa Indonesianya di bawah Claude.
  3. Kalau AI gagal untuk satu konten (mis. kuota habis), kartunya diisi **draf darurat** dari arahan dan bisa ditulis ulang AI nanti.
- Secret (dashboard Cloudflare: Workers & Pages → sns-content-studio → Settings → Variables and Secrets):
  - `APP_PASSWORD` (wajib untuk AI): kata sandi tim, supaya kuota/kredit AI tidak dipakai orang lain. Tanpa ini AI dikunci.
  - `ANTHROPIC_API_KEY` (opsional): API key Claude dari console.anthropic.com.
- Deploy: `npm run deploy` (butuh `CLOUDFLARE_API_TOKEN` atau `npx wrangler login`).

## Versi online (Vercel)
Alternatif kalau domain `workers.dev` diblokir provider internet. `api/index.js` memakai logika yang sama (`src/core.js`, `src/gate.js`); halaman disajikan dari `public/` (lihat `vercel.json`).

Environment Variables di Vercel (Project → Settings → Environment Variables):
- `APP_PASSWORD` (wajib untuk AI): kata sandi tim.
- `CLOUDFLARE_ACCOUNT_ID` dan `CLOUDFLARE_API_TOKEN`: untuk Workers AI gratis di akun Cloudflare. Token dibuat di Cloudflare → My Profile → API Tokens → template "Workers AI".
- `GROQ_API_KEY` (disarankan): penulis teks utama gratis lewat [Groq](https://console.groq.com) (free tier tanpa kartu kredit). Kalau diisi, ide & script ditulis Groq dulu; Workers AI jadi cadangan teks (dan tetap dipakai untuk membaca gambar referensi). `GROQ_MODEL` opsional, bawaan `openai/gpt-oss-120b`.
- `GEMINI_API_KEY` (opsional): penulis teks pertama lewat Gemini di [Google AI Studio](https://aistudio.google.com/apikey). Urutannya Gemini → Groq → Workers AI. Kuota gratis Gemini kecil, jadi begitu kena batas (429) aplikasi langsung pindah ke Groq dan mencoba Gemini lagi sekitar 1 menit kemudian. `GEMINI_MODEL` opsional, bawaan `gemini-flash-latest` (alias Flash terbaru). Catatan: di paket gratis, Google boleh memakai prompt untuk memperbaiki produknya.
- `ANTHROPIC_API_KEY` (opsional): kalau diisi, Claude yang dipakai.

Project Vercel tersambung ke repo GitHub: push ke `main` = production, push ke branch lain = link preview.

### Hemat kuota Workers AI (10.000 neuron/hari)
Pemakaian 17 Des 2026 (±11.400 neuron): gambar FLUX schnell ±66%, klein ±18%, teks Gemma ±16%. Penghematan yang dipasang:
- Visual selalu dibuat di browser (cover tipografi + ikon bergaya), jadi 0 neuron untuk gambar. Mode foto AI sudah dihapus dari halaman.
- Teks ditulis Groq lebih dulu kalau `GROQ_API_KEY` ada, jadi kuota Workers AI tidak terpakai untuk teks selama Groq jalan.
- Tahap ide memakai system prompt ringkas (katalog angle saja, ±830 token, sebelumnya ±2.100) dan `max_tokens` sesuai jumlah ide.
- `knowledge/copywriting.md` dipadatkan (aturan sama, ±40% lebih pendek); aturan gaya bahasa tidak diulang di prompt.
- Tulis ulang otomatis hanya kalau hasil sama sekali tidak menyebut arahan / lebih dari separuh ide melenceng.
- Cadangan FLUX schnell memakai 4 step (sebelumnya 6; 9,6 neuron per step).
Perkiraan satu carousel: ±175 neuron (sebelumnya ±350-400 dengan semua gambar AI), jadi ±55 carousel/hari.

### Rate limit & retry

- **Server** (`src/retry.js`, dipasang otomatis di `createApp`): panggilan Workers AI yang gagal sementara (rate limit per menit, kapasitas penuh `3040`, 5xx, timeout, koneksi putus) diulang maksimal 3x dengan exponential backoff + jitter (±0,7 → 1,4 → 2,8 detik, maks 8 detik, ikut header `Retry-After`), dengan batas total 25 detik per panggilan. Gambar multipart (FLUX.2) di-buffer supaya bisa dikirim ulang.
- **Tidak diulang**: kuota harian habis (`4006`/`3036`), filter keamanan (NSFW), dan error input. Setelah kuota habis, panggilan berikutnya langsung ditolak selama 60 detik tanpa menghubungi Cloudflare.
- **Browser** (`api()` di `public/index.html`): koneksi putus / 503 diulang maks 2x; 502/504 tidak diulang (server sudah mengulang, supaya kuota tidak terpakai dua kali). Kuota habis → panggilan AI berikutnya di halaman itu langsung gagal selama 60 detik, jadi satu batch tidak menunggu puluhan request gagal.

## Cara kerjanya
1. **Brief** (2 langkah): **arahan konten** (wajib, satu-satunya sumber isi: tema, pesan, fakta, promo, suasana), **gambar referensi** (opsional, maks 3) dan **gaya gambar** (Tanpa gaya / Ikuti referensi, Cinematic, Creative, Dynamic, Fashion, Portrait, Stock Photo, Vibrant), lalu jumlah per format (Carousel, Single image, Story, Motion, Motion Static). Knowledge brand (topik/pilar) tidak dipakai AI lagi.
2. **Ide** (1 panggilan AI): Claude membuat judul + angle + ringkasan untuk semua slot sekaligus, supaya topiknya bervariasi.
3. **Script** (1 panggilan AI per konten, 3 berjalan bersamaan): hook, teks per slide, caption & hashtag, dan deskripsi gambar cover. Standar menulisnya adalah **SOP copywriting** versi ringkas (`knowledge/sop-copywriting.md`, ±1.800 token, ditaruh paling depan di prompt sistem; versi lengkapnya untuk acuan tim di `docs/sop-copywriting-lengkap.md`): insight manusia yang spesifik, gaya menyesuaikan brand, tanpa klise, struktur & CTA tidak seragam, tanpa klaim karangan. Batas teknis (panjang teks, data, role slide) ada di `knowledge/copywriting.md`. Hook konten lain di racikan yang sama ikut dikirim supaya pembukanya tidak mirip. Tahap ide memakai ringkasan SOP (hemat token). Semuanya mengikuti arahan konten; kalau kata kunci khas arahan sama sekali tidak muncul di hasil, AI diminta menulis ulang sekali.
4. **Gambar** (Workers AI FLUX.2 klein 4B, gratis, ±75-95 neuron per gambar): ukuran mengikuti format, 4:5 (768×960) untuk feed dan 9:16 (720×1280) untuk story. Prompt disusun per gambar oleh AI teks dengan system prompt "prompt engineer" (`IMAGE_PROMPT_SYSTEM` di `src/core.js`): kalimat naratif bahasa Inggris 90-150 kata yang mencakup subjek & aksi, lingkungan, komposisi & kamera, cahaya & suasana, serta medium/gaya, tanpa buzzword seperti "8k" atau "masterpiece" (sisa buzzword dibuang di kode), ±4 neuron dan tiap konten mendapat shot berbeda (close-up, wide, flat lay, low angle, makro, dst.) supaya tidak monoton. Tanpa tulisan dan tanpa kartun. Setiap gambar adalah permintaan baru tanpa riwayat. Kalau klein gagal (bukan karena kuota/filter), dipakai cadangan FLUX schnell (1:1). Kalau filter keamanan model menolak prompt, halaman menampilkan pesannya.
   - **Gambar referensi (maks 3)**: dibaca sekaligus oleh model vision Gemma 4 (`/api/describe`, ±4 neuron per gambar) menjadi prompt gaya (bisa diedit) dan **spec desain teks**: jenis font, huruf besar/biasa, tebal, posisi teks (atas/tengah/bawah), perataan, warna teks/aksen/latar, overlay, dan layout. Sampai 3 gambar (diperkecil ≤448px) juga dikirim langsung ke FLUX.2 klein supaya gaya foto, warna, dan mood hasilnya sama dengan referensi. Dengan referensi, pilihan gaya bawaan berubah jadi "Ikuti referensi"; kalau tim tetap memilih gaya lain, gaya itu yang dipakai dan referensi menyumbang warna & mood.
5. **Desain**: teks & gambar dimasukkan ke slide HTML yang desainnya dinamis: font (Playfair Display, DM Serif Display, Plus Jakarta Sans, Oswald, Caveat, Space Mono, Fredoka; semua OFL, di `public/fonts/`), posisi & perataan teks, dan warna diambil dari spec referensi (tanpa referensi: preset sesuai gaya gambar, diacak per konten). Foto cover hanya dipakai di slide pertama. Untuk slide lain, AI menilai visual yang paling mewakili isinya (`visual` di script): **foto baru** (maks 1, layout split/berbingkai), **ikon 3D** atau **ilustrasi** (persegi 512px, ±26 neuron, warnanya mengikuti desain slide), atau **tanpa visual**: slide tipografi dengan huruf besar, highlight marker di frasa terpenting, dan warna latar berselang. Maks 3 visual tambahan per konten supaya hemat kuota; visual yang gagal dibuat otomatis jadi slide tipografi. Tombol **Ganti visual slide (AI)** membuat ulang visualnya. Di detail konten ada tombol **Acak layout** dan **Ganti font**.
6. **Pengaman di kode** (`polishScript` di `src/core.js`): angka di slide stat harus tertulis di arahan konten (kalau tidak, slide diubah jadi poin biasa), sumber hanya yang tertulis di arahan, highlight harus potongan persis dari headline, hashtag wajib brand selalu ikut.
7. **Review**: edit teks langsung (preview ikut berubah), ganti gambar (AI), acak layout, tulis ulang (AI), unduh PNG, salin caption (satu atau semua sekaligus).

**Mode Simple & Advance** (dropdown di sebelah tombol Racik, juga di Langkah 1; tersimpan di browser):
- **Simple**: Groq menulis (cadangan Workers AI), semua visual dibuat di browser: cover tipografi + ikon bergaya. Tanpa kuota gambar.
- **Advance**: sama, ditambah **foto cover dari Workers AI** (FLUX, `/api/image`, ±1 foto per konten, kuota gratis ±100 foto/hari) yang dipasang di 6 template "Foto AI". Kalau foto gagal atau kuota habis, konten tetap jadi dengan cover tipografi (satu pemberitahuan per racikan). Di detail konten ada tombol **Buat foto AI / Foto AI baru**.
- **Gaya desain** (chip Cinematic, Fashion, Portrait, Creative, Dynamic, Vibrant, Stock) hanya muncul di Advance. Gaya menentukan arah seni cover generatif (`GEN_STYLE`): pemetaannya ada di bagian Studio visual di bawah. Palet ikut terkunci ke gaya, dan dalam satu racikan arah seni dirotasi supaya tidak kembar. Di Simple gaya diabaikan (arah seni acak dari semua).
- **Hemat token**: di Simple, prompt script tidak meminta `imagePrompt`/`visualPrompt` (tidak ada foto), jadi prompt ±1.300 karakter lebih pendek dan jawabannya juga lebih pendek. Di kedua mode, `knowledge/angles.md` tidak lagi ikut di prompt sistem; hanya baris angle milik konten itu yang disisipkan.

**Studio visual** (`coverHTML`, `fxIcon` di `public/index.html`):
- **Mesin komposisi generatif** (`genHTML`, default ±2/3 cover, juga mode Simple, tanpa API): cover tidak diambil dari template tetap tapi dirakit dari modul. Urutannya: **arah seni** (Editorial, Swiss, Bauhaus, Neo-brutal, Y2K, Zine/risograph, Memphis, Retro 70-an, Organik kalem, Tech, Mewah, Bold kinetik) → skema & palet warna → sistem tipografi (19 pasangan font) → grid (9 tata letak) → modul grafis (bentuk Bauhaus, cincin, lengkung, halftone, gelombang, sunburst, sunset, garis miring, kotak catur, konfeti Memphis, bintang krom, kertas sobek, foto AI dalam bentuk) → highlight kata kunci (warna, miring, stabilo, kotak, outline, coretan lingkaran, garis bawah) → aksen (crop mark, garis, stiker, panah, pita, label) → tekstur (grain, kertas, halftone, scanline, risograph).
  - Judul di-typeset dengan ukuran terukur (`measureText` canvas), jadi selalu pas di zonanya. Aksen jatuh tepat di kata kunci karena posisi tiap kata diketahui.
  - Resepnya disimpan di `item.gen` (seed + arah seni), jadi edit teks tidak mengubah gaya. Slide dalam ikut skema warna & font cover.
  - **10 arah seni tren** (modul khusus `genSpecial`, tanpa AI): **Teks ekstrem** (huruf Anton/Bebas ditarik memenuhi kanvas + ledakan runcing), **Stiker** (paket stiker tiket/ledakan/gelombang/smiley berisi kata dari konten), **Blok warna** (3 bidang warna, huruf raksasa terpotong, cahaya blur di kata kunci), **Pola geometris** (pita pola setengah lingkaran/catur/gelombang + kartu judul), **Gradasi blur** (gradasi berlapis + grain + baris spesifikasi kecil; warna teks dipilih yang terbaca di semua warna gradasi), **Retro tebal** (Bagel Fat One/Shrikhand, satu huruf kecil menyelip per baris), **Surveillance** (kotak deteksi, label TARGET %, REC/timecode; foto AI jadi latar hitam-putih kalau ada), **Kolase** (judul ala potongan majalah, kertas sobek, selotip, halftone; foto AI bertepi sobek kalau ada), **Blueprint** (grid teknik, garis ukur, gambar ikon dengan label penunjuk, tabel judul), **Coretan tangan** (makhluk blob, bunga, bintang, spiral dengan efek krayon). Font baru (OFL): Anton, Bagel Fat One, Shrikhand, Gloock.
  - Pemetaan gaya Advance: Cinematic → Mewah/Editorial/Bold/Gradasi blur/Blok warna, Fashion → Editorial/Mewah/Blok warna/Kolase/Teks ekstrem, Portrait → Organik/Editorial/Mewah/Gradasi blur, Creative → Zine/Kolase/Coretan tangan/Stiker/Memphis, Dynamic → Bold/Teks ekstrem/Surveillance/Neo-brutal/Tech, Vibrant → Memphis/Pola geometris/Retro tebal/Stiker/Y2K, Stock → Swiss/Organik/Tech/Blueprint.
  - Dengan Brand Kit/referensi, warna brand dikunci; tanpa itu, tiap arah seni boleh memakai palet khasnya sendiri.
  - Di detail konten: dropdown **Arah seni** dan tombol **✦ Komposisi baru** (rakitan lain dengan arah yang sama).
  - 9:16 (Story): grafis mengisi sisa ruang yang ditinggalkan teks dan boleh masuk zona aman atas/bawah (teks tetap di dalam). Teks pendukung (body) slide single/story ikut tampil di bawah judul.
- **50 template cover kurasi** dalam 6 keluarga (dipakai ±1/3 waktu, atau dipilih manual): Editorial (Majalah, Swiss grid, Minimalis, Koran, Kutipan, Bingkai klasik, Kolom vertikal, Stabilo), Bold (Kata raksasa, Gema, Angka besar, Pita berjalan, Garis tepi, Diagonal, Brutalis, Pita garis, Versus, Guntingan huruf), Playful (Stiker, Tumpukan kartu, Balon kata, Lencana, Perangko, Polaroid, Teks melingkar, Grid kotak, Catatan), Retro (Retro 70-an, Piksel 8-bit, Papan neon, Tiket, Struk, Blueprint, Bauhaus, Lengkung, Sorot 3D), Sosmed & UI (Obrolan, Jendela, Pencarian, Notifikasi, Postingan, Kalender, Checklist, Gradasi kaca), dan Foto AI (Foto penuh, berbingkai, atas, duotone, sampul majalah, bulat; hanya mode Advance). Template bergiliran supaya satu batch tidak kembar; di detail konten bisa dipilih langsung dari dropdown **Gaya cover**.
- **13 efek ikon** (dropdown **Efek ikon**, atau otomatis per template): 3D, Stiker, Kaca, Risograph, Neon, Clay, Gradasi, Garis, Neumorph, Piksel, Glitch, Kertas berlapis, Lencana. Ikon duotone [Phosphor](https://phosphoricons.com) (MIT, 1.434 ikon, `public/icons/phosphor.json`) dirender ulang dua warna sesuai palet.
- **16 font** (dropdown **Font**, semua di `public/fonts/`, OFL kecuali Permanent Marker Apache 2.0): Playfair Display, DM Serif Display, Instrument Serif, Fraunces, Plus Jakarta Sans, Space Grotesk, Oswald, Bebas Neue, Archivo Black, Unbounded, Syne, Righteous, Caveat, Permanent Marker, Space Mono, Fredoka.
- **12 animasi** (dropdown **Animasi**): Naik, Pudar, Zoom, Geser, Blur, Balik 3D, Pop, Sapu, Pantul, Miring, Jatuh, Ketik. Dipakai animasi elemen format Motion, dan **▶ Putar transisi** memutar semua slide bergantian dengan transisi itu (untuk semua format).
- Semua ikut terekspor ke PNG (font yang dipakai template disematkan otomatis).

**Tampilan aplikasi**: tema gelap dengan latar statis (`public/bg/bg.jpg`, gradasi biru–hijau limau) plus grain halus dan vignette, tanpa animasi latar supaya ringan (60 fps). Judul memakai font Unbounded, putih polos dengan animasi masuk singkat. Di halaman awal ada kolom arahan dengan tepi bercahaya yang berputar dan tombol format (Carousel, Single, Story 9:16, Motion, Motion Static), sehingga bisa langsung **Racik** ke Langkah 1 dengan arahan dan format sudah terisi. Kalau AI gagal atau kuota habis, arahan dipecah jadi draf per slide yang bisa ditulis ulang nanti. Animasi dimatikan otomatis kalau perangkat meminta "kurangi gerakan".

Hasil racikan terakhir disimpan di browser, jadi kalau halaman tertutup atau dimuat ulang bisa dibuka lagi lewat tombol **Buka hasil terakhir**.

| File | Isi |
|------|-----|
| `src/core.js` | Logika inti: prompt, panggilan ke Claude (`claude-opus-5-5`) atau Workers AI, validasi brand, pengaman hasil AI |
| `src/gate.js` | Kunci kata sandi untuk `/api/*` (dipakai Vercel & Cloudflare) |
| `server.js` | Server lokal (127.0.0.1) |
| `api/index.js`, `vercel.json` | Versi Vercel |
| `worker.js`, `wrangler.toml` | Versi Cloudflare Worker |
| `test/` | Tes otomatis (`npm test`), tanpa memanggil AI sungguhan |
| `knowledge/brands/*.json` | Data brand (opsional, tidak dipakai halaman). Cara mengisi: [`knowledge/brands/README.md`](knowledge/brands/README.md) |
| `knowledge/*.md` | SOP copywriting (standar utama), aturan teknis konten & katalog angle yang dibaca AI tiap permintaan |
| `public/index.html` | UI wizard (arahan → jumlah konten → hasil) dan template desain slide |

Semua file di `knowledge/` dibaca ulang setiap permintaan, jadi bisa diedit tanpa restart server.

### Engine desain v2 + QC otomatis (mode Simple, tanpa AI)

- **Tipografi terukur**: ukuran & posisi dihitung dari metrik glyph asli (`actualBoundingBox*` canvas), font ditunggu sampai siap, huruf tidak pernah ditarik/dipadatkan. Pemenggalan baris seimbang (DP) per *kelompok makna* (konteks · penekanan · pendukung), tanpa yatim satu kata. Rata optik memakai side-bearing glyph.
- **Hierarki**: frasa kunci jadi fokus, sisanya lapis kedua/pendukung; ukuran maksimum menyesuaikan jumlah kata. Susunan rata kiri-kanan yang membuat teks pendukung terlalu kecil otomatis diganti susunan bertingkat.
- **Registri tata letak**: setiap teks & dekorasi terdaftar sebagai kotak; margin 84 px (1080 lebar), jarak dekorasi ≥24 px, zona grafis dipangkas agar tidak menabrak teks, meta, atau "Geser".
- **QC sebelum ditampilkan** (`genQC`): cek overflow, margin, tabrakan teks/dekorasi, font gagal muat, dan **kontras di posisi teks sebenarnya** (latar dirender tanpa teks lalu diambil sampelnya; target 3:1 judul besar, 4.5:1 teks kecil). Perbaikan otomatis maksimal 3x (warna digeser ke terang/gelap, scrim lembut untuk judul, alas *chip* untuk teks kecil, skala, buang dekorasi, mode aman); bila tetap gagal dipilih komposisi alternatif yang serasi. Hasil QC tercatat di `item.genInfo.qc` dan tampil di catatan detail.
- Arah seni **Minimal premium** (`minimal`): Inter Tight tipis dengan tracking rapat, satu warna aksen untuk frasa kunci, garis kepala tipis, cahaya blur lembut, kartu kaca (buram disimulasikan di SVG agar ikut ter-ekspor PNG), pita tebal berkelok, label pill sans kecil.
- Huruf kecil-terangkat gaya 70-an dimatikan (terbaca seperti salah ketik di teks Indonesia).

### Slide dalam tanpa ikon & penulisan per format
- Slide 2 dst. tidak lagi memakai ikon clip-art. Polanya mengikuti referensi: pill label ("Langkah 01", "Ringkasnya"), meta "02 / 05" dengan garis tipis, angka besar untuk stat, baris bernomor untuk list, tombol pill di slide terakhir, cahaya blur atau angka outline besar, kadang kartu kaca atau satu objek 3D abstrak (bola, cincin, kapsul, bintang kaca) yang digambar di browser.
- Maksimal kira-kira 3 keluarga font per konten: font judul cover, Inter Tight untuk isi, mono untuk label kecil.
- Font judul dimuat dulu sebelum diukur, supaya baris judul tidak saling tumpuk.
- Penulisan (Groq): gaya berbeda untuk Carousel, Single image, Story, dan Motion; AI memilih satu dari 8 pola alur (slide terakhir tidak wajib CTA); slide pertama harus langsung menyebut inti permintaan; frasa klise dicek dan ditulis ulang sekali; tingkat penalaran "medium".
- Mode Advance: visual "icon" sekarang meminta satu objek 3D tunggal (mengkilap/kaca) di latar polos sesuai palet.

## Data brand lama (tidak dipakai halaman)
`knowledge/brands/*.json` masih dibaca API (`brandId` opsional di `/api/ideas` & `/api/script`), tapi halaman memakai Brand Kit (`brand` di body permintaan) atau brand netral.

## Dokumen
1. [Analisa video contoh](docs/01-analisa-video.md) — apa yang terjadi di video, transkrip, dan apa yang aku tangkap (+ pertanyaan konfirmasi)
2. [Blueprint step by step](docs/02-blueprint-step-by-step.md) — arsitektur, tahapan, stack, roadmap, checklist kebutuhan
3. [Template knowledge base](docs/03-knowledge-base-template.md) — "otak" yang harus diisi sebelum otomasi
