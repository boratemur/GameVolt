import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";

type PowerMode = "smart_dynamic" | "stable_high" | "thermal_saver" | "battery_saver" | "esports_mode";

interface DiskInfo {
  name: string;
  mount_point: string;
  used_gb: number;
  total_gb: number;
  percent: number;
}

interface ProcessInfo {
  pid: number;
  name: string;
  cpu_percent: number;
  ram_mb: number;
}

interface SystemStats {
  cpu_usage: number;
  ram_used_mb: number;
  ram_total_mb: number;
  ram_percent: number;
  disk_used_gb: number;
  disk_total_gb: number;
  disk_percent: number;
  disks: DiskInfo[];
  net_down_bytes_per_sec: number;
  net_up_bytes_per_sec: number;
  uptime_secs: number;
  top_processes: ProcessInfo[];
}

interface AutopilotEvent {
  process_name: string;
  display_name: string;
  applied: boolean;
  power_mode: PowerMode | null;
}

interface DiscoveredGame {
  name: string;
  platform: string;
  install_path: string;
  power_mode: string;
}

const THEMES = ["liquid", "cyberpunk", "pipboy", "volt-cyber"] as const;
type Theme = (typeof THEMES)[number];

const HISTORY_LENGTH = 60;
const cpuHistory: number[] = [];
const ramHistory: number[] = [];
const diskHistory: number[] = [];
const netDownHistory: number[] = [];
const netUpHistory: number[] = [];

const appWindow = getCurrentWindow();

