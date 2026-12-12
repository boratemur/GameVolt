use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use sysinfo::System;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
use winreg::enums::HKEY_LOCAL_MACHINE;
#[cfg(target_os = "windows")]
use winreg::RegKey;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ---------------------------------------------------------------------------
// Power scheme GUIDs (Windows built-in power plans + power sub-group/settings)
// ---------------------------------------------------------------------------
const GUID_HIGH_PERFORMANCE: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
const GUID_BALANCED: &str = "381b4222-f694-41f0-9685-ff5bb260df2e";
const GUID_ULTIMATE_PERFORMANCE: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";

// GameVolt, Windows'un güç planları listesini kirletmemek için yalnızca iki
// özel şema kullanır: CPU eşiği değişen dört mod (Smart Dynamic/Stable
// High/Thermal Saver/Battery Saver) tek bir "GameVolt Performance" şemasını
// paylaşır ve her modda o şemanın üzerindeki değerler güncellenir; Esports
// Mode ise Ultimate Performance'ın çekirdek parklama gibi temelden farklı
// davranışları olduğu için ayrı bir şema olarak kalır.
const SCHEME_NAME_PERFORMANCE: &str = "GameVolt Performance";
const SCHEME_NAME_ESPORTS: &str = "GameVolt Esports Mode";

const SUB_PROCESSOR: &str = "54533251-82be-4824-96c1-47b60b740d00";
const SETTING_PROCTHROTTLEMAX: &str = "bc5038f7-23e0-4960-96da-33abaf5935ec";
const SETTING_PROCTHROTTLEMIN: &str = "893dee8e-2bef-41e0-89c6-b55d0929964c";
const SETTING_CPMINCORES: &str = "0cc5b647-c1df-4637-891a-dec35c318583";

// ---------------------------------------------------------------------------
// powercfg helpers
// ---------------------------------------------------------------------------

fn run_powercfg(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("powercfg");
    cmd.args(args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("powercfg çalıştırılamadı: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("powercfg {} başarısız oldu", args.join(" "))
        } else {
            stderr
        })
    }
}

fn set_active_scheme(guid: &str) -> Result<(), String> {
    run_powercfg(&["/setactive", guid]).map(|_| ())
}

/// AC (kablo) ve DC (pil) için ayrı maksimum işlemci eşiği uygular; masaüstü
/// PC'lerde DC değerinin pratik bir etkisi olmaz ama laptoplarda pil ömrünü
/// doğrudan etkiler.
fn set_processor_throttle_ac_dc(
    guid: &str,
    ac_max_percent: &str,
    dc_max_percent: &str,
    min_percent: &str,
) -> Result<(), String> {
    run_powercfg(&[
        "/setacvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_PROCTHROTTLEMAX,
        ac_max_percent,
    ])?;
    run_powercfg(&[
        "/setdcvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_PROCTHROTTLEMAX,
        dc_max_percent,
    ])?;
    run_powercfg(&[
        "/setacvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_PROCTHROTTLEMIN,
        min_percent,
    ])?;
    run_powercfg(&[
        "/setdcvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_PROCTHROTTLEMIN,
        min_percent,
    ])?;
    Ok(())
}

fn set_core_parking_min(guid: &str, min_cores_percent: &str) -> Result<(), String> {
    run_powercfg(&[
        "/setacvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_CPMINCORES,
        min_cores_percent,
    ])?;
    run_powercfg(&[
        "/setdcvalueindex",
        guid,
        SUB_PROCESSOR,
        SETTING_CPMINCORES,
        min_cores_percent,
    ])?;
    Ok(())
}

/// `powercfg /list` çıktısında "Power Scheme GUID: <guid>  (<isim>)" satırlarını arar.
fn find_scheme_guid_by_name(list_output: &str, name: &str) -> Option<String> {
    let needle = name.to_lowercase();
    for line in list_output.lines() {
        if line.to_lowercase().contains(&needle) {
            if let Some(start) = line.find("GUID:") {
                let rest = &line[start + 5..];
                let guid = rest.trim().split_whitespace().next().unwrap_or("");
                if guid.len() >= 32 {
                    return Some(guid.trim().to_string());
                }
            }
        }
    }
    None
}

/// Verilen görünen ada sahip bir GameVolt şeması bulur; yoksa `base_guid`
/// şemasını bir kez çoğaltıp o adla yeniden adlandırır ve GUID'ini döndürür.
/// Bu sayede her mod kendi bağımsız şemasına sahip olur ve modlar birbirinin
/// AC/DC ayarlarının üzerine yazmaz.
fn find_or_create_named_scheme(base_guid: &str, display_name: &str) -> Result<String, String> {
    let list = run_powercfg(&["/list"])?;

    if let Some(guid) = find_scheme_guid_by_name(&list, display_name) {
        return Ok(guid);
    }

    let duplicate_output = run_powercfg(&["/duplicatescheme", base_guid])?;
    let new_guid = duplicate_output
        .lines()
        .find_map(|line| {
            let idx = line.find("GUID:")?;
            let rest = &line[idx + 5..];
            let guid = rest.trim().split_whitespace().next()?;
            if guid.len() >= 32 {
                Some(guid.to_string())
            } else {
                None
            }
        })
        .ok_or_else(|| format!("{display_name} için güç şeması oluşturulamadı"))?;

    run_powercfg(&[
        "/changename",
        &new_guid,
        display_name,
        "GameVolt tarafından otomatik oluşturuldu",
    ])?;

    Ok(new_guid)
}

// ---------------------------------------------------------------------------
// Tauri commands: power modes
// ---------------------------------------------------------------------------

#[tauri::command]
fn set_power_mode(mode: String) -> Result<(), String> {
    match mode.as_str() {
        "smart_dynamic" => {
            let guid = find_or_create_named_scheme(GUID_HIGH_PERFORMANCE, SCHEME_NAME_PERFORMANCE)?;
            set_processor_throttle_ac_dc(&guid, "99", "90", "5")?;
            set_active_scheme(&guid)
        }
        "stable_high" => {
            let guid = find_or_create_named_scheme(GUID_HIGH_PERFORMANCE, SCHEME_NAME_PERFORMANCE)?;
            set_processor_throttle_ac_dc(&guid, "100", "100", "100")?;
            set_active_scheme(&guid)
        }
        "thermal_saver" => {
            let guid = find_or_create_named_scheme(GUID_HIGH_PERFORMANCE, SCHEME_NAME_PERFORMANCE)?;
            set_processor_throttle_ac_dc(&guid, "80", "60", "5")?;
            set_active_scheme(&guid)
        }
        "battery_saver" => {
            let guid = find_or_create_named_scheme(GUID_HIGH_PERFORMANCE, SCHEME_NAME_PERFORMANCE)?;
            set_processor_throttle_ac_dc(&guid, "70", "50", "5")?;
            set_active_scheme(&guid)
        }
        "esports_mode" => {
            let guid = find_or_create_named_scheme(GUID_ULTIMATE_PERFORMANCE, SCHEME_NAME_ESPORTS)?;
            set_processor_throttle_ac_dc(&guid, "100", "100", "100")?;
            set_core_parking_min(&guid, "100")?;
            set_active_scheme(&guid)
        }
        other => Err(format!("Bilinmeyen güç modu: {other}")),
    }
}

#[tauri::command]
fn get_active_power_scheme() -> Result<String, String> {
    run_powercfg(&["/getactivescheme"])
}

