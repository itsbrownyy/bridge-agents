//! Run in its own process: Tauri's restart exits the process.
use std::{env, fs, path::PathBuf, process::Command};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::UpdaterExt;

#[test]
#[ignore = "run node scripts/releases/update-smoke.mjs"]
fn signed_update() {
    super::use_hybrid_tls();
    let dir = PathBuf::from(env::var_os("BRIDGE_SMOKE_DIR").unwrap());
    let image = dir.join("old.AppImage");
    let original = fs::read(&image).unwrap();
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "0.5.0".parse().unwrap();
    let config = serde_json::from_str(&env::var("BRIDGE_SMOKE_CONFIG").unwrap()).unwrap();
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config);
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    tauri::async_runtime::block_on(async {
        let builder = || app.updater_builder().no_proxy().executable_path(&image);
        for target in ["darwin-aarch64", "darwin-x86_64"] {
            let updater = builder().target(target).build().unwrap();
            let update = updater.check().await.unwrap().unwrap();
            let archive = update.download(|_, _| {}, || {}).await.unwrap();
            fs::write(dir.join("mac.tar.gz"), archive).unwrap();
            // The macOS plugin strips the bundle root when unpacking into a staging directory.
            let stage = dir.join(target).join("Bridge.app");
            fs::create_dir(&stage).unwrap();
            assert!(Command::new("tar")
                .current_dir(&stage)
                .args(["xzf", "../../mac.tar.gz", "--strip-components=1"])
                .status()
                .unwrap()
                .success());
            let output = Command::new(stage.join("Contents/MacOS/bridge"))
                .output()
                .unwrap();
            assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), target);
        }
        let updater = builder().build().unwrap();
        let mut update = updater.check().await.unwrap().unwrap();
        assert_eq!(update.version, "0.5.1");
        assert!(update.verify(b"corrupt").is_err());
        update.version = "0.5.2".into();
        assert!(super::install_update(&update, None).await.is_err());
        assert_eq!(fs::read(&image).unwrap(), original);
        let checked = updater.check().await.unwrap().unwrap();
        super::install_update(&checked, None).await.unwrap();
        assert_ne!(fs::read(&image).unwrap(), original);
    });
    let mut launch = tauri::Env::default();
    launch.appimage = Some(image.into_os_string());
    launch.args_os = vec!["bridge".into(), dir.join("restarted").into_os_string()];
    tauri::process::restart(&launch);
}