function $<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Element bulunamadı: ${selector}`);
  return el;
}

function isTheme(value: string | null): value is Theme {
  return !!value && (THEMES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// i18n — TR/ENG çeviri sözlüğü ve yardımcıları
// ---------------------------------------------------------------------------

type Lang = "tr" | "en";
const LANGS = ["tr", "en"] as const;

function isLang(value: string | null): value is Lang {
  return !!value && (LANGS as readonly string[]).includes(value);
}

let currentLang: Lang = "tr";

const TRANSLATIONS: Record<Lang, Record<string, string>> = {
  tr: {
    winMinimize: "Küçült",
    winMaximize: "Büyüt",
    winTray: "Tepsiye Küçült",
    navOnboarding: "Başlangıç",
    navOverview: "Kontrol Paneli",
    navTelemetry: "Telemetri",
    telemetryDesc: "Sistemin CPU, RAM, disk ve ağ kullanımını canlı olarak izler.",
    diskLabel: "Disk",
    netDownLabel: "İndirme",
    netUpLabel: "Yükleme",
    uptimeLabel: "Çalışma Süresi",
    uptimeDesc: "Sistemin en son ne zamandır kesintisiz açık olduğu.",
    diskDetailsTitle: "Disk Detayları",
    topProcessesTitle: "En Çok Kaynak Tüketen Süreçler",
    navServices: "Servisler",
    navHealth: "Sistem Sağlığı",
    healthWheaTitle: "WHEA Donanım Hataları",
    healthWheaCount: "{n} kayıt bulundu (son 10)",
    healthWheaNone: "WHEA hatası bulunmadı.",
    healthTasksTitle: "Sık Tetiklenen Görevler",
    healthTasksDesc: "Saatlik veya daha sık çalışan zamanlanmış görevler. Windows sistem görevleri listelenmez.",
    healthTasksNone: "Sık tetiklenen görev bulunmadı.",
    healthLastRun: "Son çalışma: {when}",
    healthDisable: "Devre Dışı Bırak",
    healthDisabled: "{name} devre dışı bırakıldı.",
    healthRefresh: "Yenile",
    healthScanFailed: "Tarama başarısız: {err}",
    healthAlertWhea: "{n} yeni WHEA donanım hatası kaydedildi.",
    healthAlertNvidia: "NVIDIA telemetri servisi yeniden çalışmaya başladı.",
    navGames: "Oyunlar",
    navTheme: "Tema",
    navSettings: "Ayarlar",
    navHelp: "Yardım",
    onboardingTitle: "GameVolt'a Hoş Geldin",
    deviceTypeTitle: "Cihaz Türü Seçin:",
    deviceTypeDesc: "Bu seçim, güç modlarında kablo/pil eşiklerinin nasıl gösterileceğini belirler.",
    deviceDesktopTitle: "Masaüstü PC",
    deviceDesktopDesc: "Sabit güç kaynağı",
    deviceLaptopTitle: "Laptop",
    deviceLaptopDesc: "Pil / Kablo ayrımı",
    languageTitle: "Dil Seçin:",
    languageDesc: "Arayüz dilini değiştirir.",
    btnStart: "Başlayalım",
    activeSchemeLoading: "Aktif plan sorgulanıyor…",
    activeSchemeUnknown: "Aktif plan okunamadı",
    deviceBadgeDesktop: "🖥️ Masaüstü PC",
    deviceBadgeLaptop: "💻 Laptop",
    perfModeTitle: "Performans Modu",
    modeDescSmartDynamic: "%99 Maks. CPU, dengeli kullanım",
    modeDescStableHigh: "Sabit yüksek performans",
    modeDescThermalSaver: "Düşük ısı, uzun ömür",
    modeDescBatterySaver: "Pil ömrünü önceliklendirir",
    modeDescEsports: "Ultimate Performance",
    modeAcDcFormat: "Kablo: %{ac} / Pil: %{dc} Maks. CPU",
    modeAcFormat: "%{ac} Maks. CPU",
    modeEnabledSimple: "{title} etkinleştirildi.",
    modeEnabledAc: "{title} etkinleştirildi (Maks. CPU: %{ac}).",
    modeEnabledAcDc: "{title} etkinleştirildi (Kablo: %{ac}, Pil: %{dc} Maks. CPU).",
    modeApplyError: "Hata: {err}",
    autopilotTitle: "Autopilot",
    autopilotDesc: "Açıldığında, Oyunlar sekmesinde oyunlara seçtiğin performans modunu otomatik uygular.",
    autopilotOn: "Autopilot açıldı.",
    autopilotOff: "Autopilot kapatıldı.",
    activityLogTitle: "Etkinlik Günlüğü",
    noActivity: "Henüz etkinlik yok.",
    gameDetectedApplied: "{name} tespit edildi, {mode} uygulandı.",
    gameDetected: "{name} tespit edildi.",
    gameStarted: "{name} başlatıldı.",
    gameStartedMode: "{name} başlatıldı → {mode}.",
    gameClosed: "{name} kapatıldı.",
    autopilotApplyFailed: "Otomatik şema geçişi başarısız oldu: {err}",
    servicesDesc: "Bu değişiklikler Windows arka plan servislerini etkiler ve Yönetici izni gerektirebilir.",
    serviceStateUnknown: "Durum okunamadı: {err}",
    serviceEnabled: "{name} etkinleştirildi.",
    serviceDisabled: "{name} devre dışı bırakıldı.",
    scanComplete: "Tarama tamamlandı.",
    installedGamesDesc:
      "Steam, Epic Games, Xbox ve Riot Games kütüphanelerini tara — bulunan her oyun otomatik olarak takip listesine eklenir. \"Otomatik\" yukarıdaki genel şemayı kullanır, istersen oyuna özel bir mod da seçebilirsin.",
    btnScanInstalled: "Oyunları Tara",
    noInstalledGamesFound: "Steam, Epic Games, Xbox veya Riot Games kütüphanesi bulunamadı.",
    installedGamesScanError: "Tarama başarısız: {err}",
    modeAuto: "Otomatik",
    gameModeSaved: "{name} için mod kaydedildi.",
    autopilotSchemesTitle: "Autopilot Şemaları",
    autopilotSchemesDesc:
      "Bir oyun tespit edildiğinde ve hiçbir takip edilen oyun çalışmadığında (boşta) hangi performans moduna geçileceğini seç.",
    autopilotGameModeLabel: "Oyun Tespit Edildiğinde",
    autopilotIdleModeLabel: "Boşta İken",
    autopilotSchemesSaved: "Autopilot şemaları kaydedildi.",
    idleModeApplied: "Boşta modu uygulandı → {mode}.",
    btnAddFolder: "Klasör Ekle",
    platformCustom: "Elle Eklendi",
    removeGame: "Listeden Kaldır",
    gameRemoved: "{name} listeden kaldırıldı.",
    chooseFolderTitle: "Oyun klasörünü seç",
    chooseExeTitle: "Bu klasörde birden fazla çalıştırılabilir dosya bulundu, birini seç:",
    cancel: "Vazgeç",
    noExeFoundInFolder: "Bu klasörde çalıştırılabilir dosya (.exe) bulunamadı.",
    gameAddedManually: "{name} eklendi. Şimdi bir performans modu seçebilirsin.",
    designLangTitle: "Tasarım Dili",
    designLangDesc: "Arayüzün tüm görsel kimliğini (renk, şekil, blur, yazı tipi) kökten değiştirir.",
    langDescLiquid: "Yumuşak hatlar, safir cam yansımaları",
    langDescCyberpunk: "Keskin köşeler, neon sarı/cyan, 8-bit",
    langDescPipboy: "Retro CRT tarama, monokrom terminal",
    designLangVoltCyberTitle: "Volt-Cyber (Özel)",
    langDescVoltCyber: "Altın akım ve safir mavisi, GameVolt'un kendi imzası",
    autostartTitle: "Windows ile Başlat",
    autostartDesc: "Bilgisayar açıldığında GameVolt otomatik olarak arka planda başlar.",
    autostartOn: "GameVolt artık Windows ile birlikte başlayacak.",
    autostartOff: "GameVolt artık Windows ile birlikte başlamayacak.",
    closeToTrayTitle: "Sistem Tepsisine Küçült",
    closeToTrayDesc:
      "Açıkken pencereyi kapatmak uygulamayı kapatmaz, sistem tepsisine küçültür. Kapalıyken pencereyi kapatmak uygulamadan tamamen çıkar.",
    closeToTrayOn: "Pencere kapatıldığında artık sistem tepsisine küçülecek.",
    closeToTrayOff: "Pencere kapatıldığında artık uygulamadan tamamen çıkılacak.",
    maintenanceTitle: "Güç Şemalarını Onar",
    maintenanceDesc: "GameVolt'un oluşturduğu tüm özel Windows güç şemalarını siler ve Dengeli plana geçer.",
    btnCleanupSchemes: "Güç Şemalarını Temizle",
    schemesCleanedCount: "{count} GameVolt güç şeması silindi, Dengeli plana geçildi.",
    schemesCleanedNone: "Temizlenecek GameVolt güç şeması bulunamadı.",
    ramCacheTitle: "RAM Önbelleğini Temizle",
    ramCacheDesc: "Windows'un bellekte bekleme (standby) listesinde tuttuğu kullanılmayan sayfaları boşaltır.",
    btnClearRam: "Temizle",
    ramCacheCleared: "RAM önbelleği temizlendi ({mb} MB boşaltıldı).",
    ramCacheClearedNone: "RAM önbelleği temizlendi (boşaltılacak önbellek yoktu).",
    ramCacheError: "RAM önbelleği temizlenemedi: {err}",
    madeByLabel: "⚡ Bora Temur tarafından enerjilendirildi",
    aboutTitle: "GameVolt Hakkında",
    versionLabel: "Sürüm",
    aboutDesc:
      "GameVolt; Windows güç planlarını, canlı sistem kaynak takibini ve oyun otomasyonunu tek bir panelde birleştiren bir performans asistanıdır.",
    diagnosticsTitle: "Tanılama Günlüğü",
    diagnosticsDesc: "Hataları ve performans \"spike\"larını kalıcı bir dosyaya kaydeder, uygulama yeniden başlasa da kaybolmaz.",
    btnOpenLog: "Günlük Dosyasını Aç",
    openLogError: "Günlük dosyası açılamadı: {err}",
    faqTitle: "Sık Sorulanlar",
    faqQ1: "Performans modları neden bazen uygulanmıyor?",
    faqA1:
      "GameVolt artık her açılışta otomatik olarak Yönetici izni ister, bu yüzden powercfg ve servis ayarları normalde sorunsuz çalışır. Yine de başarısız olursa Etkinlik Günlüğü'ndeki hata mesajını kontrol et.",
    faqQ2: "Autopilot hangi oyunları tanır?",
    faqA2: "Oyunlar sekmesinde desteklenen oyunların tam listesini bulabilirsin.",
    faqQ3: "Kapat düğmesi uygulamayı tamamen kapatıyor mu?",
    faqA3: "Hayır, pencereyi sistem tepsisine küçültür. Tamamen çıkmak için tepsi simgesine sağ tıklayıp Çıkış'ı seç.",
    faqQ4: "Telemetri sekmesinde neler görüyorum?",
    faqA4:
      "CPU, RAM, disk ve ağ kullanımını canlı grafiklerle, ayrıca disk bazında doluluk oranını ve en çok kaynak tüketen 5 süreci gösterir.",
    faqQ5: "Servisler sekmesindeki bir ayarı kapatmak bilgisayarıma zarar verir mi?",
    faqA5:
      "Hayır, hiçbiri kalıcı değildir ve istediğin zaman tekrar açabilirsin. Her ayarın altında ne işe yaradığını ve kapatmanın etkisini açıklayan bir not var.",
    faqQ6: "Performans modları arasındaki fark ne?",
    faqA6:
      "Smart Dynamic dengeli günlük kullanım içindir, Stable High sabit yüksek performans verir, Thermal Saver ısıyı düşük tutar, Battery Saver (laptoplarda) pil ömrünü önceliklendirir, Esports Mode ise Windows'un Ultimate Performance şemasını kullanarak maksimum performansı hedefler.",
  },
  en: {
    winMinimize: "Minimize",
    winMaximize: "Maximize",
    winTray: "Minimize to Tray",
    navOnboarding: "Onboarding",
    navOverview: "Dashboard",
    navTelemetry: "Telemetry",
    telemetryDesc: "Live view of the system's CPU, RAM, disk, and network usage.",
    diskLabel: "Disk",
    netDownLabel: "Download",
    netUpLabel: "Upload",
    uptimeLabel: "Uptime",
    uptimeDesc: "How long the system has been running without a restart.",
    diskDetailsTitle: "Disk Details",
    topProcessesTitle: "Top Resource-Consuming Processes",
    navServices: "Services",
    navHealth: "System Health",
    healthWheaTitle: "WHEA Hardware Errors",
    healthWheaCount: "{n} entries found (latest 10)",
    healthWheaNone: "No WHEA errors found.",
    healthTasksTitle: "Frequent Scheduled Tasks",
    healthTasksDesc: "Scheduled tasks that run hourly or more often. Windows system tasks are not listed.",
    healthTasksNone: "No frequently triggered tasks found.",
    healthLastRun: "Last run: {when}",
    healthDisable: "Disable",
    healthDisabled: "{name} disabled.",
    healthRefresh: "Refresh",
    healthScanFailed: "Scan failed: {err}",
    healthAlertWhea: "{n} new WHEA hardware error(s) logged.",
    healthAlertNvidia: "NVIDIA telemetry service started running again.",
    navGames: "Games",
    navTheme: "Theme",
    navSettings: "Settings",
    navHelp: "Help",
    onboardingTitle: "Welcome to GameVolt",
    deviceTypeTitle: "Select Device Type:",
    deviceTypeDesc: "This choice determines how cable/battery thresholds are shown in power modes.",
    deviceDesktopTitle: "Desktop PC",
    deviceDesktopDesc: "Fixed power supply",
    deviceLaptopTitle: "Laptop",
    deviceLaptopDesc: "Battery / cable distinction",
    languageTitle: "Select Language:",
    languageDesc: "Changes the interface language.",
    btnStart: "Get Started",
    activeSchemeLoading: "Querying active plan…",
    activeSchemeUnknown: "Could not read active plan",
    deviceBadgeDesktop: "🖥️ Desktop PC",
    deviceBadgeLaptop: "💻 Laptop",
    perfModeTitle: "Performance Mode",
    modeDescSmartDynamic: "99% Max CPU, balanced usage",
    modeDescStableHigh: "Consistent high performance",
    modeDescThermalSaver: "Lower heat, longer lifespan",
    modeDescBatterySaver: "Prioritizes battery life",
    modeDescEsports: "Ultimate Performance",
    modeAcDcFormat: "Cable: {ac}% / Battery: {dc}% Max CPU",
    modeAcFormat: "{ac}% Max CPU",
    modeEnabledSimple: "{title} enabled.",
    modeEnabledAc: "{title} enabled (Max CPU: {ac}%).",
    modeEnabledAcDc: "{title} enabled (Cable: {ac}% / Battery: {dc}% Max CPU).",
    modeApplyError: "Error: {err}",
    autopilotTitle: "Autopilot",
    autopilotDesc: "When on, automatically applies the performance mode you've chosen for each game in the Games tab.",
    autopilotOn: "Autopilot turned on.",
    autopilotOff: "Autopilot turned off.",
    activityLogTitle: "Activity Log",
    noActivity: "No activity yet.",
    gameDetectedApplied: "{name} detected, {mode} applied.",
    gameDetected: "{name} detected.",
    gameStarted: "{name} started.",
    gameStartedMode: "{name} started → {mode}.",
    gameClosed: "{name} closed.",
    autopilotApplyFailed: "Automatic scheme switch failed: {err}",
    servicesDesc: "These changes affect Windows background services and may require Administrator permission.",
    serviceStateUnknown: "Could not read status: {err}",
    serviceEnabled: "{name} enabled.",
    serviceDisabled: "{name} disabled.",
    scanComplete: "Scan complete.",
    installedGamesDesc:
      "Scan your Steam, Epic Games, Xbox, and Riot Games libraries — every game found is automatically added to the tracked list. \"Auto\" uses the global scheme above, but you can pick a mode for any game individually.",
    btnScanInstalled: "Scan Games",
    noInstalledGamesFound: "No Steam, Epic Games, Xbox, or Riot Games library was found.",
    installedGamesScanError: "Scan failed: {err}",
    modeAuto: "Auto",
    gameModeSaved: "Mode saved for {name}.",
    autopilotSchemesTitle: "Autopilot Schemes",
    autopilotSchemesDesc:
      "Choose which performance mode to switch to when a game is detected, and which one to use when no tracked game is running (idle).",
    autopilotGameModeLabel: "When a Game Is Detected",
    autopilotIdleModeLabel: "When Idle",
    autopilotSchemesSaved: "Autopilot schemes saved.",
    idleModeApplied: "Idle mode applied → {mode}.",
    btnAddFolder: "Add Folder",
    platformCustom: "Added Manually",
    removeGame: "Remove from List",
    gameRemoved: "{name} removed from the list.",
    chooseFolderTitle: "Choose the game folder",
    chooseExeTitle: "Multiple executables were found in this folder, choose one:",
    cancel: "Cancel",
    noExeFoundInFolder: "No executable (.exe) file was found in this folder.",
    gameAddedManually: "{name} added. You can now choose a performance mode for it.",
    designLangTitle: "Design Language",
    designLangDesc: "Radically changes the entire visual identity of the interface (color, shape, blur, font).",
    langDescLiquid: "Soft edges, sapphire glass reflections",
    langDescCyberpunk: "Sharp corners, neon yellow/cyan, 8-bit",
    langDescPipboy: "Retro CRT scanlines, monochrome terminal",
    designLangVoltCyberTitle: "Volt-Cyber (Signature)",
    langDescVoltCyber: "Golden current and sapphire blue, GameVolt's own signature look",
    autostartTitle: "Launch with Windows",
    autostartDesc: "GameVolt starts automatically in the background when your computer turns on.",
    autostartOn: "GameVolt will now launch with Windows.",
    autostartOff: "GameVolt will no longer launch with Windows.",
    closeToTrayTitle: "Minimize to System Tray",
    closeToTrayDesc:
      "While on, closing the window doesn't quit the app, it minimizes to the system tray. While off, closing the window fully exits the app.",
    closeToTrayOn: "Closing the window will now minimize it to the system tray.",
    closeToTrayOff: "Closing the window will now fully exit the app.",
    maintenanceTitle: "Repair Power Schemes",
    maintenanceDesc: "Deletes all custom Windows power schemes created by GameVolt and switches to Balanced.",
    btnCleanupSchemes: "Clean Up Power Schemes",
    schemesCleanedCount: "{count} GameVolt power scheme(s) deleted, switched to Balanced.",
    schemesCleanedNone: "No GameVolt power schemes found to clean up.",
    ramCacheTitle: "Clear RAM Cache",
    ramCacheDesc: "Frees the unused pages Windows keeps in the memory standby list.",
    btnClearRam: "Clear",
    ramCacheCleared: "RAM cache cleared ({mb} MB freed).",
    ramCacheClearedNone: "RAM cache cleared (nothing to free).",
    ramCacheError: "Failed to clear RAM cache: {err}",
    madeByLabel: "⚡ Powered by Bora Temur",
    aboutTitle: "About GameVolt",
    versionLabel: "Version",
    aboutDesc:
      "GameVolt is a performance assistant that combines Windows power plans, live system resource tracking, and game automation in a single panel.",
    diagnosticsTitle: "Diagnostics Log",
    diagnosticsDesc: "Records errors and performance spikes to a persistent file that survives app restarts.",
    btnOpenLog: "Open Log File",
    openLogError: "Could not open the log file: {err}",
    faqTitle: "Frequently Asked Questions",
    faqQ1: "Why do performance modes sometimes not apply?",
    faqA1:
      "GameVolt now automatically requests Administrator permission on every launch, so powercfg and service settings should work out of the box. If something still fails, check the error message in the Activity Log.",
    faqQ2: "Which games does Autopilot recognize?",
    faqA2: "You can find the full list of supported games in the Games tab.",
    faqQ3: "Does the close button fully quit the app?",
    faqA3: "No, it minimizes the window to the system tray. To fully quit, right-click the tray icon and choose Quit.",
    faqQ4: "What do I see in the Telemetry tab?",
    faqA4:
      "Live graphs of CPU, RAM, disk, and network usage, plus a per-disk usage breakdown and the top 5 resource-consuming processes.",
    faqQ5: "Does turning off a setting in the Services tab harm my computer?",
    faqA5:
      "No, none of them are permanent and you can always turn them back on. Each setting has a note explaining what it does and the effect of disabling it.",
    faqQ6: "What's the difference between the performance modes?",
    faqA6:
      "Smart Dynamic is balanced for everyday use, Stable High gives consistent high performance, Thermal Saver keeps temperatures low, Battery Saver (on laptops) prioritizes battery life, and Esports Mode targets maximum performance using Windows' Ultimate Performance scheme.",
  },
};

const SERVICE_NAMES: Record<string, Record<Lang, string>> = {
  sysmain: { tr: "Superfetch / SysMain", en: "Superfetch / SysMain" },
  wsearch: { tr: "Windows Arama Dizinleyici", en: "Windows Search Indexer" },
  diagtrack: {
    tr: "Bağlı Kullanıcı Deneyimleri ve Telemetri",
    en: "Connected User Experiences and Telemetry",
  },
  xbox_services: { tr: "Xbox Oyun Servisleri", en: "Xbox Game Services" },
  delivery_optimization: { tr: "Teslimat Optimizasyonu", en: "Delivery Optimization" },
  bits: { tr: "Arka Plan Akıllı Aktarım Hizmeti", en: "Background Intelligent Transfer Service" },
  nvidia_telemetry: { tr: "NVIDIA Telemetri", en: "NVIDIA Telemetry" },
};

function serviceDisplayName(id: string): string {
  return SERVICE_NAMES[id]?.[currentLang] ?? id;
}

const SERVICE_DESCRIPTIONS: Record<string, Record<Lang, string>> = {
  sysmain: {
    tr: "Sık kullanılan uygulamaları önceden belleğe yükleyerek açılışı hızlandırır. Kapatmak biraz RAM boşaltır ama ilk açılışlar yavaşlayabilir.",
    en: "Preloads frequently used apps into memory to speed up launches. Disabling frees some RAM, but first launches may be slower.",
  },
  wsearch: {
    tr: "Dosyalarını hızlı arayabilmen için arka planda dizin oluşturur. Kapatmak CPU/disk kullanımını azaltır ama dosya araması yavaşlar.",
    en: "Indexes your files in the background so search is instant. Disabling reduces CPU/disk usage, but file search becomes slower.",
  },
  diagtrack: {
    tr: "Microsoft'a tanılama ve kullanım verisi gönderir. Kapatmak gizliliği artırır ve hafif bir kaynak tasarrufu sağlar.",
    en: "Sends diagnostic and usage data to Microsoft. Disabling improves privacy and provides a small resource saving.",
  },
  xbox_services: {
    tr: "Xbox Game Bar/Live ile ilgili 4 arka plan servisini birlikte yönetir. Bunları kullanmıyorsan zararsızca kapatılabilir, oyun sırasında gereksiz kaynak tüketimini azaltır.",
    en: "Manages 4 Xbox Game Bar/Live background services together. Safe to disable if you don't use them — reduces unnecessary resource usage during gameplay.",
  },
  delivery_optimization: {
    tr: "Windows Update dosyalarını diğer bilgisayarlarla P2P olarak paylaşır; arka planda ağ/disk kullanabilir. Kapatmak oyun sırasındaki ağ gecikmesini azaltabilir.",
    en: "Shares Windows Update files with other PCs over P2P; can use network/disk in the background. Disabling can reduce network latency while gaming.",
  },
  bits: {
    tr: "Uygulama güncellemeleri gibi arka plan indirmelerini yönetir. Kapatmak bazı otomatik indirmeleri durdurur ama oyun sırasında ağ/disk yükünü azaltır.",
    en: "Manages background downloads such as app updates. Disabling stops some automatic downloads but reduces network/disk load while gaming.",
  },
  nvidia_telemetry: {
    tr: "NVIDIA sürücüsünün kullanım/telemetri verisi toplayan arka plan servislerini yönetir. Kapatmak gizliliği artırır ve küçük bir kaynak tasarrufu sağlar; sürücü işlevlerini etkilemez.",
    en: "Manages the NVIDIA driver's background services that collect usage/telemetry data. Disabling improves privacy and saves a little resources; it does not affect driver functionality.",
  },
};

// Gruptaki gerçek Windows servis adları — sadece bilgi amaçlı küçük etiket
// için, dile bağlı değil (Rust tarafındaki MANAGED_SERVICES ile eşleşir).
const SERVICE_TECH_NAMES: Record<string, string> = {
  sysmain: "SysMain",
  wsearch: "WSearch",
  diagtrack: "DiagTrack",
  xbox_services: "XblAuthManager, XblGameSave, XboxNetApiSvc, XboxGipSvc",
  delivery_optimization: "DoSvc",
  bits: "BITS",
  nvidia_telemetry: "NvTelemetryContainer, NvContainerLocalSystem",
};

function serviceTechNames(id: string): string {
  return SERVICE_TECH_NAMES[id] ?? id;
}

function serviceDescription(id: string): string {
  return SERVICE_DESCRIPTIONS[id]?.[currentLang] ?? "";
}

function t(key: string, vars?: Record<string, string | number>): string {
  const template = TRANSLATIONS[currentLang][key] ?? TRANSLATIONS.tr[key] ?? key;
  if (!vars) return template;
  return Object.entries(vars).reduce(
    (str, [name, value]) => str.split(`{${name}}`).join(String(value)),
    template,
  );
}

function applyLanguage(lang: Lang) {
  currentLang = lang;
  document.documentElement.lang = lang;
  localStorage.setItem("gv-lang", lang);

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });

  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.dataset.i18nTitle;
    if (!key) return;
    const text = t(key);
    el.title = text;
    el.setAttribute("aria-label", text);
  });

  document.querySelectorAll<HTMLButtonElement>(".lang-option").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === lang);
  });

  document.querySelectorAll<HTMLElement>(".language-options").forEach((el) => {
    el.dataset.active = lang;
  });

  // Dile bağlı, JS tarafından üretilen dinamik metinleri yeniden oluştur.
  refreshDeviceTypeTexts();
  void refreshServiceNames();
  renderInstalledGames(lastRenderedGames.length > 0 ? lastRenderedGames : customGames);
}

function selectLanguage(lang: Lang) {
  if (lang !== currentLang) playLangSwitchTick();
  applyLanguage(lang);
}

function initLanguage() {
  document.querySelectorAll<HTMLButtonElement>(".lang-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectLanguage((btn.dataset.lang as Lang | undefined) ?? "tr");
    });
  });

  const stored = localStorage.getItem("gv-lang");
  applyLanguage(isLang(stored) ? stored : "tr");
}

// ---------------------------------------------------------------------------
// Toasts + activity log
// ---------------------------------------------------------------------------

function showToast(message: string, kind: "info" | "success" | "error" = "info") {
  if (kind === "error") {
    void invoke("log_client_error", { message }).catch(() => {
      /* günlük dosyasına yazılamazsa arayüzde sessizce geç */
    });
  }

  const stack = document.getElementById("toast-stack");
  if (!stack) return;

  const toast = document.createElement("div");
  toast.className = kind === "info" ? "toast" : `toast toast-${kind}`;
  toast.textContent = message;
  stack.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(20px)";
    setTimeout(() => toast.remove(), 200);
  }, 4000);
}

function logActivity(message: string) {
  const log = document.getElementById("activity-log");
  if (!log) return;

  log.querySelector(".muted")?.remove();

  const item = document.createElement("li");
  const text = document.createElement("span");
  text.textContent = message;
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString(currentLang === "en" ? "en-US" : "tr-TR");
  item.append(text, time);
  log.prepend(item);

  while (log.children.length > 20) {
    log.removeChild(log.lastChild as ChildNode);
  }
}

// ---------------------------------------------------------------------------
// Ses efektleri — GameVolt_OnboardSoundDesign projesinde hazırlanan gerçek
// kayıtlar (public/sounds/onboarding/). Her çağrı taze bir <audio> öğesi
// oluşturur, böylece üst üste tetiklenen sesler birbirini kesmez. Tarayıcı
// autoplay kısıtlaması yüzünden ilk çağrı bir kullanıcı etkileşiminden önce
// gelirse sessizce atlanabilir; bu normaldir ve hataya düşürülmez.
// ---------------------------------------------------------------------------

function playSoundFile(path: string, volume = 1) {
  try {
    const audio = new Audio(path);
    audio.volume = volume;
    void audio.play().catch(() => {});
  } catch {
    // ses çalınamazsa deneyimi bozma
  }
}

function playWelcomeChime() {
  playSoundFile("/sounds/onboarding/01_karsilama_sesi.wav");
}

// .onboarding-card'ın giriş animasyonuna (styles.css'teki hyperCardIn — dikey
// yükselme + ölçeklenme + 3B eğilme + blur açılma, 1.15s) eşlik eder;
// initOnboardingCardSound'daki "animationstart" dinleyicisiyle tetiklenir.
function playOnboardingCardTone() {
  playSoundFile("/sounds/onboarding/02_kart_giris_sesi.wav");
}

// Kart üzerindeki her öğe (başlık, cihaz seçimi, dil seçimi, buton) kendi
// kademeli fade-in'iyle belirdiğinde çalan kısa vurgu.
const CHILD_REVEAL_SOUNDS = [
  "/sounds/onboarding/03_oge_vurgusu_baslik.wav",
  "/sounds/onboarding/03_oge_vurgusu_cihaz_secimi.wav",
  "/sounds/onboarding/03_oge_vurgusu_dil_secimi.wav",
  "/sounds/onboarding/03_oge_vurgusu_buton.wav",
];

function playChildRevealAccent(index: number) {
  const path = CHILD_REVEAL_SOUNDS[Math.min(index, CHILD_REVEAL_SOUNDS.length - 1)];
  playSoundFile(path);
}

// hyperCardIn CSS animasyonunun (bkz. playOnboardingCardTone) ve kart
// çocuklarının kademeli onboarding-card-child-in animasyonlarının (bkz.
// playChildRevealAccent) gerçek başlangıç anlarını "animationstart" olayıyla
// yakalar — CSS'teki gecikme/süre değerlerini JS tarafında ayrıca bir
// setTimeout ile tekrar etmek yerine, tek doğruluk kaynağı CSS'te kalır.
function initOnboardingCardSound() {
  const card = document.querySelector<HTMLElement>(".onboarding-card");
  if (!card) return;

  card.addEventListener("animationstart", (event) => {
    if (event.target !== card || event.animationName !== "hyperCardIn") return;
    playOnboardingCardTone();
  });

  // Kart 5 DOM öğesi içeriyor (İki başlık + cihaz seçimi + dil seçimi +
  // buton) ama yalnızca 4 "öge vurgusu" sesimiz var — CHILD_REVEAL_SOUNDS'la
  // aynı 4 durağa (Başlık, Cihaz Seçimi, Dil Seçimi, Buton) karşılık gelen
  // öğeleri seçiyoruz; "Dil Seçin" başlığı (index 2) görsel olarak beliriyor
  // ama kendi sesi yok, dil seçim kutularıyla (index 3) aynı sesi paylaşıyor.
  const children = Array.from(card.querySelectorAll<HTMLElement>(":scope > *"));
  const soundTriggerIndexes = [0, 1, 3, 4];
  soundTriggerIndexes.forEach((childIndex, soundIndex) => {
    const child = children[childIndex];
    if (!child) return;
    child.addEventListener("animationstart", (event) => {
      if (event.target !== child || event.animationName !== "onboarding-card-child-in") return;
      playChildRevealAccent(soundIndex);
    });
  });
}

// "Başlayalım" butonuna basınca çalan tıklama sesi.
function playClickSound() {
  playSoundFile("/sounds/onboarding/05_baslayalim_tiklama_sesi.wav");
}

// Dil (TR/EN) değiştirme tıkı.
function playLangSwitchTick() {
  playSoundFile("/sounds/onboarding/04_dil_degistirme_tiki.wav");
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function setActiveTab(tab: string) {
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  document.querySelectorAll<HTMLElement>(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panel === tab);
  });
  document.querySelector(".app-shell")?.classList.toggle("onboarding-mode", tab === "onboarding");
  localStorage.setItem("gv-tab", tab);
  if (tab === "onboarding") playWelcomeChime();
}

function setOnboardingNavCollapsed(collapsed: boolean) {
  document.querySelector('.nav-item[data-tab="onboarding"]')?.classList.toggle("collapsed", collapsed);
}

function initTabs() {
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab ?? "overview"));
  });

  const onboarded = localStorage.getItem("gv-onboarded") === "1";
  const savedTab = localStorage.getItem("gv-tab");
  setActiveTab(savedTab ?? (onboarded ? "overview" : "onboarding"));
  setOnboardingNavCollapsed(onboarded);

  $("#btn-start").addEventListener("click", () => {
    playClickSound();
    localStorage.setItem("gv-onboarded", "1");
    setActiveTab("overview");
    setOnboardingNavCollapsed(true);
  });
}

// ---------------------------------------------------------------------------
// Theme + CRT effect
// ---------------------------------------------------------------------------

function applyTheme(theme: Theme) {
  document.body.setAttribute("data-theme", theme);
  document.querySelectorAll<HTMLButtonElement>(".design-lang-option").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === theme);
  });
  localStorage.setItem("gv-theme", theme);

  // CRT taraması Retro Terminal temasının karakteristik özelliği; manuel bir
  // aç/kapa kontrolü yok, doğrudan tema seçimine bağlı.
  document.body.classList.toggle("crt-on", theme === "pipboy");

  cpuHistory.length = 0;
  ramHistory.length = 0;
  diskHistory.length = 0;
  netDownHistory.length = 0;
  netUpHistory.length = 0;
}

function initSchemeCleanup() {
  $("#btn-cleanup-schemes").addEventListener("click", () => {
    invoke<number>("cleanup_gamevolt_schemes")
      .then((count) => {
        const message = count > 0 ? t("schemesCleanedCount", { count }) : t("schemesCleanedNone");
        showToast(message, "success");
        logActivity(message);
        void refreshActiveScheme();
      })
      .catch((err) => showToast(String(err), "error"));
  });
}

function initRamCacheCleanup() {
  $("#btn-clear-ram").addEventListener("click", () => {
    invoke<number>("clear_ram_cache")
      .then((freedMb) => {
        const message = freedMb > 0 ? t("ramCacheCleared", { mb: freedMb }) : t("ramCacheClearedNone");
        showToast(message, "success");
        logActivity(message);
      })
      .catch((err) => showToast(t("ramCacheError", { err: String(err) }), "error"));
  });
}

async function initAppSettingsTab() {
  const autostartToggle = $<HTMLInputElement>("#autostart-toggle");
  const closeToTrayToggle = $<HTMLInputElement>("#close-to-tray-toggle");

  autostartToggle.checked = await invoke<boolean>("get_autostart_enabled").catch(() => false);

  const appSettings = await invoke<{ close_to_tray: boolean }>("get_app_settings").catch(() => ({
    close_to_tray: true,
  }));
  closeToTrayToggle.checked = appSettings.close_to_tray;

  autostartToggle.addEventListener("change", () => {
    void invoke("set_autostart_enabled", { enabled: autostartToggle.checked })
      .then(() => showToast(t(autostartToggle.checked ? "autostartOn" : "autostartOff"), "success"))
      .catch((err) => showToast(String(err), "error"));
  });

  closeToTrayToggle.addEventListener("change", () => {
    void invoke("set_app_settings", { settings: { close_to_tray: closeToTrayToggle.checked } })
      .then(() => showToast(t(closeToTrayToggle.checked ? "closeToTrayOn" : "closeToTrayOff"), "success"))
      .catch((err) => showToast(String(err), "error"));
  });
}

function initThemeSettings() {
  document.querySelectorAll<HTMLButtonElement>(".design-lang-option").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme((btn.dataset.theme as Theme) ?? "cyberpunk"));
  });

  const storedTheme = localStorage.getItem("gv-theme");
  const initialTheme = isTheme(storedTheme) ? storedTheme : "cyberpunk";
  applyTheme(initialTheme);
}

// ---------------------------------------------------------------------------
// Window controls (frameless titlebar)
// ---------------------------------------------------------------------------

async function initWindowControls() {
  $("#btn-min").addEventListener("click", () => void invoke("window_minimize"));
  $("#btn-max").addEventListener("click", () => void invoke("window_toggle_maximize"));
  // Doğrudan window_hide_to_tray çağırmıyoruz — bu, "Sistem Tepsisine Küçült"
  // ayarını hiçe sayıp her zaman tepsiye küçültürdü. Gerçek bir kapatma
  // isteği gönderiyoruz; asıl karar (tepsiye küçült mü, tamamen çık mı)
  // lib.rs'teki CloseRequested handler'ında, güncel ayara bakılarak veriliyor.
  $("#btn-close").addEventListener("click", () => void appWindow.close());

  const maxBtn = $("#btn-max");
  const syncMaximizedState = async () => {
    const maximized = await appWindow.isMaximized();
    maxBtn.classList.toggle("is-maximized", maximized);
    document.body.classList.toggle("is-maximized", maximized);
  };

  await syncMaximizedState();
  await appWindow.onResized(() => void syncMaximizedState());
}

// ---------------------------------------------------------------------------
// Device type (Laptop / Masaüstü PC) — kullanıcı Onboarding'de veya
// Ayarlar'da elle seçer; AC/DC eşiklerini ve Battery Saver modunu
// yalnızca laptop seçiliyken gösterir
// ---------------------------------------------------------------------------

type DeviceType = "laptop" | "desktop";
let currentDeviceType: DeviceType = "desktop";

function refreshDeviceTypeTexts() {
  const isLaptop = currentDeviceType === "laptop";

  // Yalnızca AC/DC değerleri gerçekten farklıysa (laptopta pil tasarrufu
  // uygulanan modlarda) açıklamayı Kablo/Pil kırılımıyla değiştir; aksi
  // halde butonun özgün (data-i18n) açıklaması (örn. "Ultimate Performance") kalır.
  document.querySelectorAll<HTMLButtonElement>(".mode-btn[data-ac]").forEach((btn) => {
    const desc = btn.querySelector<HTMLElement>(".mode-desc");
    const ac = btn.dataset.ac;
    const dc = btn.dataset.dc;
    if (!desc || !ac || !dc || ac === dc) return;

    desc.textContent = isLaptop ? t("modeAcDcFormat", { ac, dc }) : t("modeAcFormat", { ac });
  });

  const badge = document.getElementById("device-badge");
  if (badge) badge.textContent = t(isLaptop ? "deviceBadgeLaptop" : "deviceBadgeDesktop");
}

function applyDeviceType(deviceType: DeviceType) {
  currentDeviceType = deviceType;
  const isLaptop = deviceType === "laptop";
  document.body.classList.toggle("is-laptop", isLaptop);

  document.querySelectorAll<HTMLButtonElement>(".device-option").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.device === deviceType);
  });

  refreshDeviceTypeTexts();
}

function selectDeviceType(deviceType: DeviceType) {
  localStorage.setItem("gv-device-type", deviceType);
  applyDeviceType(deviceType);
}

function initDeviceType() {
  document.querySelectorAll<HTMLButtonElement>(".device-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectDeviceType((btn.dataset.device as DeviceType | undefined) ?? "desktop");
    });
  });

  const stored = localStorage.getItem("gv-device-type");
  applyDeviceType(stored === "laptop" ? "laptop" : "desktop");
}

// ---------------------------------------------------------------------------
// Live CPU / RAM chart
// ---------------------------------------------------------------------------

function pushHistory(history: number[], value: number) {
  history.push(value);
  if (history.length > HISTORY_LENGTH) history.shift();
}

function themeColor(varName: string): string {
  return getComputedStyle(document.body).getPropertyValue(varName).trim();
}

function formatBytesPerSec(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / 1024 / 1024).toFixed(1)} MB/s`;
}