/// `powercfg /list` çıktısında adında "GameVolt" geçen tüm şemaları bulur
/// (eski sürümlerden kalan tek tek mod şemaları dahil).
fn find_all_gamevolt_scheme_guids(list_output: &str) -> Vec<String> {
    list_output
        .lines()
        .filter(|line| line.to_lowercase().contains("gamevolt"))
        .filter_map(|line| {
            let idx = line.find("GUID:")?;
            let rest = &line[idx + 5..];
            let guid = rest.trim().split_whitespace().next()?;
            if guid.len() >= 32 {
                Some(guid.to_string())
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
fn cleanup_gamevolt_schemes() -> Result<u32, String> {
    let list = run_powercfg(&["/list"])?;
    let guids = find_all_gamevolt_scheme_guids(&list);

    if guids.is_empty() {
        return Ok(0);
    }

    // Silinecek şemalardan biri aktifse önce güvenli bir plana geçilmeli,
    // aksi halde powercfg aktif şemayı silmeye izin vermez.
    let _ = set_active_scheme(GUID_BALANCED);

    let deleted = guids
        .iter()
        .filter(|guid| run_powercfg(&["/delete", guid]).is_ok())
        .count();

    Ok(deleted as u32)
}

// ---------------------------------------------------------------------------
// Tanılama günlüğü: bug'ları ve performans "spike"lerini (örn. otopilot
// taramasının anormal uzun sürmesi) kalıcı bir dosyaya yazar. Etkinlik
// Günlüğü (UI) yeniden başlatınca kaybolur ve en fazla 20 satır tutar; bu
// dosya kalıcıdır ve test sürecinde bir sorunun ne zaman/neden oluştuğunu
// geriye dönük incelemeye izin verir. AppHandle gerektirmez ki panic hook
// gibi henüz bir AppHandle'ın olmadığı yerlerden de çağrılabilsin.
// ---------------------------------------------------------------------------

fn log_file_path() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(base).join("com.gamevolt.dev").join("gamevolt.log")
}

fn log_line(level: &str, message: &str) {
    let path = log_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let timestamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    let line = format!("{timestamp} [{level}] {message}\n");

    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// Frontend'de gösterilen her hata toast'ını da bu günlüğe yazar (bkz.
/// main.ts'teki showToast) — böylece kullanıcı arayüzünde anlık görünüp
/// kaybolan hatalar da kalıcı olarak kayıt altına alınır.
#[tauri::command]
fn log_client_error(message: String) -> Result<(), String> {
    log_line("ERROR", &format!("[UI] {message}"));
    Ok(())
}

#[tauri::command]
fn open_log_file() -> Result<(), String> {
    let path = log_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if !path.exists() {
        fs::write(&path, "").map_err(|e| e.to_string())?;
    }
    tauri_plugin_opener::open_path(path.to_string_lossy().to_string(), None::<String>).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// RAM önbelleğini (Windows'un "standby list" olarak tuttuğu, kullanılmayan
// ama yeniden erişim için bellekte bekletilen sayfalar) boşaltma. Sysinternals'ın
// RAMMap'teki "Empty Standby List" özelliğiyle aynı NT API'yi kullanır. Bu
// çağrı GameVolt'un zaten her zaman Yönetici olarak çalışmasına dayanır;
// SeProfileSingleProcessPrivilege admin token'da mevcut ama varsayılan
// olarak etkin değildir, bu yüzden önce açıkça etkinleştirilmesi gerekir.
#[cfg(target_os = "windows")]
fn enable_privilege(name: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use winapi::um::errhandlingapi::GetLastError;
    use winapi::um::handleapi::CloseHandle;
    use winapi::um::processthreadsapi::{GetCurrentProcess, OpenProcessToken};
    use winapi::um::securitybaseapi::AdjustTokenPrivileges;
    use winapi::um::winbase::LookupPrivilegeValueW;
    use winapi::um::winnt::{
        LUID, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };

    // AdjustTokenPrivileges işlemi, token'da hiç bulunmayan bir ayrıcalık için
    // bile başarı (non-zero) döndürür; token'ın ayrıcalığı gerçekten aldığını
    // anlamanın tek yolu ERROR_NOT_ALL_ASSIGNED (1300) için GetLastError'a bakmak.
    // Bu, GameVolt yönetici olarak çalışmadığında (ör. `tauri dev`) sessizce
    // "başarılı" görünüp aslında hiçbir şey yapmamasını önler.
    const ERROR_NOT_ALL_ASSIGNED: u32 = 1300;

    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token) == 0 {
            return Err("OpenProcessToken başarısız oldu".to_string());
        }

        let wide_name: Vec<u16> = OsStr::new(name).encode_wide().chain(std::iter::once(0)).collect();
        let mut luid = LUID { LowPart: 0, HighPart: 0 };
        let lookup_ok = LookupPrivilegeValueW(null_mut(), wide_name.as_ptr(), &mut luid) != 0;
        if !lookup_ok {
            CloseHandle(token);
            return Err(format!("LookupPrivilegeValueW başarısız oldu ({name})"));
        }

        let mut privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };

        let adjust_ok = AdjustTokenPrivileges(
            token,
            0,
            &mut privileges,
            size_of::<TOKEN_PRIVILEGES>() as u32,
            null_mut(),
            null_mut(),
        ) != 0;
        let last_error = GetLastError();
        CloseHandle(token);

        if !adjust_ok {
            return Err("AdjustTokenPrivileges başarısız oldu".to_string());
        }
        if last_error == ERROR_NOT_ALL_ASSIGNED {
            return Err(
                "Bu özellik için Yönetici izni gerekiyor. GameVolt'u Yönetici olarak çalıştırdığından emin ol."
                    .to_string(),
            );
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
fn clear_ram_cache() -> Result<u64, String> {
    use ntapi::ntexapi::{MemoryPurgeStandbyList, NtSetSystemInformation, SystemMemoryListInformation};
    use std::mem::size_of;

    enable_privilege("SeProfileSingleProcessPrivilege")?;

    // Kullanıcıya gerçekten ne kadar bellek boşaldığını gösterebilmek için
    // işlem öncesi/sonrası "kullanılan RAM" değerini karşılaştırıyoruz.
    // Not: standby listesi zaten "kullanılabilir" sayıldığından bu fark bazen
    // küçük çıkabilir; bu Görev Yöneticisi'nin de gösterdiği gerçek davranıştır.
    let mut sys = System::new();
    sys.refresh_memory();
    let used_before = sys.used_memory();

    unsafe {
        let mut command = MemoryPurgeStandbyList;
        let status = NtSetSystemInformation(
            SystemMemoryListInformation,
            &mut command as *mut _ as *mut winapi::ctypes::c_void,
            size_of::<u32>() as u32,
        );
        if status < 0 {
            return Err(format!("NtSetSystemInformation başarısız oldu (0x{status:X})"));
        }
    }

    // Windows sayaçlarının güncellenmesi için kısa bir bekleme.
    std::thread::sleep(std::time::Duration::from_millis(300));
    sys.refresh_memory();
    let used_after = sys.used_memory();

    Ok(used_before.saturating_sub(used_after) / 1024 / 1024)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn clear_ram_cache() -> Result<u64, String> {
    Err("Bu özellik yalnızca Windows'ta kullanılabilir".to_string())
}

// ---------------------------------------------------------------------------
// Live system stats (CPU / RAM) broadcast every second
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
struct DiskInfo {
    name: String,
    mount_point: String,
    used_gb: f64,
    total_gb: f64,
    percent: f32,
}

#[derive(Clone, Serialize)]
struct ProcessInfo {
    pid: u32,
    name: String,
    cpu_percent: f32,
    ram_mb: u64,
}

#[derive(Clone, Serialize)]
struct SystemStats {
    cpu_usage: f32,
    ram_used_mb: u64,
    ram_total_mb: u64,
    ram_percent: f32,
    disk_used_gb: f64,
    disk_total_gb: f64,
    disk_percent: f32,
    disks: Vec<DiskInfo>,
    net_down_bytes_per_sec: u64,
    net_up_bytes_per_sec: u64,
    uptime_secs: u64,
    top_processes: Vec<ProcessInfo>,
}

const TOP_PROCESS_COUNT: usize = 5;

fn spawn_stats_broadcaster(app_handle: AppHandle) {
    std::thread::spawn(move || {
        let mut sys = System::new_all();
        let mut disks = sysinfo::Disks::new_with_refreshed_list();
        let mut networks = sysinfo::Networks::new_with_refreshed_list();

        loop {
            sys.refresh_cpu_usage();
            sys.refresh_memory();
            // Süreç listesini de her saniye tazeliyoruz, ancak yalnızca CPU/RAM
            // alanlarını (disk_usage/exe/tasks olmadan) isteyerek — bu arka plan
            // döngüsü sürekli çalıştığı için maliyeti mümkün olduğunca düşük tutuyoruz.
            sys.refresh_processes_specifics(
                sysinfo::ProcessesToUpdate::All,
                true,
                sysinfo::ProcessRefreshKind::nothing().with_cpu().with_memory(),
            );
            disks.refresh(false);
            networks.refresh(true);

            let total = sys.total_memory();
            let used = sys.used_memory();
            let ram_percent = if total > 0 {
                used as f32 / total as f32 * 100.0
            } else {
                0.0
            };

            // Çıkarılabilir (USB vb.) sürücüler hariç, sabit disklerin
            // toplam/kullanılan alanını topluyoruz — "Disk" göstergesi
            // kullanıcının asıl depolamasını yansıtsın diye.
            let fixed_disks: Vec<_> = disks.list().iter().filter(|d| !d.is_removable()).collect();
            let (disk_total, disk_available) = fixed_disks
                .iter()
                .fold((0u64, 0u64), |(total, available), d| {
                    (total + d.total_space(), available + d.available_space())
                });
            let disk_total_gb = disk_total as f64 / 1024.0 / 1024.0 / 1024.0;
            let disk_used_gb = (disk_total.saturating_sub(disk_available)) as f64 / 1024.0 / 1024.0 / 1024.0;
            let disk_percent = if disk_total > 0 {
                (disk_total - disk_available) as f32 / disk_total as f32 * 100.0
            } else {
                0.0
            };

            let mut disk_infos: Vec<DiskInfo> = fixed_disks
                .iter()
                .map(|d| {
                    let total_space = d.total_space();
                    let available_space = d.available_space();
                    let name = d.name().to_string_lossy().to_string();
                    let mount_point = d.mount_point().to_string_lossy().to_string();
                    DiskInfo {
                        name: if name.is_empty() { mount_point.clone() } else { name },
                        mount_point,
                        used_gb: (total_space.saturating_sub(available_space)) as f64 / 1024.0 / 1024.0 / 1024.0,
                        total_gb: total_space as f64 / 1024.0 / 1024.0 / 1024.0,
                        percent: if total_space > 0 {
                            (total_space - available_space) as f32 / total_space as f32 * 100.0
                        } else {
                            0.0
                        },
                    }
                })
                .collect();
            disk_infos.sort_by(|a, b| a.mount_point.cmp(&b.mount_point));

            // `received()`/`transmitted()` son refresh'ten bu yana geçen
            // baytları verir; döngü saniyede bir çalıştığı için bu değer
            // doğrudan bayt/sn hızına karşılık geliyor.
            let (net_down, net_up) = networks.list().values().fold((0u64, 0u64), |(down, up), data| {
                (down + data.received(), up + data.transmitted())
            });

            // Süreç CPU kullanımı sysinfo'da çekirdek sayısına göre normalize
            // edilmediğinden (4 çekirdeği dolduran bir süreç %400 gösterebilir),
            // Görev Yöneticisi'ndeki gibi "toplam sistem yüzdesi" elde etmek için
            // çekirdek sayısına bölüyoruz.
            let num_cpus = sys.cpus().len().max(1) as f32;
            let mut top_processes: Vec<ProcessInfo> = sys
                .processes()
                .values()
                .map(|p| ProcessInfo {
                    pid: p.pid().as_u32(),
                    name: p.name().to_string_lossy().to_string(),
                    cpu_percent: p.cpu_usage() / num_cpus,
                    ram_mb: p.memory() / 1024 / 1024,
                })
                .collect();
            top_processes.sort_by(|a, b| b.cpu_percent.partial_cmp(&a.cpu_percent).unwrap_or(std::cmp::Ordering::Equal));
            top_processes.truncate(TOP_PROCESS_COUNT);

            let stats = SystemStats {
                cpu_usage: sys.global_cpu_usage(),
                ram_used_mb: used / 1024 / 1024,
                ram_total_mb: total / 1024 / 1024,
                ram_percent,
                disk_used_gb,
                disk_total_gb,
                disk_percent,
                disks: disk_infos,
                net_down_bytes_per_sec: net_down,
                net_up_bytes_per_sec: net_up,
                uptime_secs: System::uptime(),
                top_processes,
            };

            let _ = app_handle.emit("sys-stats", stats);
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

// ---------------------------------------------------------------------------
// Autopilot: tanınan oyun süreçlerini algılayıp otomatik Esports Mode uygular
// ---------------------------------------------------------------------------

struct AutopilotState(Mutex<bool>);

#[derive(Clone, Serialize)]
struct AutopilotEvent {
    process_name: String,
    display_name: String,
    applied: bool,
    power_mode: Option<String>,
}

/// Autopilot'un iki genel şeması: bir oyun tespit edildiğinde ve hiçbir
/// takip edilen oyun çalışmadığında (boşta) hangi performans moduna
/// geçileceği. Oyuna özel bir mod seçilmemişse (DiscoveredGame.power_mode
/// boşsa, yani Oyunlar sekmesinde "Otomatik" durumundaysa) `game_mode`
/// kullanılır.
#[derive(Clone, Serialize, Deserialize)]
struct AutopilotSettings {
    game_mode: String,
    idle_mode: String,
}

impl Default for AutopilotSettings {
    fn default() -> Self {
        Self {
            game_mode: "esports_mode".to_string(),
            idle_mode: "smart_dynamic".to_string(),
        }
    }
}

struct AutopilotSettingsState(Mutex<AutopilotSettings>);

fn autopilot_settings_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("autopilot_settings.json"))
}

#[tauri::command]
fn get_autopilot_settings(state: State<AutopilotSettingsState>) -> Result<AutopilotSettings, String> {
    state.0.lock().map(|settings| settings.clone()).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autopilot_settings(
    app: AppHandle,
    state: State<AutopilotSettingsState>,
    settings: AutopilotSettings,
) -> Result<(), String> {
    let path = autopilot_settings_file_path(&app)?;
    let content = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, content).map_err(|e| e.to_string())?;

    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = settings;
    Ok(())
}

/// Pencere kapatma (X) davranışı: açıkken pencere sistem tepsisine
/// küçülür (uygulama arka planda çalışmaya devam eder), kapalıyken
/// pencereyi kapatmak uygulamayı tamamen sonlandırır.
#[derive(Clone, Serialize, Deserialize)]
struct AppSettings {
    close_to_tray: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self { close_to_tray: true }
    }
}

struct AppSettingsState(Mutex<AppSettings>);

fn app_settings_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("app_settings.json"))
}

#[tauri::command]
fn get_app_settings(state: State<AppSettingsState>) -> Result<AppSettings, String> {
    state.0.lock().map(|settings| settings.clone()).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_app_settings(app: AppHandle, state: State<AppSettingsState>, settings: AppSettings) -> Result<(), String> {
    let path = app_settings_file_path(&app)?;
    let content = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, content).map_err(|e| e.to_string())?;

    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = settings;
    Ok(())
}

/// Windows açılışında otomatik başlatma. GameVolt artık her zaman Yönetici
/// olarak çalıştığı için (bkz. windows/app.manifest) basit bir kayıt defteri
/// Run girdisi işe yaramaz: Windows, yükseltme gerektiren bir uygulamayı
/// oturum açılışında UAC istemi göstermeden başlatmaz, bu yüzden Run
/// anahtarındaki girdi sessizce çalışmaz. Bunun yerine "En Yüksek Yetkiyle
/// Çalıştır" işaretli bir Görev Zamanlayıcı görevi kullanıyoruz; Windows bu
/// tür görevleri oturum açılışında UAC istemi göstermeden yükseltilmiş
/// olarak başlatabiliyor.
const AUTOSTART_TASK_NAME: &str = "GameVolt Autostart";

fn run_schtasks(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("schtasks");
    cmd.args(args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("schtasks çalıştırılamadı: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("schtasks {} başarısız oldu", args.join(" "))
        } else {
            stderr
        })
    }
}

#[tauri::command]
fn get_autostart_enabled() -> Result<bool, String> {
    Ok(run_schtasks(&["/Query", "/TN", AUTOSTART_TASK_NAME]).is_ok())
}

#[tauri::command]
fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    if enabled {
        let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
        let tr_value = format!("\"{}\"", exe_path.to_string_lossy());
        run_schtasks(&[
            "/Create",
            "/F",
            "/RL",
            "HIGHEST",
            "/SC",
            "ONLOGON",
            "/TN",
            AUTOSTART_TASK_NAME,
            "/TR",
            &tr_value,
        ])
        .map(|_| ())
    } else {
        // Görev zaten yoksa da hedef durum (autostart kapalı) sağlanmış
        // demektir, bu yüzden silme hatasını görmezden geçiyoruz.
        let _ = run_schtasks(&["/Delete", "/F", "/TN", AUTOSTART_TASK_NAME]);
        Ok(())
    }
}

/// Autopilot artık sabit bir oyun listesi değil, kullanıcının Steam/Epic/
/// Xbox/Riot taramasından bulduğu ve varsayılan olarak "Otomatik" (genel
/// `game_mode` şemasını kullanan) takip listesini izler. Bu oyunların
/// .exe adını bilmediğimiz için, çalışan süreçlerin YOLUNA bakıp kurulum
/// klasörünün/dosyasının içinde olan var mı diye kontrol ediyoruz. Takip
/// edilen hiçbir oyun çalışmıyorsa, yapılandırılmış `idle_mode`'a geçilir.
/// Karşılaştırmadan önce yol ayracını normalleştirir: Riot Client'ın
/// `RiotClientInstalls.json`'da kaydettiği yollar "/" kullanıyor (örn.
/// "C:/Riot Games/VALORANT/live"), ama Windows'ta çalışan bir sürecin
/// gerçek exe yolu her zaman "\" ile gelir — bu ikisi normalleştirilmeden
/// karşılaştırılırsa `starts_with` hiçbir zaman eşleşmez.
fn normalize_path_for_match(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

/// Bir otopilot tarama turunun bu süreden uzun sürmesi günlüğe "SPIKE"
/// olarak yazılır — oyun içinde hissedilen kare düşüşlerinin bu tarama
/// yüzünden mi yoksa başka bir sebepten mi olduğunu geriye dönük ayırt
/// edebilmek için.
const AUTOPILOT_SPIKE_THRESHOLD_MS: u128 = 20;

fn spawn_autopilot_watcher(app_handle: AppHandle) {
    std::thread::spawn(move || {
        let mut sys = System::new_all();
        let mut active_custom_games: HashSet<String> = HashSet::new();
        let mut idle_mode_applied = false;
        let mut diag_tick: u32 = 0;

        loop {
            std::thread::sleep(Duration::from_secs(3));
            let iteration_start = Instant::now();

            // Varsayılan `refresh_processes` exe yolunu yenilemez; watcher
            // başladıktan sonra açılan oyunların `exe()` değeri None kalır ve
            // asla tespit edilmez. Yol yalnızca henüz bilinmiyorsa okunur.
            sys.refresh_processes_specifics(
                sysinfo::ProcessesToUpdate::All,
                true,
                sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::OnlyIfNotSet),
            );
            let refresh_elapsed_ms = iteration_start.elapsed().as_millis();

            let custom_games = app_handle
                .state::<CustomGamesState>()
                .0
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();

            let enabled = app_handle
                .state::<AutopilotState>()
                .0
                .lock()
                .map(|guard| *guard)
                .unwrap_or(false);

            let settings = app_handle
                .state::<AutopilotSettingsState>()
                .0
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();

            let mut any_game_running = false;

            for game in &custom_games {
                let install_path_lower = normalize_path_for_match(&game.install_path);
                let is_running = sys.processes().values().any(|p| {
                    p.exe()
                        .map(|exe_path| {
                            normalize_path_for_match(&exe_path.to_string_lossy()).starts_with(&install_path_lower)
                        })
                        .unwrap_or(false)
                });
                if is_running {
                    any_game_running = true;
                }
                let was_active = active_custom_games.contains(&game.install_path);

                if is_running && !was_active {
                    log_line("INFO", &format!("Autopilot oyunu algıladı: {}", game.name));
                    active_custom_games.insert(game.install_path.clone());

                    let mode = if game.power_mode.is_empty() {
                        settings.game_mode.clone()
                    } else {
                        game.power_mode.clone()
                    };

                    let mut applied_mode = None;
                    if enabled {
                        match set_power_mode(mode.clone()) {
                            Ok(()) => applied_mode = Some(mode),
                            Err(err) => {
                                log_line("ERROR", &format!("Güç modu uygulanamadı ({mode}): {err}"));
                                let _ = app_handle.emit("autopilot-apply-failed", err);
                            }
                        }
                    }

                    let _ = app_handle.emit(
                        "autopilot-game-detected",
                        AutopilotEvent {
                            process_name: game.install_path.clone(),
                            display_name: game.name.clone(),
                            applied: applied_mode.is_some(),
                            power_mode: applied_mode,
                        },
                    );
                } else if !is_running && was_active {
                    active_custom_games.remove(&game.install_path);
                    let _ = app_handle.emit("autopilot-game-closed", game.name.clone());
                }
            }

            // Boşta (idle) geçişi: takip edilen hiçbir oyun çalışmıyorsa ve
            // az önce (veya başlangıçta) bir geçiş olmadıysa, yapılandırılmış
            // boşta şemasına bir kez geç. Bu, her 3 saniyede tekrar tekrar
            // aynı şemayı uygulamayı önler.
            if any_game_running {
                idle_mode_applied = false;
            } else if !idle_mode_applied {
                idle_mode_applied = true;
                if enabled {
                    match set_power_mode(settings.idle_mode.clone()) {
                        Ok(()) => {
                            let _ = app_handle.emit("autopilot-idle", settings.idle_mode.clone());
                        }
                        Err(err) => {
                            log_line(
                                "ERROR",
                                &format!("Boşta modu uygulanamadı ({}): {err}", settings.idle_mode),
                            );
                            let _ = app_handle.emit("autopilot-apply-failed", err);
                        }
                    }
                }
            }

            // Teşhis: yolu okunamayan süreçler oyun olabilir ama eşleşemez.
            // Yaklaşık 5 dakikada bir sayıyı ve ilk birkaç adını günlüğe yaz.
            diag_tick += 1;
            if diag_tick % 100 == 1 {
                let unresolved: Vec<String> = sys
                    .processes()
                    .values()
                    .filter(|p| p.exe().is_none())
                    .map(|p| p.name().to_string_lossy().to_string())
                    .collect();
                log_line(
                    "INFO",
                    &format!(
                        "Autopilot: {} süreçten {} tanesinin exe yolu okunamadı: {}",
                        sys.processes().len(),
                        unresolved.len(),
                        unresolved.iter().take(15).cloned().collect::<Vec<_>>().join(", ")
                    ),
                );
            }

            let total_elapsed_ms = iteration_start.elapsed().as_millis();
            if total_elapsed_ms > AUTOPILOT_SPIKE_THRESHOLD_MS {
                log_line(
                    "SPIKE",
                    &format!(
                        "Otopilot taraması {total_elapsed_ms}ms sürdü (süreç yenileme: {refresh_elapsed_ms}ms, {} süreç, {} takip edilen oyun)",
                        sys.processes().len(),
                        custom_games.len(),
                    ),
                );
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Yüklü oyun taraması: Steam / Epic Games / Xbox (Game Pass) kütüphanelerini
// tarayıp kullanıcının seçebileceği bir liste sunar. Seçilen oyunlar diske
// kaydedilir; Autopilot bunları .exe adına değil, çalışan sürecin YOLUNA
// bakarak (kurulum klasörünün içinde mi) izler — bu sayede hangi .exe
// olduğunu önceden bilmemize gerek kalmaz.
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
struct DiscoveredGame {
    name: String,
    platform: String,
    install_path: String,
    /// Kullanıcının bu oyuna atadığı performans modu (örn. "esports_mode");
    /// taze taranmış ama henüz seçilmemiş oyunlarda boş kalır.
    #[serde(default)]
    power_mode: String,
}

struct CustomGamesState(Mutex<Vec<DiscoveredGame>>);

#[cfg(target_os = "windows")]
fn steam_install_path() -> Option<PathBuf> {
    if let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\WOW6432Node\\Valve\\Steam") {
        if let Ok(path) = key.get_value::<String, _>("InstallPath") {
            let path = PathBuf::from(path);
            if path.exists() {
                return Some(path);
            }
        }
    }

    for candidate in ["C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam"] {
        let path = PathBuf::from(candidate);
        if path.exists() {
            return Some(path);
        }
    }

    None
}

#[cfg(not(target_os = "windows"))]
fn steam_install_path() -> Option<PathBuf> {
    None
}

/// `libraryfolders.vdf` basit bir anahtar-değer formatıdır; tam bir VDF
/// ayrıştırıcı yazmak yerine "path" anahtarlı satırları arayan hafif bir
/// yaklaşım yeterli.
fn parse_steam_library_paths(steam_path: &Path) -> Vec<PathBuf> {
    let mut libraries = vec![steam_path.to_path_buf()];
    let vdf_path = steam_path.join("steamapps").join("libraryfolders.vdf");

    if let Ok(content) = fs::read_to_string(&vdf_path) {
        for line in content.lines() {
            let trimmed = line.trim();
            if !trimmed.starts_with("\"path\"") {
                continue;
            }
            let Some(value) = trimmed.split('"').nth(3) else {
                continue;
            };
            let lib_path = PathBuf::from(value.replace("\\\\", "\\"));
            if lib_path.exists() && !libraries.contains(&lib_path) {
                libraries.push(lib_path);
            }
        }
    }

    libraries
}

fn scan_steam_games() -> Vec<DiscoveredGame> {
    let Some(steam_path) = steam_install_path() else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for library in parse_steam_library_paths(&steam_path) {
        let common_dir = library.join("steamapps").join("common");
        let Ok(entries) = fs::read_dir(&common_dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            games.push(DiscoveredGame {
                name: name.to_string(),
                platform: "steam".to_string(),
                install_path: path.to_string_lossy().to_string(),
                power_mode: String::new(),
            });
        }
    }

    games
}

fn scan_epic_games() -> Vec<DiscoveredGame> {
    let manifests_dir = PathBuf::from("C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests");
    let Ok(entries) = fs::read_dir(&manifests_dir) else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("item") {
            continue;
        }

        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else {
            continue;
        };

        let name = json.get("DisplayName").and_then(|v| v.as_str());
        let install_location = json.get("InstallLocation").and_then(|v| v.as_str());

        if let (Some(name), Some(install_location)) = (name, install_location) {
            if Path::new(install_location).exists() {
                games.push(DiscoveredGame {
                    name: name.to_string(),
                    platform: "epic".to_string(),
                    install_path: install_location.to_string(),
                    power_mode: String::new(),
                });
            }
        }
    }

    games
}

fn scan_xbox_games() -> Vec<DiscoveredGame> {
    let mut games = Vec::new();

    for drive in ["C", "D", "E", "F"] {
        let base = PathBuf::from(format!("{drive}:\\XboxGames"));
        let Ok(entries) = fs::read_dir(&base) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            games.push(DiscoveredGame {
                name: name.to_string(),
                platform: "xbox".to_string(),
                install_path: path.to_string_lossy().to_string(),
                power_mode: String::new(),
            });
        }
    }

    games
}

/// Riot Client, yüklü oyunlarını `RiotClientInstalls.json` içindeki
/// "associated_client" alanında klasör yolu -> istemci kimliği eşlemesi
/// olarak tutar (örn. "C:\\Riot Games\\VALORANT\\live/": "rc_live"). Bu
/// format resmi olarak belgelenmediği için burası "en iyi çaba" ile
/// yazıldı: format uyuşmazsa sessizce boş liste döner, hata vermez.
fn scan_riot_games() -> Vec<DiscoveredGame> {
    let installs_path = PathBuf::from("C:\\ProgramData\\Riot Games\\RiotClientInstalls.json");
    let Ok(content) = fs::read_to_string(&installs_path) else {
        return Vec::new();
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else {
        return Vec::new();
    };
    let Some(associated) = json.get("associated_client").and_then(|v| v.as_object()) else {
        return Vec::new();
    };

    let mut games = Vec::new();
    for raw_path in associated.keys() {
        let trimmed = raw_path.trim_end_matches(['/', '\\']);
        let path = PathBuf::from(trimmed);
        if !path.exists() {
            continue;
        }

        let components: Vec<&str> = trimmed.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
        let Some(&last) = components.last() else {
            continue;
        };
        // "live"/"pbe" bir sürüm kanalı alt klasörüdür, gerçek oyun adı
        // bundan önceki bileşendir (örn. ".../VALORANT/live" -> "VALORANT").
        let name = if last.eq_ignore_ascii_case("live") || last.eq_ignore_ascii_case("pbe") {
            components
                .get(components.len().saturating_sub(2))
                .copied()
                .unwrap_or(last)
        } else {
            last
        };

        games.push(DiscoveredGame {
            name: name.to_string(),
            platform: "riot".to_string(),
            install_path: trimmed.to_string(),
            power_mode: String::new(),
        });
    }

    games
}

/// EA app / Origin oyunları kurulumda `HKLM\SOFTWARE\WOW6432Node\EA Games\<oyun>`
/// altına "Install Dir" değerini yazar.
#[cfg(target_os = "windows")]
fn scan_ea_games() -> Vec<DiscoveredGame> {
    let mut games = Vec::new();
    let Ok(root) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\WOW6432Node\\EA Games") else {
        return games;
    };
    for sub in root.enum_keys().flatten() {
        let Ok(key) = root.open_subkey(&sub) else { continue };
        let Ok(dir) = key.get_value::<String, _>("Install Dir") else { continue };
        let trimmed = dir.trim().trim_end_matches(['/', '\\']);
        if trimmed.is_empty() || !Path::new(trimmed).exists() {
            continue;
        }
        games.push(DiscoveredGame {
            name: sub,
            platform: "ea".to_string(),
            install_path: trimmed.to_string(),
            power_mode: String::new(),
        });
    }
    games
}

#[cfg(not(target_os = "windows"))]
fn scan_ea_games() -> Vec<DiscoveredGame> {
    Vec::new()
}

#[tauri::command]
fn scan_installed_games() -> Vec<DiscoveredGame> {
    let mut games = scan_steam_games();
    games.extend(scan_ea_games());
    games.extend(scan_epic_games());
    games.extend(scan_xbox_games());
    games.extend(scan_riot_games());
    games
}

/// Klasörü ve en fazla 2 seviye altını tarayıp bulunan .exe dosyalarının
/// tam yollarını döndürür — kullanıcının Steam/Epic/Xbox dışında kurulu bir
/// oyunu (örn. bağımsız bir installer'la kurulmuş) elle eklemesi için.
fn scan_dir_for_exes(dir: &Path, depth: u8, results: &mut Vec<String>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            scan_dir_for_exes(&path, depth - 1, results);
        } else if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false) {
            results.push(path.to_string_lossy().to_string());
        }
    }
}

#[tauri::command]
fn scan_folder_for_executables(folder: String) -> Result<Vec<String>, String> {
    let dir = PathBuf::from(&folder);
    if !dir.is_dir() {
        return Err(format!("Klasör bulunamadı: {folder}"));
    }

    let mut results = Vec::new();
    scan_dir_for_exes(&dir, 2, &mut results);
    Ok(results)
}

fn custom_games_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("custom_games.json"))
}

