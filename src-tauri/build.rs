fn main() {
    // requireAdministrator manifest'i sadece release derlemesine (installer'a
    // giden exe) uygulanır. Debug derlemesinde (VS Code'dan `tauri dev`) bu
    // manifest olsaydı her başlatmada UAC istenirdi ve normal geliştirme
    // akışını (özellikle admin gerektirmeyen UI/CSS işleri) engellerdi.
    let is_release = std::env::var("PROFILE").as_deref() == Ok("release");
    let manifest = if is_release {
        include_str!("windows/app.manifest")
    } else {
        include_str!("windows/app-dev.manifest")
    };

    let windows = tauri_build::WindowsAttributes::new().app_manifest(manifest);
    let attributes = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