function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const [d, h, m] = currentLang === "en" ? ["d", "h", "m"] : ["g", "s", "dk"];

  if (days > 0) return `${days}${d} ${hours}${h} ${minutes}${m}`;
  if (hours > 0) return `${hours}${h} ${minutes}${m}`;
  return `${minutes}${m}`;
}

function drawChart(canvas: HTMLCanvasElement, history: number[], color: string, max = 100) {
  const ctx = canvas.getContext("2d");
  if (!ctx || history.length < 2) return;

  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  const stepX = width / (HISTORY_LENGTH - 1);
  const startIndex = HISTORY_LENGTH - history.length;

  ctx.beginPath();
  history.forEach((value, i) => {
    const x = (startIndex + i) * stepX;
    const y = height - (value / max) * height;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.lineTo((startIndex + history.length - 1) * stepX, height);
  ctx.lineTo(startIndex * stepX, height);
  ctx.closePath();

  const fillGradient = ctx.createLinearGradient(0, 0, 0, height);
  fillGradient.addColorStop(0, `${color}55`);
  fillGradient.addColorStop(1, `${color}00`);
  ctx.fillStyle = fillGradient;
  ctx.fill();
}

function renderDiskList(disks: DiskInfo[]) {
  const container = $("#disk-list");
  container.innerHTML = "";

  disks.forEach((disk) => {
    const row = document.createElement("div");
    row.className = "detail-row";

    const main = document.createElement("div");
    main.className = "detail-row-main";

    const name = document.createElement("span");
    name.className = "detail-row-name";
    name.textContent = disk.name === disk.mount_point ? disk.mount_point : `${disk.name} (${disk.mount_point})`;

    const value = document.createElement("span");
    value.className = "detail-row-value";
    value.textContent = `${disk.used_gb.toFixed(1)} / ${disk.total_gb.toFixed(1)} GB · ${disk.percent.toFixed(0)}%`;

    main.append(name, value);

    const bar = document.createElement("div");
    bar.className = "detail-bar";
    const fill = document.createElement("div");
    fill.className = "detail-bar-fill";
    fill.style.width = `${Math.min(100, Math.max(0, disk.percent))}%`;
    bar.appendChild(fill);

    row.append(main, bar);
    container.appendChild(row);
  });
}

function renderProcessList(processes: ProcessInfo[]) {
  const container = $("#process-list");
  container.innerHTML = "";

  processes.forEach((proc) => {
    const row = document.createElement("div");
    row.className = "detail-row";

    const main = document.createElement("div");
    main.className = "detail-row-main";

    const name = document.createElement("span");
    name.className = "detail-row-name";
    name.textContent = proc.name;

    const value = document.createElement("span");
    value.className = "detail-row-value";
    value.textContent = `CPU ${proc.cpu_percent.toFixed(0)}% · RAM ${proc.ram_mb.toLocaleString(currentLang === "en" ? "en-US" : "tr-TR")} MB`;

    main.append(name, value);
    row.append(main);
    container.appendChild(row);
  });
}

async function initLiveStats() {
  const cpuCanvas = $<HTMLCanvasElement>("#cpu-chart");
  const ramCanvas = $<HTMLCanvasElement>("#ram-chart");
  const cpuValue = $("#cpu-value");
  const ramValue = $("#ram-value");
  const ramDetail = $("#ram-detail");
  const miniCpu = $("#mini-cpu");
  const miniRam = $("#mini-ram");

  const telemetryCpuCanvas = $<HTMLCanvasElement>("#telemetry-cpu-chart");
  const telemetryRamCanvas = $<HTMLCanvasElement>("#telemetry-ram-chart");
  const telemetryCpuValue = $("#telemetry-cpu-value");
  const telemetryRamValue = $("#telemetry-ram-value");
  const diskCanvas = $<HTMLCanvasElement>("#disk-chart");
  const diskValue = $("#disk-value");
  const diskDetail = $("#disk-detail");
  const netDownCanvas = $<HTMLCanvasElement>("#net-down-chart");
  const netUpCanvas = $<HTMLCanvasElement>("#net-up-chart");
  const netDownValue = $("#net-down-value");
  const netUpValue = $("#net-up-value");
  const uptimeValue = $("#uptime-value");

  await listen<SystemStats>("sys-stats", (event) => {
    const {
      cpu_usage,
      ram_percent,
      ram_used_mb,
      ram_total_mb,
      disk_percent,
      disk_used_gb,
      disk_total_gb,
      disks,
      net_down_bytes_per_sec,
      net_up_bytes_per_sec,
      uptime_secs,
      top_processes,
    } = event.payload;

    pushHistory(cpuHistory, cpu_usage);
    pushHistory(ramHistory, ram_percent);
    pushHistory(diskHistory, disk_percent);
    pushHistory(netDownHistory, net_down_bytes_per_sec);
    pushHistory(netUpHistory, net_up_bytes_per_sec);

    const numberLocale = currentLang === "en" ? "en-US" : "tr-TR";
    cpuValue.textContent = `${cpu_usage.toFixed(0)}%`;
    ramValue.textContent = `${ram_percent.toFixed(0)}%`;
    ramDetail.textContent = `${ram_used_mb.toLocaleString(numberLocale)} / ${ram_total_mb.toLocaleString(numberLocale)} MB`;
    miniCpu.textContent = `${cpu_usage.toFixed(0)}%`;
    miniRam.textContent = `${ram_percent.toFixed(0)}%`;

    telemetryCpuValue.textContent = `${cpu_usage.toFixed(0)}%`;
    telemetryRamValue.textContent = `${ram_percent.toFixed(0)}%`;
    diskValue.textContent = `${disk_percent.toFixed(0)}%`;
    diskDetail.textContent = `${disk_used_gb.toFixed(1)} / ${disk_total_gb.toFixed(1)} GB`;
    netDownValue.textContent = formatBytesPerSec(net_down_bytes_per_sec);
    netUpValue.textContent = formatBytesPerSec(net_up_bytes_per_sec);
    uptimeValue.textContent = formatUptime(uptime_secs);
    renderDiskList(disks);
    renderProcessList(top_processes);

    drawChart(cpuCanvas, cpuHistory, themeColor("--accent-2"));
    drawChart(ramCanvas, ramHistory, themeColor("--accent"));
    drawChart(telemetryCpuCanvas, cpuHistory, themeColor("--accent-2"));
    drawChart(telemetryRamCanvas, ramHistory, themeColor("--accent"));
    drawChart(diskCanvas, diskHistory, themeColor("--accent-2"));
    drawChart(netDownCanvas, netDownHistory, themeColor("--accent"), Math.max(...netDownHistory, 1024 * 1024));
    drawChart(netUpCanvas, netUpHistory, themeColor("--accent-2"), Math.max(...netUpHistory, 1024 * 1024));
  });
}

// ---------------------------------------------------------------------------
// Power modes
// ---------------------------------------------------------------------------

async function refreshActiveScheme() {
  const label = document.getElementById("active-scheme-label");
  if (!label) return;
  try {
    label.textContent = await invoke<string>("get_active_power_scheme");
  } catch {
    label.textContent = t("activeSchemeUnknown");
  }
}

function setActiveModeButton(mode: string | null) {
  document.querySelectorAll<HTMLButtonElement>(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
}

function modeSuccessMessage(btn: HTMLButtonElement): string {
  const title = btn.querySelector<HTMLElement>(".mode-title")?.textContent ?? "";
  const ac = btn.dataset.ac;
  const dc = btn.dataset.dc;
  // Masaüstünde pil diye bir şey yok, Kablo/Pil ayrımı göstermenin anlamı
  // yok — bunun yerine sadece uygulanan CPU limitini (AC değeri) gösteririz.
  // Laptop'ta AC/DC gerçekten farklıysa ikisini birden gösteririz.
  if (currentDeviceType === "laptop" && ac && dc && ac !== dc) {
    return t("modeEnabledAcDc", { title, ac, dc });
  }
  if (ac) {
    return t("modeEnabledAc", { title, ac });
  }
  return t("modeEnabledSimple", { title });
}

async function applyPowerMode(mode: PowerMode, btn: HTMLButtonElement) {
  try {
    await invoke("set_power_mode", { mode });
    const message = modeSuccessMessage(btn);
    showToast(message, "success");
    logActivity(message);
    setActiveModeButton(mode);
    localStorage.setItem("gv-last-mode", mode);
    await refreshActiveScheme();
  } catch (err) {
    showToast(String(err), "error");
    logActivity(t("modeApplyError", { err: String(err) }));
  }
}

function initPowerModes() {
  document.querySelectorAll<HTMLButtonElement>(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode as PowerMode | undefined;
      if (mode) void applyPowerMode(mode, btn);
    });
  });

  const lastMode = localStorage.getItem("gv-last-mode");
  if (lastMode) setActiveModeButton(lastMode);

  void refreshActiveScheme();
}