#[tauri::command]
fn get_custom_games(state: State<CustomGamesState>) -> Result<Vec<DiscoveredGame>, String> {
    state.0.lock().map(|games| games.clone()).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_custom_games(
    app: AppHandle,
    state: State<CustomGamesState>,
    games: Vec<DiscoveredGame>,
) -> Result<(), String> {
    let path = custom_games_file_path(&app)?;
    let content = serde_json::to_string_pretty(&games).map_err(|e| e.to_string())?;
    fs::write(&path, content).map_err(|e| e.to_string())?;

    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = games;
    Ok(())
}

#[tauri::command]
fn set_autopilot_enabled(enabled: bool, state: State<AutopilotState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = enabled;
    Ok(())
}

#[tauri::command]
fn get_autopilot_enabled(state: State<AutopilotState>) -> Result<bool, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    Ok(*guard)
}

// ---------------------------------------------------------------------------
// Services: seçili Windows arka plan servislerini aç/kapat (Yönetici gerektirir)
// ---------------------------------------------------------------------------

// Her giriş bir grup kimliği ve o gruba ait gerçek Windows servis adlarından
// oluşur; ör. "xbox_services" kullanıcıya TEK bir anahtar gibi görünür ama
// arkada 4 ayrı Xbox servisini birlikte aç/kapatır. Görünen adlar/açıklamalar
// frontend'deki çeviri sözlüğünden geliyor, burada sadece grup->servis
// eşlemesi tutuluyor.
const MANAGED_SERVICES: &[(&str, &[&str])] = &[
    ("sysmain", &["SysMain"]),
    ("wsearch", &["WSearch"]),
    ("diagtrack", &["DiagTrack"]),
    (
        "xbox_services",
        &["XblAuthManager", "XblGameSave", "XboxNetApiSvc", "XboxGipSvc"],
    ),
    ("delivery_optimization", &["DoSvc"]),
    ("bits", &["BITS"]),
    ("nvidia_telemetry", &["NvTelemetryContainer", "NvContainerLocalSystem"]),
];

