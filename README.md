<div align="center">

<h1><img src="src/assets/logo.svg" alt="GameVolt logo" height="56" align="absmiddle"> GameVolt</h1>

**Windows için oyun odaklı performans asistanı · A gaming-focused performance assistant for Windows**

[🇹🇷 Türkçe](#tr) · [🇬🇧 English](#en)

![GameVolt](docs/screenshots/overview-tr.png)

</div>

---

<a id="tr"></a>

# 🇹🇷 Türkçe

> Görseller, arayüzü tanıtmak için örnek verilerle hazırlanmıştır; oyun adları ve değerler uydurmadır.

## Özellikler

### 🚀 Performans Modları
Tek tıkla Windows güç planını değiştirir:

| Mod | Ne yapar |
|---|---|
| 🧠 **Smart Dynamic** | %99 maksimum CPU, dengeli günlük kullanım |
| 🚀 **Stable High** | Sabit yüksek performans |
| ❄️ **Thermal Saver** | Daha düşük ısı, daha uzun ömür |
| 🔋 **Battery Saver** | Pil ömrünü önceliklendirir (dizüstü bilgisayarlarda) |
| 🏆 **Esports Mode** | Windows'un Ultimate Performance planıyla azami performans |

GameVolt, güç planı listeni kirletmemek için yalnızca iki özel şema kullanır (`GameVolt Performance` ve `GameVolt Esports Mode`).

### 🤖 Autopilot
Bir oyun açıldığında seçtiğin performans moduna otomatik geçer, oyun kapanınca veya sistem boşa düşünce boşta modunu geri yükler. Hangi şemanın ne zaman uygulanacağı **Oyunlar** sekmesinden ayarlanır.

![Oyunlar](docs/screenshots/games-tr.png)

- Steam, Epic Games, Xbox ve Riot Games kütüphanelerini tarar; bulunan oyunlar takip listesine eklenir.
- Her oyuna özel mod seçebilir veya "Otomatik" ile genel şemayı kullanabilirsin.
- Listede olmayan oyunları klasör seçerek elle ekleyebilirsin.

### 📡 Canlı Telemetri
CPU, RAM, disk ve ağ kullanımını canlı grafiklerle, ayrıca disk ayrıntılarını, çalışma süresini ve en çok kaynak tüketen süreçleri gösterir.

![Telemetri](docs/screenshots/telemetry-tr.png)

### 🛠️ Servisler
Oyun sırasında gereksiz kaynak tüketen Windows arka plan servislerini gruplar halinde tek anahtarla aç/kapat:

SysMain (Superfetch) · Windows Search · Telemetri (DiagTrack) · Xbox servisleri · Teslimat Optimizasyonu · BITS · NVIDIA Telemetri

![Servisler](docs/screenshots/services-tr.png)

> Bu değişiklikler Windows servislerini etkiler ve **Yönetici izni** gerektirir.

### 🩺 Sistem Sağlığı
- **WHEA donanım hataları:** Windows Olay Günlüğü'ndeki son 10 WHEA kaydını listeler (kararsız CPU/RAM/PCIe için erken uyarı).
- **Sık tetiklenen görevler:** Saatlik veya daha sık çalışan zamanlanmış görevleri bulur ve tek tıkla devre dışı bırakır. Windows'un kendi sistem görevleri listelenmez.
- **Arka plan izleme:** Uygulama her 10 dakikada bir yeni WHEA hatası olup olmadığına ve NVIDIA telemetri servisinin yeniden başlayıp başlamadığına bakar; bulursa bildirim gösterir ve menüde uyarı rozeti çıkarır.

![Sistem Sağlığı](docs/screenshots/health-tr.png)

### 🎨 Tema, dil ve diğer
- 4 tema: Liquid, Cybercity, retro CRT terminal (monokrom), Volt Cyber
- Türkçe / İngilizce arayüz
- Windows ile birlikte başlatma, kapatınca sistem tepsisine küçülme
- Sistem tepsisi menüsünden hızlı mod değişimi
- RAM önbelleğini (standby listesi) tek tıkla temizleme

![Cybercity teması](docs/screenshots/theme-cyberpunk-tr.png)

## Kurulum

1. [Releases](../../releases) sayfasından veya `installer/output/` klasöründen `GameVolt-Setup-<sürüm>.exe` dosyasını indir.
2. Kurulumu çalıştır. GameVolt her açılışta **Yönetici izni** ister; güç planı ve servis ayarları bunsuz çalışmaz.

**Gereksinimler:** Windows 10/11 (64 bit). WebView2 çalışma zamanı Windows 11'de hazır gelir.

## Geliştirme

Teknolojiler: [Tauri 2](https://tauri.app) (Rust) + TypeScript + Vite.

```bash
npm install
npm run tauri dev        # geliştirme modunda çalıştır
npm run tauri build -- --no-bundle   # yalnızca release exe (src-tauri/target/release/gamevolt.exe)
npm run installer        # sürümü artırır, release derler, Inno Setup ile kurulum dosyası üretir
```

`npm run installer` için [Inno Setup 6](https://jrsoftware.org/isinfo.php) kurulu olmalıdır. Çıktı: `installer/output/GameVolt-Setup-<sürüm>.exe`.

Proje yapısı:

| Yol | İçerik |
|---|---|
| `src/main.ts` | Arayüz mantığı, çeviriler (TR/EN) |
| `index.html`, `src/styles.css` | Arayüz iskeleti ve stiller |
| `src-tauri/src/lib.rs` | Rust arka ucu: güç planları, servisler, Autopilot, sistem sağlığı |
| `scripts/build-installer.mjs` | Sürüm artırma + installer üretimi |
| `docs/screenshots/` | README görselleri |

## Sorun giderme

- **Bir ayar uygulanmıyor:** Uygulamanın Yönetici olarak çalıştığından emin ol. Hata ayrıntısı için **Yardım** sekmesinden günlük dosyasını aç.
- **WHEA listesi boş:** İyi haber — sistemde kayıtlı WHEA hatası yok.

## Lisans ve yasal notlar

Kaynak kod inceleme amacıyla herkese açıktır; **tüm hakları saklıdır** ([LICENSE](LICENSE)). Yazarın izni olmadan kopyalanamaz, değiştirilemez, dağıtılamaz.

Steam, Epic Games, Xbox, Riot Games, NVIDIA ve Windows ilgili şirketlerin ticari markalarıdır. GameVolt bu şirketlerle bağlantılı değildir ve onlar tarafından onaylanmamıştır; adlar yalnızca uyumluluğu belirtmek için kullanılır.

[⬆ English'e geç](#en)

---

<a id="en"></a>

# 🇬🇧 English

> Screenshots were prepared with sample data to showcase the interface; game names and values are made up.

## Features

### 🚀 Performance Modes
Switch the Windows power plan in one click:

| Mode | What it does |
|---|---|
| 🧠 **Smart Dynamic** | 99% max CPU, balanced everyday use |
| 🚀 **Stable High** | Consistent high performance |
| ❄️ **Thermal Saver** | Lower heat, longer lifespan |
| 🔋 **Battery Saver** | Prioritizes battery life (laptops) |
| 🏆 **Esports Mode** | Maximum performance using Windows' Ultimate Performance plan |

To keep your power plan list clean, GameVolt uses only two custom schemes (`GameVolt Performance` and `GameVolt Esports Mode`).

### 🤖 Autopilot
When a game launches, GameVolt switches to the mode you picked; when the game closes or the system goes idle, it restores the idle mode. Which scheme applies when is configured in the **Games** tab.

![Games](docs/screenshots/games-en.png)

- Scans Steam, Epic Games, Xbox and Riot Games libraries and adds what it finds to the watch list.
- Pick a mode per game, or leave it on "Automatic" to use the global scheme.
- Add games that aren't detected by choosing their folder manually.

### 📡 Live Telemetry
Live charts for CPU, RAM, disk and network, plus disk details, uptime and the top resource-consuming processes.

![Telemetry](docs/screenshots/telemetry-en.png)

### 🛠️ Services
Toggle Windows background services that waste resources while gaming, grouped behind a single switch each:

SysMain (Superfetch) · Windows Search · Telemetry (DiagTrack) · Xbox services · Delivery Optimization · BITS · NVIDIA Telemetry

![Services](docs/screenshots/services-en.png)

> These changes affect Windows services and require **Administrator permission**.

### 🩺 System Health
- **WHEA hardware errors:** Lists the latest 10 WHEA entries from the Windows Event Log (an early warning for unstable CPU/RAM/PCIe).
- **Frequent scheduled tasks:** Finds scheduled tasks that run hourly or more often and lets you disable them in one click. Windows' own system tasks are not listed.
- **Background monitoring:** Every 10 minutes the app checks for new WHEA errors and for the NVIDIA telemetry service starting again; if either happens it shows a notification and puts an alert badge on the menu.

![System Health](docs/screenshots/health-en.png)

### 🎨 Theme, language and more
- 4 themes: Liquid, Cybercity, retro CRT terminal (monochrome), Volt Cyber
- Turkish / English interface
- Start with Windows, minimize to the system tray on close
- Quick mode switching from the tray menu
- One-click RAM cache (standby list) cleanup

![Cybercity theme](docs/screenshots/theme-cyberpunk-en.png)

## Installation

1. Download `GameVolt-Setup-<version>.exe` from the [Releases](../../releases) page (or from `installer/output/` if you built it yourself).
2. Run the installer. GameVolt asks for **Administrator permission** on every launch; power plan and service settings don't work without it.

**Requirements:** Windows 10/11 (64-bit). The WebView2 runtime ships with Windows 11.

## Development

Built with [Tauri 2](https://tauri.app) (Rust) + TypeScript + Vite.

```bash
npm install
npm run tauri dev        # run in development mode
npm run tauri build -- --no-bundle   # release exe only (src-tauri/target/release/gamevolt.exe)
npm run installer        # bumps the version, builds release, produces the installer with Inno Setup
```

`npm run installer` requires [Inno Setup 6](https://jrsoftware.org/isinfo.php). Output: `installer/output/GameVolt-Setup-<version>.exe`.

Project layout:

| Path | Contents |
|---|---|
| `src/main.ts` | UI logic, translations (TR/EN) |
| `index.html`, `src/styles.css` | UI skeleton and styles |
| `src-tauri/src/lib.rs` | Rust backend: power plans, services, Autopilot, system health |
| `scripts/build-installer.mjs` | Version bump + installer build |
| `docs/screenshots/` | README images |

## Troubleshooting

- **A setting isn't applied:** Make sure the app is running as Administrator. Open the log file from the **Help** tab for error details.
- **WHEA list is empty:** Good news — there are no WHEA errors logged on your system.

## License and legal notes

The source code is publicly viewable for reference; **all rights reserved** ([LICENSE](LICENSE)). It may not be copied, modified or distributed without the author's permission.

Steam, Epic Games, Xbox, Riot Games, NVIDIA and Windows are trademarks of their respective owners. GameVolt is not affiliated with or endorsed by them; the names are used only to describe compatibility.

[⬆ Türkçe'ye geç](#tr)