// ---------------------------------------------------------------------------
// Autopilot
// ---------------------------------------------------------------------------

async function initAutopilot() {
  const toggle = $<HTMLInputElement>("#autopilot-toggle");

  const enabled = await invoke<boolean>("get_autopilot_enabled");
  toggle.checked = enabled;

  toggle.addEventListener("change", () => {
    void (async () => {
      try {
        await invoke("set_autopilot_enabled", { enabled: toggle.checked });
        logActivity(t(toggle.checked ? "autopilotOn" : "autopilotOff"));
      } catch (err) {
        showToast(String(err), "error");
      }
    })();
  });
}

const MODE_TITLES: Record<PowerMode, string> = {
  smart_dynamic: "Smart Dynamic",
  stable_high: "Stable High",
  thermal_saver: "Thermal Saver",
  battery_saver: "Battery Saver",
  esports_mode: "Esports Mode",
};

async function initAutopilotEvents() {
  await listen<AutopilotEvent>("autopilot-game-detected", (event) => {
    const { display_name, applied, power_mode } = event.payload;
    const modeTitle = power_mode ? MODE_TITLES[power_mode] : "";

    showToast(
      applied
        ? t("gameDetectedApplied", { name: display_name, mode: modeTitle })
        : t("gameDetected", { name: display_name }),
      "success",
    );
    logActivity(
      applied
        ? t("gameStartedMode", { name: display_name, mode: modeTitle })
        : t("gameStarted", { name: display_name }),
    );

    if (applied && power_mode) {
      setActiveModeButton(power_mode);
      localStorage.setItem("gv-last-mode", power_mode);
      void refreshActiveScheme();
    }
  });

  await listen<string>("autopilot-game-closed", (event) => {
    logActivity(t("gameClosed", { name: event.payload }));
  });

  await listen<string>("autopilot-apply-failed", (event) => {
    const message = t("autopilotApplyFailed", { err: event.payload });
    showToast(message, "error");
    logActivity(message);
  });

  await listen<string>("autopilot-idle", (event) => {
    const mode = event.payload as PowerMode;
    logActivity(t("idleModeApplied", { mode: MODE_TITLES[mode] }));
    setActiveModeButton(mode);
    localStorage.setItem("gv-last-mode", mode);
    void refreshActiveScheme();
  });

  await listen<string>("power-mode-applied", (event) => {
    setActiveModeButton(event.payload);
    localStorage.setItem("gv-last-mode", event.payload);
    void refreshActiveScheme();
  });
}