fn service_names_for(group_id: &str) -> Option<&'static [&'static str]> {
    MANAGED_SERVICES
        .iter()
        .find(|(id, _)| *id == group_id)
        .map(|(_, names)| *names)
}

fn run_sc(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("sc");
    cmd.args(args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("sc.exe çalıştırılamadı: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if output.status.success() {
        Ok(stdout)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            "sc.exe komutu başarısız oldu (Yönetici izni gerekebilir)".to_string()
        })
    }
}

#[tauri::command]
fn get_managed_services() -> Vec<String> {
    MANAGED_SERVICES.iter().map(|(id, _)| id.to_string()).collect()
}

#[tauri::command]
fn get_service_state(name: String) -> Result<bool, String> {
    let service_names =
        service_names_for(&name).ok_or_else(|| format!("Bilinmeyen servis grubu: {name}"))?;

    // Grup "çalışıyor" sayılır: içindeki servislerden en az biri çalışıyorsa.
    for service_name in service_names {
        let output = run_sc(&["query", service_name])?;
        if output.to_uppercase().contains("RUNNING") {
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
fn set_service_state(name: String, enable: bool) -> Result<(), String> {
    let service_names =
        service_names_for(&name).ok_or_else(|| format!("Bilinmeyen servis grubu: {name}"))?;

    for service_name in service_names {
        if enable {
            run_sc(&["config", service_name, "start=", "auto"])?;
            let _ = run_sc(&["start", service_name]);
        } else {
            let _ = run_sc(&["stop", service_name]);
            run_sc(&["config", service_name, "start=", "demand"])?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Sistem sağlığı: WHEA donanım hataları + sık tetiklenen zamanlanmış görevler
// ---------------------------------------------------------------------------

/// Çıktısını UTF-8 olarak okumak için komutu `cmd /C chcp 65001` üzerinden
/// çalıştırır (yerelleştirilmiş Windows'ta OEM kod sayfası bozuk karakter üretir).
fn run_utf8_shell(command_line: &str) -> Result<String, String> {
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", &format!("chcp 65001>nul & {command_line}")]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Komut çalıştırılamadı: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Err(if !stderr.is_empty() { stderr } else { stdout })
    }
}

/// Son 10 WHEA-Logger kaydını döner; her eleman tek bir olay girdisidir.
/// Hata yoksa boş liste döner.
#[tauri::command]
fn check_whea_errors() -> Result<Vec<String>, String> {
    let mut cmd = Command::new("wevtutil");
    cmd.args([
        "qe",
        "System",
        "/q:*[System[Provider[@Name='Microsoft-Windows-WHEA-Logger']]]",
        "/c:10",
        "/rd:true",
        "/f:text",
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("wevtutil çalıştırılamadı: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "wevtutil başarısız oldu (Yönetici izni gerekebilir)".to_string()
        } else {
            stderr
        });
    }

    Ok(parse_whea_output(&String::from_utf8_lossy(&output.stdout)))
}

/// `/f:text` çıktısı "Event[n]:" başlıklarıyla ayrılmış bloklardan oluşur.
/// Her blok için Date + Description'ın ilk satırı tek bir özet satıra indirilir.
fn parse_whea_output(text: &str) -> Vec<String> {
    let mut entries: Vec<String> = Vec::new();
    let mut date = String::new();
    let mut description = String::new();
    let mut in_description = false;
    let mut in_event = false;

    let flush = |date: &mut String, description: &mut String, entries: &mut Vec<String>| {
        if !date.is_empty() || !description.is_empty() {
            entries.push(format!("{} — {}", date.trim(), description.trim()));
        }
        date.clear();
        description.clear();
    };

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Event[") {
            if in_event {
                flush(&mut date, &mut description, &mut entries);
            }
            in_event = true;
            in_description = false;
        } else if let Some(rest) = trimmed.strip_prefix("Date:") {
            date = rest.trim().to_string();
            in_description = false;
        } else if let Some(rest) = trimmed.strip_prefix("Description:") {
            description = rest.trim().to_string();
            in_description = true;
        } else if in_description && description.is_empty() && !trimmed.is_empty() {
            // "Description:" satırının altındaki ilk dolu satırı al.
            description = trimmed.to_string();
            in_description = false;
        }
    }
    if in_event {
        flush(&mut date, &mut description, &mut entries);
    }
    entries
}

#[derive(Serialize, Clone)]
struct ScheduledTaskInfo {
    name: String,
    schedule: String,
    last_run: String,
}

/// RFC4180 uyumlu tek satırlık CSV ayrıştırıcı (tırnak içi virgül ve "" kaçışı).
fn parse_csv_records(text: &str) -> Vec<Vec<String>> {
    let mut records = Vec::new();
    let mut record: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();

    while let Some(c) = chars.next() {
        match (c, in_quotes) {
            ('"', true) => {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            }
            ('"', false) => in_quotes = true,
            (',', false) => record.push(std::mem::take(&mut field)),
            ('\r', false) => {}
            ('\n', false) => {
                record.push(std::mem::take(&mut field));
                records.push(std::mem::take(&mut record));
            }
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !record.is_empty() {
        record.push(field);
        records.push(record);
    }
    records
}

/// "0 Hour(s), 30 Minute(s)" / "0 Saat, 30 Dakika" gibi (yerelleştirilmiş)
/// metinden toplam dakikayı çıkarır. Tekrar yoksa None.
fn parse_repeat_minutes(text: &str) -> Option<u32> {
    let lower = text.to_lowercase();
    let mut total: u32 = 0;
    let mut found = false;
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();
    let mut i = 0;
    while i < tokens.len() {
        if let Ok(n) = tokens[i].parse::<u32>() {
            if let Some(unit) = tokens.get(i + 1) {
                let mult = if unit.starts_with("hour") || unit.starts_with("saat") {
                    Some(60)
                } else if unit.starts_with("min") || unit.starts_with("dak") {
                    Some(1)
                } else if unit.starts_with("day") || unit.starts_with("gün") || unit.starts_with("gun") {
                    Some(1440)
                } else if unit.starts_with("sec") || unit.starts_with("san") {
                    Some(0)
                } else {
                    None
                };
                if let Some(m) = mult {
                    total = total.saturating_add(n.saturating_mul(m));
                    found = true;
                    i += 1;
                }
            }
        }
        i += 1;
    }
    if found && total > 0 {
        Some(total)
    } else {
        None
    }
}

/// Saatlik veya daha sık tetiklenen (günde birden fazla) zamanlanmış görevleri
/// listeler. `\Microsoft\Windows\` altındaki sistem görevleri güvenlik için
/// hariç tutulur.
#[tauri::command]
fn scan_scheduled_tasks() -> Result<Vec<ScheduledTaskInfo>, String> {
    let raw = run_utf8_shell("schtasks /query /fo CSV /v")?;
    let records = parse_csv_records(&raw);

    // `schtasks /v` kolon başlıkları dile göre değişir, bu yüzden sabit sırayı
    // kullanıyoruz: 1 TaskName, 5 Last Run Time, 11 Scheduled Task State,
    // 17 Schedule, 18 Schedule Type, 24 Repeat: Every.
    const COL_NAME: usize = 1;
    const COL_LAST_RUN: usize = 5;
    const COL_STATE: usize = 11;
    const COL_SCHEDULE_TYPE: usize = 18;
    const COL_REPEAT_EVERY: usize = 24;

    let header_name = records
        .first()
        .and_then(|r| r.get(COL_NAME))
        .cloned()
        .unwrap_or_default();

    let mut seen: HashSet<String> = HashSet::new();
    let mut tasks = Vec::new();

    for rec in &records {
        if rec.len() <= COL_REPEAT_EVERY || rec[COL_NAME] == header_name {
            continue; // her klasör için tekrar eden başlık satırları / bozuk satırlar
        }
        let name = rec[COL_NAME].trim().to_string();
        if name.is_empty() || name.starts_with("\\Microsoft\\Windows\\") {
            continue;
        }
        let state = rec[COL_STATE].to_lowercase();
        if state.contains("disabled") || state.contains("devre dışı") || state.contains("devre disi") {
            continue;
        }

        let schedule_type = rec[COL_SCHEDULE_TYPE].trim();
        let type_lower = schedule_type.to_lowercase();
        let repeat = rec[COL_REPEAT_EVERY].trim();
        let repeat_minutes = parse_repeat_minutes(repeat);

        let by_type = ["hourly", "minute", "saatlik", "dakika"]
            .iter()
            .any(|k| type_lower.contains(k));
        let by_repeat = matches!(repeat_minutes, Some(m) if m < 1440);

        if !(by_type || by_repeat) || !seen.insert(name.clone()) {
            continue;
        }

        let schedule = if repeat_minutes.is_some() {
            format!("{schedule_type} · {repeat}")
        } else {
            schedule_type.to_string()
        };
        tasks.push(ScheduledTaskInfo {
            name,
            schedule,
            last_run: rec[COL_LAST_RUN].trim().to_string(),
        });
    }
    Ok(tasks)
}

#[tauri::command]
fn disable_scheduled_task(name: String) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Görev adı boş".to_string());
    }
    if name.starts_with("\\Microsoft\\Windows\\") {
        return Err("Windows sistem görevleri buradan devre dışı bırakılamaz".to_string());
    }
    run_schtasks(&["/Change", "/TN", name, "/DISABLE"]).map(|_| ())
}

#[derive(Serialize, Clone)]
struct SystemAlert {
    kind: String,
    message: String,
}

/// Her 10 dakikada bir WHEA günlüğünü ve NVIDIA telemetri servisini kontrol eder.
/// İlk tur yalnızca taban çizgisi oluşturur (eski kayıtlar için uyarı üretmez).
fn spawn_system_health_monitor(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(600));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut known_whea: Option<HashSet<String>> = None;
        let mut nvidia_was_running: Option<bool> = None;

        loop {
            interval.tick().await;

            if let Ok(Ok(entries)) = tauri::async_runtime::spawn_blocking(check_whea_errors).await {
                let current: HashSet<String> = entries.iter().cloned().collect();
                if let Some(known) = &known_whea {
                    let new_count = current.difference(known).count();
                    if new_count > 0 {
                        let _ = app.emit(
                            "system-alert",
                            SystemAlert {
                                kind: "whea".to_string(),
                                message: new_count.to_string(),
                            },
                        );
                    }
                }
                known_whea = Some(current);
            }

            if let Ok(Ok(running)) = tauri::async_runtime::spawn_blocking(|| {
                get_service_state("nvidia_telemetry".to_string())
            })
            .await
            {
                // Kullanıcı kapatmışken (ör. sürücü güncellemesi sonrası) servis
                // yeniden çalışmaya başladıysa haber ver.
                if nvidia_was_running == Some(false) && running {
                    let _ = app.emit(
                        "system-alert",
                        SystemAlert {
                            kind: "nvidia_telemetry".to_string(),
                            message: String::new(),
                        },
                    );
                }
                nvidia_was_running = Some(running);
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Window helpers (frameless titlebar buttons, tray)
// ---------------------------------------------------------------------------

#[tauri::command]
fn window_minimize(app: AppHandle) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or("Pencere bulunamadı")?
        .minimize()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("Pencere bulunamadı")?;
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn window_hide_to_tray(app: AppHandle) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or("Pencere bulunamadı")?
        .hide()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        log_line("PANIC", &info.to_string());
    }));
    log_line("INFO", "GameVolt başlatıldı");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AutopilotState(Mutex::new(true)))
        .manage(CustomGamesState(Mutex::new(Vec::new())))
        .manage(AutopilotSettingsState(Mutex::new(AutopilotSettings::default())))
        .manage(AppSettingsState(Mutex::new(AppSettings::default())))
        .invoke_handler(tauri::generate_handler![
            set_power_mode,
            get_active_power_scheme,
            cleanup_gamevolt_schemes,
            clear_ram_cache,
            log_client_error,
            open_log_file,
            scan_installed_games,
            scan_folder_for_executables,
            get_custom_games,
            set_custom_games,
            set_autopilot_enabled,
            get_autopilot_enabled,
            get_autopilot_settings,
            set_autopilot_settings,
            get_app_settings,
            set_app_settings,
            get_autostart_enabled,
            set_autostart_enabled,
            get_managed_services,
            get_service_state,
            set_service_state,
            check_whea_errors,
            scan_scheduled_tasks,
            disable_scheduled_task,
            window_minimize,
            window_toggle_maximize,
            window_hide_to_tray,
            quit_app,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Kalıcı özel oyun listesini diskten yükle (önceki oturumlarda
            // seçilmiş Steam/Epic/Xbox oyunları).
            if let Ok(path) = custom_games_file_path(&handle) {
                if let Ok(content) = fs::read_to_string(&path) {
                    if let Ok(games) = serde_json::from_str::<Vec<DiscoveredGame>>(&content) {
                        if let Ok(mut guard) = handle.state::<CustomGamesState>().0.lock() {
                            *guard = games;
                        }
                    }
                }
            }

            // Kalıcı Autopilot şema ayarlarını (oyun tespit / boşta) diskten yükle.
            if let Ok(path) = autopilot_settings_file_path(&handle) {
                if let Ok(content) = fs::read_to_string(&path) {
                    if let Ok(settings) = serde_json::from_str::<AutopilotSettings>(&content) {
                        if let Ok(mut guard) = handle.state::<AutopilotSettingsState>().0.lock() {
                            *guard = settings;
                        }
                    }
                }
            }

            // Kalıcı genel uygulama ayarlarını (kapatınca tepsiye küçültme) diskten yükle.
            if let Ok(path) = app_settings_file_path(&handle) {
                if let Ok(content) = fs::read_to_string(&path) {
                    if let Ok(settings) = serde_json::from_str::<AppSettings>(&content) {
                        if let Ok(mut guard) = handle.state::<AppSettingsState>().0.lock() {
                            *guard = settings;
                        }
                    }
                }
            }

            spawn_stats_broadcaster(handle.clone());
            spawn_autopilot_watcher(handle.clone());
            spawn_system_health_monitor(handle.clone());

            let show_item = MenuItem::with_id(app, "show", "GameVolt'u Göster", true, None::<&str>)?;

            let mode_smart = MenuItem::with_id(app, "mode_smart_dynamic", "🧠 Smart Dynamic", true, None::<&str>)?;
            let mode_stable = MenuItem::with_id(app, "mode_stable_high", "🚀 Stable High", true, None::<&str>)?;
            let mode_thermal = MenuItem::with_id(app, "mode_thermal_saver", "❄️ Thermal Saver", true, None::<&str>)?;
            let mode_battery = MenuItem::with_id(app, "mode_battery_saver", "🔋 Battery Saver", true, None::<&str>)?;
            let mode_esports = MenuItem::with_id(app, "mode_esports_mode", "🏆 Esports Mode", true, None::<&str>)?;
            let mode_submenu = Submenu::with_items(
                app,
                "Performans Modu",
                true,
                &[&mode_smart, &mode_stable, &mode_thermal, &mode_battery, &mode_esports],
            )?;

            let autopilot_enabled = app
                .state::<AutopilotState>()
                .0
                .lock()
                .map(|guard| *guard)
                .unwrap_or(true);
            let autopilot_item =
                CheckMenuItem::with_id(app, "toggle_autopilot", "Autopilot", true, autopilot_enabled, None::<&str>)?;
            let autopilot_item_for_event = autopilot_item.clone();

            let clear_ram_item = MenuItem::with_id(app, "clear_ram", "🧹 RAM Önbelleğini Temizle", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &PredefinedMenuItem::separator(app)?,
                    &mode_submenu,
                    &autopilot_item,
                    &clear_ram_item,
                    &PredefinedMenuItem::separator(app)?,
                    &quit_item,
                ],
            )?;

            TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&tray_menu)
                .tooltip("GameVolt")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    id if id.starts_with("mode_") => {
                        let mode = id.trim_start_matches("mode_").to_string();
                        if set_power_mode(mode.clone()).is_ok() {
                            let _ = app.emit("power-mode-applied", mode);
                        }
                    }
                    "toggle_autopilot" => {
                        let mut new_state = true;
                        if let Ok(mut guard) = app.state::<AutopilotState>().0.lock() {
                            *guard = !*guard;
                            new_state = *guard;
                        }
                        let _ = autopilot_item_for_event.set_checked(new_state);
                    }
                    "clear_ram" => {
                        let _ = clear_ram_cache();
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let window_clone = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let close_to_tray = window_clone
                            .state::<AppSettingsState>()
                            .0
                            .lock()
                            .map(|s| s.close_to_tray)
                            .unwrap_or(true);
                        if close_to_tray {
                            api.prevent_close();
                            let _ = window_clone.hide();
                        } else {
                            // Tray ikonu kayıtlı olduğu sürece Tauri, pencere
                            // kapanınca süreci kendiliğinden sonlandırmaz —
                            // "tepsiye küçült" kapalıyken gerçekten çıkmak
                            // için açıkça exit çağırmamız gerekiyor, yoksa
                            // uygulama görünmez şekilde tepside/arka planda
                            // çalışmaya devam eder.
                            window_clone.app_handle().exit(0);
                        }
                    }
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app_handle, event| {
            // Uygulama tamamen kapandığında (tepsiye küçültme değil, gerçek
            // çıkış) Windows'u GameVolt'un uyguladığı özel şemadan alıp
            // Dengeli plana geri döndür.
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                let _ = set_active_scheme(GUID_BALANCED);
            }
        });
}
