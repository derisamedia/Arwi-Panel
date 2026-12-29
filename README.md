# Arwi Panel v4 — All-in-One macOS Liquid Glass Suite

![Arwi Panel Preview](preview/image.png)

Ekstensi **all-in-one bergaya macOS Tahoe & Golden Gate (Liquid Glass)** untuk **GNOME Shell 51** yang menyatukan Global Menu, kustomisasi Top Panel & Control Center, tata letak ala macOS, serta widget-widget panel penting ke dalam **satu ekstensi modular** dengan antarmuka pengaturan **GTK4 / Libadwaita (`prefs.js`)**.

Dirancang untuk menggantikan tumpukan ekstensi terpisah (seperti *Open Bar*, *Kiwi*, *Frippery Move Clock*, *Freon*, dan *Clipboard Indicator*) agar lebih stabil, tidak saling bentrok, dan mudah diatur dari satu tempat.

## Fitur Utama

### 1. Mesin Tema Liquid Glass (macOS Tahoe & Golden Gate)
- **Preset Visual**: *Adaptive* (otomatis mengikuti mode gelap/terang GNOME antara Tahoe Dark & Golden Gate Light), *Tahoe Dark*, *Golden Gate Light*, *Full Transparent*, *Frosted Glass*, dan *Custom Tint*.
- **Top Panel Styling**: atur tinggi panel (`24–48px`), bentuk (*Full-Width*, *Floating Glass Bar*, *Floating Glass Islands*), margin, border radius, ukuran font & ikon, padding tombol, serta **Dynamic Panel Opacity** saat ada jendela maximized.
- **Popup Menu & Control Center Liquid Glass**: dropdown menu, kalender, dan Quick Settings bergaya kapsul kaca transparan dengan *specular border highlight* (Liquid Rim), slider Display/Sound bersih, dan pilihan warna aksen (*macOS Liquid Blue*, sistem GNOME, atau kustom).
- **Backdrop Blur Opsional**: toggle `Shell.BlurEffect` terpisah dengan kontrol radius (default nonaktif demi kestabilan maksimal di semua GPU).

### 2. Tata Letak Panel ala macOS
- **System Logo Menu (kiri atas)**: menampilkan ringkasan sistem (OS, CPU, RAM) serta akses cepat ke *About This System*, *System Settings*, *App Store*, *Arwi Panel Preferences*, *Force Quit / System Monitor*, *Sleep*, *Restart*, *Shut Down*, *Lock Screen*, dan *Log Out*.
- **Sembunyikan tombol Activities** secara bersih.
- **Pindah Jam ke Kanan + Format macOS**: memindahkan jam/kalender ke ujung paling kanan (atau tengah/kiri) dengan format ala macOS (`Sat Jun 13  7:10 PM`, 24-jam, detik, atau `strftime` kustom).
- **Ikon Control Center macOS** & **Indikator Baterai Kapsul** bergaya Golden Gate.

### 3. Global Menu 3-Lapis
- **Canonical DBusMenu** (`com.canonical.AppMenu.Registrar` + `com.canonical.dbusmenu`) untuk Electron/VS Code, Qt, LibreOffice, dll.
- **GTK Native Menubar & `org.gtk.Actions`** untuk aplikasi GNOME/GTK.
- **Profil Adaptif Per-Aplikasi** untuk aplikasi Wayland/GTK4/browser yang tidak mengekspor menubar.

### 4. Widget Panel Terintegrasi
- **Sensor Suhu Hardware** (pengganti *Freon*): membaca langsung dari `/sys/class/hwmon` & `/sys/class/thermal` tanpa proses eksternal, otomatis memilih CPU Package, bisa pilih sensor manual & ganti `°C`/`°F` dari dropdown.
- **Spotlight Search Button**: ikon pencarian di kanan top bar untuk langsung membuka GNOME Search Overview.
- **Clipboard History** (pengganti *Clipboard Indicator*): riwayat salinan teks native Wayland/X11 lengkap dengan pencarian cepat, pause recording, dan clear history.
- **Media Now Playing (Opsional)**: kontrol MPRIS (*Previous*, *Play/Pause*, *Next*) langsung dari panel.

### 5. Arsitektur Modular Anti-Crash
Setiap modul dikelola oleh `ModuleManager` dengan isolasi `try/catch` dan lifecycle `enable()`/`disable()` penuh. Jika sebuah fitur dimatikan atau menemui kendala, seluruh elemen dikembalikan ke kondisi semula tanpa membuat GNOME Shell crash.

## Struktur Proyek
- `extension.js` — titik masuk ekstensi & registrasi modul
- `prefs.js` — jendela Pengaturan GTK4/Libadwaita (5 tab)
- `schemas/org.gnome.shell.extensions.arwi-panel.gschema.xml` — skema GSettings
- `modules/moduleManager.js` — orkestrator modul terisolasi
- `modules/themeEngine.js` — generator CSS dinamis Liquid Glass
- `modules/panelLayout.js` — System Logo Menu, Hide Activities, Clock Move & Format, Control Center Icon
- `modules/tempWidget.js` — widget sensor suhu sysfs
- `modules/searchWidget.js` — widget tombol Spotlight Search
- `modules/clipboardWidget.js` — widget riwayat clipboard
- `modules/mediaWidget.js` — widget media MPRIS
- `menuBar.js`, `dbusRegistrar.js`, `dbusMenuClient.js`, `gtkMenuClient.js`, `appProfiles.js`, `fallbackMenu.js` — mesin Global Menu 3-lapis
- `assets/` — ikon simbolik SVG (`arwi-logo-symbolic.svg`, `control-center-symbolic.svg`)
- `stylesheet.css` — gaya dasar statis elemen Arwi Panel

## Instalasi dari Source

1. Kloning repositori ini:

```bash
git clone https://github.com/derisamedia/Arwi-Panel.git
cd Arwi-Panel
```

2. Kemas dan pasang menggunakan `gnome-extensions`:

```bash
gnome-extensions pack . \
  --extra-source=appProfiles.js \
  --extra-source=dbusMenuClient.js \
  --extra-source=dbusRegistrar.js \
  --extra-source=fallbackMenu.js \
  --extra-source=gtkMenuClient.js \
  --extra-source=menuBar.js \
  --extra-source=modules \
  --extra-source=assets \
  --extra-source=LICENSE \
  --podir=po \
  --gettext-domain=arwi-panel \
  --schema=schemas/org.gnome.shell.extensions.arwi-panel.gschema.xml \
  --force

gnome-extensions install --force arwi-panel@arwiyah.shell-extension.zip
```

3. Logout lalu login ulang (di sesi Wayland agar modul ES baru termuat bersih), kemudian aktifkan ekstensi:

```bash
gnome-extensions enable arwi-panel@arwiyah
gnome-extensions prefs arwi-panel@arwiyah
```

> **Mode pengembangan (symlink)**: kompilasi skema (`glib-compile-schemas schemas/`) dan terjemahan (`msgfmt po/id.po -o locale/id/LC_MESSAGES/arwi-panel.mo`), lalu tautkan direktori ini ke `~/.local/share/gnome-shell/extensions/arwi-panel@arwiyah` (atau uji di sesi terisolasi: `dbus-run-session -- gnome-shell --devkit --wayland`).

## Lisensi

Dirilis di bawah lisensi [MIT](LICENSE) — Copyright (c) 2026 Siti Arwiyah, S.Kom.