async function initAutopilotSchemes() {
  const gameModeSelect = $<HTMLSelectElement>("#autopilot-game-mode");
  const idleModeSelect = $<HTMLSelectElement>("#autopilot-idle-mode");

  [gameModeSelect, idleModeSelect].forEach((select) => {
    select.innerHTML = "";
    (Object.keys(MODE_TITLES) as PowerMode[]).forEach((mode) => {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = MODE_TITLES[mode];
      select.appendChild(option);
    });
  });

  try {
    const settings = await invoke<{ game_mode: PowerMode; idle_mode: PowerMode }>("get_autopilot_settings");
    gameModeSelect.value = settings.game_mode;
    idleModeSelect.value = settings.idle_mode;
  } catch (err) {
    showToast(String(err), "error");
  }

  const saveSettings = async () => {
    try {
      await invoke("set_autopilot_settings", {
        settings: { game_mode: gameModeSelect.value, idle_mode: idleModeSelect.value },
      });
      showToast(t("autopilotSchemesSaved"), "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  gameModeSelect.addEventListener("change", () => void saveSettings());
  idleModeSelect.addEventListener("change", () => void saveSettings());
}

// ---------------------------------------------------------------------------
// Oyunlar sekmesi: Steam/Epic/Xbox taraması + oyuna özel performans modu.
// Autopilot artık sabit bir liste değil, burada seçilen oyun+mod
// eşleşmelerini izler.
// ---------------------------------------------------------------------------

let customGames: DiscoveredGame[] = [];
let lastRenderedGames: DiscoveredGame[] = [];

const HIDDEN_GAMES_KEY = "gv-hidden-games";

function getHiddenGamePaths(): Set<string> {
  try {
    const raw = localStorage.getItem(HIDDEN_GAMES_KEY);
    return new Set<string>(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set<string>();
  }
}

function hideGame(installPath: string) {
  const hidden = getHiddenGamePaths();
  hidden.add(installPath);
  localStorage.setItem(HIDDEN_GAMES_KEY, JSON.stringify([...hidden]));
}

function platformLabel(platform: string): string {
  switch (platform) {
    case "steam":
      return "Steam";
    case "epic":
      return "Epic Games";
    case "xbox":
      return "Xbox";
    case "riot":
      return "Riot Games";
    case "custom":
      return t("platformCustom");
    default:
      return platform;
  }
}

/// Taze taranan listeyle, zaten takip edilen (customGames) ama taramada
/// çıkmayan oyunları (örn. elle eklenmiş .exe'ler) birleştirir; böylece
/// hiçbir takip edilen oyun gözden kaybolmaz.
function mergeWithTracked(scanned: DiscoveredGame[]): DiscoveredGame[] {
  const scannedPaths = new Set(scanned.map((g) => g.install_path));
  const extraTracked = customGames.filter((g) => !scannedPaths.has(g.install_path));
  return [...scanned, ...extraTracked];
}

async function persistCustomGames() {
  try {
    await invoke("set_custom_games", { games: customGames });
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function setGamePowerMode(game: DiscoveredGame, mode: string) {
  const updated: DiscoveredGame = { ...game, power_mode: mode };
  const existingIndex = customGames.findIndex((g) => g.install_path === game.install_path);
  customGames =
    existingIndex >= 0
      ? customGames.map((g, i) => (i === existingIndex ? updated : g))
      : [...customGames, updated];

  try {
    await invoke("set_custom_games", { games: customGames });
    showToast(t("gameModeSaved", { name: game.name }), "success");
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function removeGameFromList(game: DiscoveredGame) {
  customGames = customGames.filter((g) => g.install_path !== game.install_path);
  await persistCustomGames();
  hideGame(game.install_path);
  lastRenderedGames = lastRenderedGames.filter((g) => g.install_path !== game.install_path);
  renderInstalledGames(lastRenderedGames);
  showToast(t("gameRemoved", { name: game.name }), "info");
}

/// Taramada/klasör eklemede görünen ama henüz takip listesinde olmayan
/// oyunları, kullanıcı hiçbir şey yapmasa da "Otomatik" modda (power_mode: "")
/// takip listesine ekler — böylece Autopilot genel şemayı hemen uygular.
async function autoTrackNewGames(games: DiscoveredGame[]) {
  const hidden = getHiddenGamePaths();
  const untracked = games.filter(
    (g) => !hidden.has(g.install_path) && !customGames.some((c) => c.install_path === g.install_path),
  );
  if (untracked.length === 0) return;

  customGames = [...customGames, ...untracked.map((g) => ({ ...g, power_mode: "" }))];
  await persistCustomGames();
}

function renderInstalledGames(games: DiscoveredGame[]) {
  const hidden = getHiddenGamePaths();
  const visibleGames = games.filter((g) => !hidden.has(g.install_path));
  lastRenderedGames = visibleGames;

  const container = $("#installed-games-list");
  container.innerHTML = "";

  if (visibleGames.length === 0) {
    const empty = document.createElement("span");
    empty.className = "muted";
    empty.textContent = t("noInstalledGamesFound");
    container.appendChild(empty);
    return;
  }

  visibleGames.forEach((game) => {
    const tracked = customGames.find((g) => g.install_path === game.install_path);

    const row = document.createElement("div");
    row.className = "installed-game-row";

    const info = document.createElement("div");
    info.className = "installed-game-info";
    const name = document.createElement("span");
    name.className = "installed-game-name";
    name.textContent = game.name;
    const platform = document.createElement("span");
    platform.className = "installed-game-platform";
    platform.textContent = platformLabel(game.platform);
    info.append(name, platform);

    const select = document.createElement("select");
    select.className = "installed-game-mode";

    const autoOption = document.createElement("option");
    autoOption.value = "";
    autoOption.textContent = t("modeAuto");
    select.appendChild(autoOption);

    (Object.keys(MODE_TITLES) as PowerMode[]).forEach((mode) => {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = MODE_TITLES[mode];
      select.appendChild(option);
    });

    select.value = tracked?.power_mode || "";

    const removeButton = document.createElement("button");
    removeButton.className = "installed-game-remove";
    removeButton.type = "button";
    removeButton.textContent = "✕";
    removeButton.title = t("removeGame");
    removeButton.addEventListener("click", () => void removeGameFromList(game));

    row.append(info, select, removeButton);
    container.appendChild(row);

    select.addEventListener("change", () => {
      void setGamePowerMode(game, select.value);
    });
  });
}

// ---------------------------------------------------------------------------
// Elle klasör/`.exe` ekleme — Steam/Epic/Xbox/Riot dışında kurulu bir
// oyunu, kullanıcının seçtiği klasördeki çalıştırılabilir dosyayı bularak
// ekler.
// ---------------------------------------------------------------------------

function promptExeChoice(exePaths: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "exe-picker-overlay";

    const panel = document.createElement("div");
    panel.className = "exe-picker-panel glass-card";

    const title = document.createElement("h3");
    title.textContent = t("chooseExeTitle");
    panel.appendChild(title);

    const list = document.createElement("div");
    list.className = "exe-picker-list";

    const finish = (result: string | null) => {
      overlay.remove();
      resolve(result);
    };

    exePaths.forEach((exePath) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "exe-picker-option";
      option.textContent = exePath.split(/[\\/]/).pop() ?? exePath;
      option.title = exePath;
      option.addEventListener("click", () => finish(exePath));
      list.appendChild(option);
    });

    panel.appendChild(list);

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "btn btn-ghost";
    cancelButton.textContent = t("cancel");
    cancelButton.addEventListener("click", () => finish(null));
    panel.appendChild(cancelButton);

    overlay.appendChild(panel);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(null);
    });
    document.body.appendChild(overlay);
  });
}

async function pickFolderAndAddGame() {
  let folder: string | string[] | null;
  try {
    folder = await open({ directory: true, multiple: false, title: t("chooseFolderTitle") });
  } catch (err) {
    showToast(String(err), "error");
    return;
  }
  if (!folder || Array.isArray(folder)) return;

  try {
    const exePaths = await invoke<string[]>("scan_folder_for_executables", { folder });
    if (exePaths.length === 0) {
      showToast(t("noExeFoundInFolder"), "error");
      return;
    }

    const chosenExe = exePaths.length === 1 ? exePaths[0] : await promptExeChoice(exePaths);
    if (!chosenExe) return;

    const exeFileName = chosenExe.split(/[\\/]/).pop() ?? chosenExe;
    const name = exeFileName.replace(/\.exe$/i, "");

    // install_path olarak seçilen klasörü (tek bir .exe'yi değil) kaydediyoruz:
    // birçok oyun/launcher, kullanıcının seçtiği .exe'den farklı bir alt
    // klasördeki gerçek oyun sürecini başlatır (örn. Riot Client). Otopilot
    // zaten Steam/Epic/Xbox taramasında olduğu gibi klasör öneki üzerinden
    // eşleştirme yapıyor, tam dosya yolu değil.
    const newGame: DiscoveredGame = {
      name,
      platform: "custom",
      install_path: folder,
      power_mode: "",
    };

    const hidden = getHiddenGamePaths();
    hidden.delete(newGame.install_path);
    localStorage.setItem(HIDDEN_GAMES_KEY, JSON.stringify([...hidden]));

    customGames = [...customGames.filter((g) => g.install_path !== newGame.install_path), newGame];
    await persistCustomGames();

    const merged = [...lastRenderedGames.filter((g) => g.install_path !== newGame.install_path), newGame];
    renderInstalledGames(merged);
    showToast(t("gameAddedManually", { name }), "success");
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function initInstalledGamesScan() {
  try {
    customGames = await invoke<DiscoveredGame[]>("get_custom_games");
  } catch {
    customGames = [];
  }
  renderInstalledGames(customGames);

  const scanButton = $<HTMLButtonElement>("#btn-scan-installed");
  scanButton.addEventListener("click", async () => {
    scanButton.disabled = true;
    try {
      const games = await invoke<DiscoveredGame[]>("scan_installed_games");
      const merged = mergeWithTracked(games);
      await autoTrackNewGames(merged);
      renderInstalledGames(merged);
      showToast(t("scanComplete"), "info");
    } catch (err) {
      showToast(t("installedGamesScanError", { err: String(err) }), "error");
    } finally {
      scanButton.disabled = false;
    }
  });

  $("#btn-add-folder").addEventListener("click", () => void pickFolderAndAddGame());
}

// ---------------------------------------------------------------------------
// Services tab
// ---------------------------------------------------------------------------

async function refreshServiceNames() {
  document.querySelectorAll<HTMLElement>("#service-list [data-service-id]").forEach((titleEl) => {
    const id = titleEl.dataset.serviceId;
    if (id) titleEl.textContent = serviceDisplayName(id);
  });
  document.querySelectorAll<HTMLElement>("#service-list [data-service-desc]").forEach((descEl) => {
    const id = descEl.dataset.serviceDesc;
    if (id) descEl.textContent = serviceDescription(id);
  });
}

async function initServicesTab() {
  const container = $("#service-list");
  const services = await invoke<string[]>("get_managed_services");

  for (const id of services) {
    const row = document.createElement("div");
    row.className = "glass-card row-setting service-row";

    const info = document.createElement("div");
    const title = document.createElement("h3");
    title.dataset.serviceId = id;
    title.textContent = serviceDisplayName(id);
    const description = document.createElement("p");
    description.className = "muted";
    description.dataset.serviceDesc = id;
    description.textContent = serviceDescription(id);
    const idTag = document.createElement("p");
    idTag.className = "service-id-tag";
    idTag.textContent = serviceTechNames(id);
    info.append(title, description, idTag);

    const switchLabel = document.createElement("label");
    switchLabel.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    const track = document.createElement("span");
    track.className = "switch-track";
    const thumb = document.createElement("span");
    thumb.className = "switch-thumb";
    track.appendChild(thumb);
    switchLabel.append(input, track);

    row.append(info, switchLabel);
    container.appendChild(row);

    try {
      input.checked = await invoke<boolean>("get_service_state", { name: id });
    } catch (err) {
      input.disabled = true;
      const errNote = document.createElement("p");
      errNote.className = "muted";
      errNote.textContent = t("serviceStateUnknown", { err: String(err) });
      info.appendChild(errNote);
    }

    input.addEventListener("change", () => {
      input.disabled = true;
      invoke("set_service_state", { name: id, enable: input.checked })
        .then(() => {
          const message = t(input.checked ? "serviceEnabled" : "serviceDisabled", {
            name: serviceDisplayName(id),
          });
          showToast(message, "success");
          logActivity(message);
        })
        .catch((err) => {
          input.checked = !input.checked;
          showToast(String(err), "error");
        })
        .finally(() => {
          input.disabled = false;
        });
    });
  }
}

// ---------------------------------------------------------------------------
// System health tab
// ---------------------------------------------------------------------------

interface ScheduledTaskInfo {
  name: string;
  schedule: string;
  last_run: string;
}

interface SystemAlertPayload {
  kind: "whea" | "nvidia_telemetry";
  message: string;
}

function setHealthBadge(visible: boolean) {
  document.querySelector('.nav-item[data-tab="health"]')?.classList.toggle("has-alert", visible);
}

async function refreshWhea() {
  const summary = $("#whea-summary");
  const list = $("#whea-list");
  list.replaceChildren();
  try {
    const entries = await invoke<string[]>("check_whea_errors");
    summary.textContent = entries.length ? t("healthWheaCount", { n: entries.length }) : t("healthWheaNone");
    for (const entry of entries) {
      const item = document.createElement("p");
      item.className = "health-entry";
      item.textContent = entry;
      list.appendChild(item);
    }
  } catch (err) {
    summary.textContent = t("healthScanFailed", { err: String(err) });
  }
}

async function refreshScheduledTasks() {
  const list = $("#task-list");
  list.replaceChildren();
  try {
    const tasks = await invoke<ScheduledTaskInfo[]>("scan_scheduled_tasks");
    if (tasks.length === 0) {
      const none = document.createElement("p");
      none.className = "muted";
      none.textContent = t("healthTasksNone");
      list.appendChild(none);
      return;
    }
    for (const task of tasks) {
      const row = document.createElement("div");
      row.className = "glass-card row-setting";

      const info = document.createElement("div");
      const title = document.createElement("h3");
      title.textContent = task.name;
      const schedule = document.createElement("p");
      schedule.className = "muted";
      schedule.textContent = `${task.schedule} · ${t("healthLastRun", { when: task.last_run })}`;
      info.append(title, schedule);

      const button = document.createElement("button");
      button.className = "btn btn-ghost";
      button.textContent = t("healthDisable");
      button.addEventListener("click", () => {
        button.disabled = true;
        invoke("disable_scheduled_task", { name: task.name })
          .then(() => {
            const message = t("healthDisabled", { name: task.name });
            showToast(message, "success");
            logActivity(message);
            row.remove();
          })
          .catch((err) => {
            button.disabled = false;
            showToast(String(err), "error");
          });
      });

      row.append(info, button);
      list.appendChild(row);
    }
  } catch (err) {
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = t("healthScanFailed", { err: String(err) });
    list.appendChild(note);
  }
}

async function refreshHealth() {
  await Promise.all([refreshWhea(), refreshScheduledTasks()]);
}

async function initHealthTab() {
  $("#btn-health-refresh").addEventListener("click", () => void refreshHealth());
  document.querySelector('.nav-item[data-tab="health"]')?.addEventListener("click", () => {
    setHealthBadge(false);
    void refreshHealth();
  });

  // Uygulama kayıtlı "Sistem Sağlığı" sekmesiyle açıldıysa menü tıklaması
  // olmayacağı için veriyi burada yükle.
  if (localStorage.getItem("gv-tab") === "health") void refreshHealth();

  await listen<SystemAlertPayload>("system-alert", (event) => {
    const { kind, message } = event.payload;
    const text =
      kind === "whea" ? t("healthAlertWhea", { n: message }) : t("healthAlertNvidia");
    showToast(text, "error");
    logActivity(text);
    if (document.querySelector('.tab-panel.active')?.getAttribute("data-panel") === "health") {
      void refreshHealth();
    } else {
      setHealthBadge(true);
    }
  });
}

// ---------------------------------------------------------------------------
// Help tab
// ---------------------------------------------------------------------------

async function initHelpTab() {
  try {
    const version = await getVersion();
    const el = document.getElementById("app-version");
    if (el) el.textContent = version;
  } catch {
    /* sürüm bilgisi alınamazsa sessizce geç */
  }

  $("#btn-open-log").addEventListener("click", () => {
    invoke("open_log_file").catch((err) => showToast(t("openLogError", { err: String(err) }), "error"));
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

window.addEventListener("DOMContentLoaded", () => {
  initLanguage();
  initTabs();
  initOnboardingCardSound();
  initThemeSettings();
  initSchemeCleanup();
  initRamCacheCleanup();
  void initAppSettingsTab();
  void initWindowControls();
  initDeviceType();
  initPowerModes();
  void initAutopilot();
  void initAutopilotEvents();
  void initAutopilotSchemes();
  void initLiveStats();
  void initInstalledGamesScan();
  void initServicesTab();
  void initHealthTab();
  void initHelpTab();
});
