mod update;
mod applog;
mod catalog;
mod components;
mod logos;
mod linkcard;
mod browser;
mod inbrowser;
#[cfg(target_os = "macos")]
mod chrome;
#[cfg(target_os = "macos")]
mod chrome_relay;
#[cfg(target_os = "macos")]
mod chrome_profiles;
#[cfg(target_os = "macos")]
mod chrome_data;
mod devices;
mod engine;
pub mod focus;
mod keychain;
mod secrets;
#[cfg(windows)]
mod winvault;
mod mcp;
mod discord;
mod webhooks;
mod messengers;
mod hub;
mod providers;
mod git;
mod import;
mod openwith;
mod pty;
mod store;
mod tools;
mod remote;
mod dictate;
mod lab_call;
mod pet_call;
mod phone_call;
mod worktree;
mod fs;
mod farfs;
#[cfg(debug_assertions)]
mod devbridge;
mod bridge;
mod embed;
mod keys;
mod winsize;
mod pet;

use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_global_shortcut::ShortcutState;

const TRAY_ID: &str = "main";

#[cfg(target_os = "macos")]
fn hold_to_quit(app: &AppHandle) {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    const HOLD: Duration = Duration::from_millis(500);
    const DOUBLE: Duration = Duration::from_secs(1);
    static HOLDING: AtomicBool = AtomicBool::new(false);
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
    }
    let Some(key) = keys::quit_key() else {
        app.exit(0);
        return;
    };
    let held = move || unsafe { CGEventSourceKeyState(0, key) };
    let by_key = unsafe { CGEventSourceSecondsSinceLastEventType(0, 10) < CGEventSourceSecondsSinceLastEventType(0, 1) };
    if !by_key {
        app.exit(0);
        return;
    }
    if HOLDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let now = Instant::now();
    let double = LAST.lock().map(|mut l| l.replace(now).is_some_and(|t| now - t < DOUBLE)).unwrap_or(false);
    let say = |app: &AppHandle, event: &str| {
        if let Some(w) = app.get_webview("main") {
            let _ = w.emit(event, ());
        }
    };
    let app = app.clone();
    std::thread::spawn(move || {
        if !double {
            say(&app, "quit:hold");
            let start = Instant::now();
            while start.elapsed() < HOLD {
                if !held() {
                    HOLDING.store(false, Ordering::SeqCst);
                    say(&app, "quit:let-go");
                    return;
                }
                std::thread::sleep(Duration::from_millis(30));
            }
        }
        fade_windows(&app, !double);
        let held_at = Instant::now();
        while held() && held_at.elapsed() < Duration::from_secs(30) {
            std::thread::sleep(Duration::from_millis(30));
        }
        app.exit(0);
    });
}

#[cfg(target_os = "macos")]
fn fade_windows(app: &AppHandle, animate: bool) {
    let windows: Vec<_> = app.windows().into_values().collect();
    let _ = app.run_on_main_thread(move || {
        use objc2::{msg_send, runtime::AnyObject};
        for w in windows {
            let Ok(ns) = w.ns_window() else { continue };
            let Some(ns) = (unsafe { (ns as *mut AnyObject).as_ref() }) else { continue };
            unsafe {
                let target: *mut AnyObject = if animate { msg_send![ns, animator] } else { ns as *const _ as *mut _ };
                if let Some(target) = target.as_ref() {
                    let _: () = msg_send![target, setAlphaValue: 0.0f64];
                }
            }
        }
    });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_capture(app: &AppHandle) {
    let Some(w) = app.get_webview_window("capture") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
    } else {
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit("capture:opened", ());
    }
}

#[tauri::command]
fn hide_capture(app: AppHandle) {
    if let Some(w) = app.get_webview_window("capture") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn submit_capture(app: AppHandle, text: String, space: String) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("내용이 비어 있습니다".into());
    }
    app.emit_to("main", "capture:submitted", serde_json::json!({ "text": text, "space": space }))
        .map_err(|e| e.to_string())?;
    hide_capture(app);
    Ok(())
}

#[tauri::command]
fn set_tray_count(app: AppHandle, running: u32, waiting: u32) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let mut parts = vec![];
        if running > 0 {
            parts.push(format!("▶︎{running}"));
        }
        if waiting > 0 {
            parts.push(format!("●{waiting}"));
        }
        let title = if parts.is_empty() { String::new() } else { format!(" {}", parts.join(" ")) };
        let _ = tray.set_title(Some(title));
    }
}

fn kill_children(app: &AppHandle) {
    lab_call::stop();
    phone_call::stop(None);
    pet_call::stop();
    app.state::<engine::Engine>().kill_all();
    app.state::<pty::Ptys>().kill_all();
    browser::stop(app);
    dictate::stop_all();
    tools::release_display();
}

pub fn plugin_mode() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    (args.first().map(String::as_str) == Some(keychain::FLAG)).then(|| keychain::plugin_main(&args[1..]))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn load_env() {
    let mut files = vec![];
    #[cfg(not(target_os = "macos"))]
    if let Some(dir) = dirs::data_dir() {
        files.push(dir.join("dev.3xhaust.ondra/.env"));
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        files.push(std::path::PathBuf::from(home).join("Library/Application Support/dev.3xhaust.ondra/.env"));
    }
    #[cfg(debug_assertions)]
    files.push(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.env"));
    for f in files {
        let Ok(text) = std::fs::read_to_string(&f) else { continue };
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((k, v)) = line.split_once('=') else { continue };
            let (k, v) = (k.trim(), v.trim().trim_matches('"').trim_matches('\''));
            if !k.is_empty() && std::env::var_os(k).is_none() {
                unsafe { std::env::set_var(k, v) };
            }
        }
    }
}

pub(crate) const LOGIN_VARS: &[&str] = &[
    "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GIT_CONFIG_GLOBAL", "GIT_SSH_COMMAND",
    "CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_PROFILE", "CLOUDSDK_CONFIG", "DOCKER_CONFIG", "KUBECONFIG", "ONDRA_CLI_HOME",
];

#[cfg(not(windows))]
fn drop_launcher_logins() {
    for k in LOGIN_VARS {
        unsafe { std::env::remove_var(k) };
    }
}

pub fn run() {
    #[cfg(not(windows))]
    drop_launcher_logins();
    load_env();
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)));
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(tauri_plugin_single_instance::Builder::new().dbus_id("dev._3xhaust.ondra").callback(|app, _, _| show_main(app)).build());
    let app = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && keys::is_capture(app, shortcut) {
                        toggle_capture(app);
                    }
                })
                .build(),
        )
        .manage(engine::Engine::default())
        .manage(pty::Ptys::default())
        .manage(browser::Shared::default())
        .manage(keys::Native::default())
        .setup(move |app| {
            applog::install_panic_hook(app.handle());
            #[cfg(all(target_os = "macos", debug_assertions))]
            if std::env::var_os("ONDRA_DEV_OFFSCREEN").is_some() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                if let Some(w) = app.get_window("main") {
                    let _ = w.set_position(tauri::LogicalPosition::new(-6000.0, -6000.0));
                }
            }
            browser::move_recipes(app.handle());
            browser::clear_holds(app.handle());
            secrets::watch_new(app.handle().clone());
            #[cfg(target_os = "macos")]
            if option_env!("ONDRA_LAB_BUILD") != Some("1") {
                chrome::launch(app.handle());
            }
            let bound = keys::load(app.handle());
            #[cfg(debug_assertions)]
            devbridge::start(app.handle().clone());
            store::watch_inbox(app.handle().clone());
            #[cfg(target_os = "macos")]
            std::thread::spawn(|| {
                if let Some(host) = tools::sidecar("ondra-cuhost") {
                    let _ = std::process::Command::new(host).arg("--reap").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
                }
                tools::hold_display();
            });
            {
                let handle = app.handle().clone();
                focus::install(move || handle.state::<engine::Engine>().pids());
            }
            #[cfg(target_os = "macos")]
            {
                let menu = Menu::default(app.handle())?;
                for kind in menu.items()? {
                    let Some(sub) = kind.as_submenu() else { continue };
                    for (i, item) in sub.items()?.into_iter().enumerate() {
                        let text = item.as_predefined_menuitem().and_then(|p| p.text().ok()).unwrap_or_default();
                        if text.starts_with("Quit") {
                            sub.remove(&item)?;
                            let quit = MenuItem::with_id(app, "quit-hold", &text, true, bound.quit.as_deref().and_then(keys::accelerator))?;
                            sub.insert(&quit, i)?;
                            keys::track(app.handle(), keys::Role::Quit, quit);
                        }
                        if text.contains("Close") {
                            sub.remove(&item)?;
                            let panel = MenuItem::with_id(app, "close-panel", "닫기", true, bound.close_pane.as_deref().and_then(keys::accelerator))?;
                            sub.insert(&panel, i)?;
                            keys::track(app.handle(), keys::Role::Close, panel);
                        }
                    }
                }
                app.set_menu(menu)?;
                app.on_menu_event(|app, event| {
                    if event.id.as_ref() == "quit-hold" {
                        hold_to_quit(app);
                    }
                    if event.id.as_ref() == "close-panel" {
                        if let Some(w) = app.get_webview("main") {
                            let _ = w.emit("panel:close", ());
                        }
                    }
                });
            }
            bridge::start(app.handle().clone());
            components::start(app.handle());
            devices::sdk::init(app.handle());
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);
            #[cfg(all(debug_assertions, target_os = "macos"))]
            if let Ok(exe) = std::env::current_exe() {
                let icns = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon.icns");
                let js = format!(
                    "ObjC.import('AppKit');$.NSWorkspace.sharedWorkspace.setIconForFileOptions($.NSImage.alloc.initWithContentsOfFile({:?}),{:?},0)",
                    icns.to_string_lossy(),
                    exe.to_string_lossy()
                );
                let _ = std::process::Command::new("/usr/bin/osascript").args(["-l", "JavaScript", "-e", &js]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
            }


            let name = app.package_info().name.clone();
            for (label, title) in [("main", name.clone()), ("capture", format!("{name} 빠른 입력"))] {
                if let Some(w) = app.get_window(label) {
                    let _ = w.set_title(&title);
                }
            }

            let open = MenuItem::with_id(app, "open", format!("{name} 열기"), true, None::<&str>)?;
            let capture = MenuItem::with_id(app, "capture", keys::capture_title(&bound), true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "종료", true, bound.quit.as_deref().and_then(keys::accelerator))?;
            let menu = Menu::with_items(app, &[&open, &capture, &PredefinedMenuItem::separator(app)?, &quit])?;
            keys::track(app.handle(), keys::Role::Capture, capture);
            keys::track(app.handle(), keys::Role::Quit, quit);
            keys::apply(app.handle(), &bound);

            TrayIconBuilder::with_id(TRAY_ID)
                .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .icon_as_template(true)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "capture" => toggle_capture(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match (window.label(), event) {
            ("main", WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                let _ = window.hide();
                dictate::stop_all();
            }
            ("main", WindowEvent::Resized(_) | WindowEvent::Moved(_)) => winsize::on_change(window.app_handle()),
            ("main", WindowEvent::Focused(focused)) => winsize::on_focus(window.app_handle(), *focused),
            ("capture", WindowEvent::Focused(false)) => {
                let _ = window.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            applog::log_append,
            applog::logs_recent,
            applog::os_version,
            update::update_check,
            update::update_install,
            update::update_prepare,
            components::components_status,
            components::components_wait,
            components::components_install,
            hide_capture,
            pet::pet_list,
            pet::pet_delete,
            pet::pet_export,
            pet::pet_import,
            pet::pet_opened,
            pet::pet_set,
            pet::pet_get,
            pet::pet_say,
            pet::pet_clicked,
            pet::pet_tell,
            pet::pet_frame,
            pet::pet_windows,
            pet_call::pet_call,
            submit_capture,
            set_tray_count,
            keys::keys_apply,
            focus::focus_guard,
            engine::engine_info,
            engine::agent_spawn,
            engine::agent_send,
            engine::agent_kill,
            engine::agent_stop_command,
            engine::agent_alive,
            engine::engine_models,
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            store::state_load,
            store::sessions_prune,
            store::memory_mirror,
            store::memory_sources,
            store::memory_folder,
            store::artifacts_list,
            store::reverse_trace,
            store::state_save_parts,
            store::state_flushed,
            store::pick_folder,
            store::reveal_path,
            store::open_url,
            store::open_notices,
            store::open_in_editor,
            openwith::apps_for,
            openwith::open_with,
            openwith::save_copy,
            store::open_in_terminal,
            store::account_dir_path,
            store::account_providers,
            store::account_remove,
            providers::provider_save,
            providers::provider_models,
            providers::provider_check,
            hub::hub_key_save,
            hub::hub_limits,
            store::memory_git_commit,
            store::memory_git_log,
            store::memory_git_show,
            store::paths_exist,
            git::git_changes,
            git::git_file_at,
            git::git_merged,
            worktree::worktree_create,
            fs::fs_files,
            fs::fs_repos,
            fs::fs_dirs,
            fs::fs_read,
            fs::fs_write,
            fs::fs_grep,
            fs::save_paste,
            fs::clipboard_files,
            fs::copy_image,
            fs::save_download,
            fs::ensure_dir,
            fs::space_logs,
            farfs::far_stat,
            farfs::far_piece,
            farfs::far_real,
            farfs::far_put,
            farfs::far_cached,
            farfs::space_moves_in,
            farfs::space_move_clear,
            logos::logo_fetch,
            linkcard::link_card,
            worktree::worktree_merge,
            worktree::worktree_remove,
            worktree::worktree_landed,
            store::pick_files,
            #[cfg(debug_assertions)]
            devbridge::dev_report,
            bridge::bridge_reply,
            bridge::bridge_env,
            embed::embed_texts,
            import::scan_agents,
            import::read_transcript,
            tools::tool_status,
            tools::request_accessibility,
            tools::open_privacy_settings,
            tools::permission_guide,
            remote::remote_start,
            remote::remote_cmd,
            remote::remote_host_name,
            remote::remote_awake,
            remote::remote_devices,
            remote::remote_forget,
            phone_call::call_support,
            phone_call::call_account,
            phone_call::phone_call,
            lab_call::lab_call,
            lab_call::lab_restore,
            lab_call::lab_reply,
            lab_call::lab_speak,
            lab_call::lab_voice,
            lab_call::call_intent,
            dictate::dictate_start,
            dictate::dictate_stop,
            dictate::dictate_cancel,
            tools::worker_env,
            webhooks::webhook_list,
            webhooks::webhook_check,
            webhooks::webhook_stream,
            webhooks::webhook_stop,
            webhooks::webhook_ack,
            discord::discord_start,
            discord::discord_stop,
            discord::discord_send,
            discord::discord_send_file,
            discord::discord_typing,
            discord::discord_delete,
            discord::discord_owner,
            discord::discord_react,
            discord::discord_unreact,
            discord::discord_save_file,
            discord::discord_history,
            discord::discord_token_set,
            discord::discord_token_has,
            discord::discord_token_from_secret,
            discord::discord_guilds,
            discord::discord_channels,
            discord::discord_channel_create,
            discord::discord_channel_delete,
            discord::discord_api,
            discord::discord_interaction_reply,
            discord::discord_modal_set,
            messengers::telegram::telegram_start,
            messengers::telegram::telegram_stop,
            messengers::telegram::telegram_api,
            messengers::telegram::telegram_send_file,
            messengers::telegram::telegram_send_album,
            messengers::telegram::telegram_save_file,
            messengers::telegram::telegram_token_set,
            messengers::telegram::telegram_token_has,
            messengers::telegram::telegram_token_from_secret,
            messengers::slack::slack_start,
            messengers::slack::slack_stop,
            messengers::slack::slack_api,
            messengers::slack::slack_send_file,
            messengers::slack::slack_save_file,
            messengers::slack::slack_token_set,
            messengers::slack::slack_token_has,
            messengers::slack::slack_token_from_secret,
            messengers::imessage::imessage_start,
            messengers::imessage::imessage_stop,
            messengers::imessage::imessage_send,
            messengers::imessage::imessage_send_file,
            messengers::imessage::imessage_history,
            messengers::imessage::imessage_chats,
            messengers::imessage::imessage_save_file,
            secrets::secret_list,
            secrets::secret_set,
            mcp::mcp_dir,
            mcp::mcp_servers,
            mcp::mcp_save,
            mcp::mcp_secret_set,
            mcp::mcp_secret_from,
            mcp::mcp_secret_delete,
            mcp::mcp_cli,
            secrets::secret_delete,
            secrets::secret_sync,
            secrets::secret_overview,
            tools::worker_skills,
            tools::global_skills,
            tools::space_env,
            tools::space_tools,
            tools::space_gh_login,
            tools::space_cli_install,
            tools::space_cli_remove,
            tools::space_git_identity,
            tools::skill_list,
            tools::skill_save,
            tools::skill_remove,
            tools::hooks_load,
            tools::hooks_save,
            tools::worker_extensions,
            store::account_limits,
            store::account_renew,
            store::account_email,
            tools::notify,
            tools::play_sound,
            git::git_commit,
            git::git_push,
            git::git_pr,
            git::git_on_github,
            git::git_sync_home,
            git::gh_pr_state,
            git::gh_pr_view,
            git::gh_pr_list,
            git::gh_pr_review,
            git::gh_pr_reply,
            git::gh_pr_merge,
            git::gh_issues,
            git::gh_watch,
            git::gh_issue,
            git::gh_run_view,
            git::gh_run_log,
            git::gh_run_list,
            git::gh_pr_checks,
            tools::browser_stream_port,
            tools::browser_tab_show,
            tools::browser_tab_hide,
            tools::browser_tab_alive,
            browser::browser_hold,
            browser::browser_check,
            inbrowser::inbrowser_show,
            #[cfg(all(target_os = "macos", debug_assertions))]
            chrome::chrome_windows,
            #[cfg(target_os = "macos")]
            chrome::chrome_state,
            #[cfg(target_os = "macos")]
            chrome_relay::chrome_snapshot,
            #[cfg(target_os = "macos")]
            chrome::chrome_corners,
            #[cfg(target_os = "macos")]
            chrome::chrome_dim,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profiles,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_add,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_use,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_rename,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_remove,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_proxy,
            #[cfg(target_os = "macos")]
            chrome_profiles::chrome_profile_set_proxy,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_sources,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_import,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_login_answer,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_site_logins,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_login_fill,
            #[cfg(all(target_os = "macos", debug_assertions))]
            chrome_data::chrome_import_dir,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_extensions,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_extension_open,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_extension_add,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_extension_set,
            #[cfg(target_os = "macos")]
            chrome_data::chrome_extension_remove,
            inbrowser::inbrowser_hide,
            inbrowser::inbrowser_go,
            inbrowser::inbrowser_share,
            browser::browser_release,
            devices::devices_list,
            devices::sdk::android_sdk_status,
            devices::sdk::android_sdk_get,
            devices::device_boot,
            devices::device_shutdown,
            devices::device_delete,
            devices::device_shot,
            devices::device_input,
            devices::job_devices_release,
            devices::live::device_stream,
            devices::live::device_stream_stop,
            devices::live::device_stream_poke,
            devices::live::device_input_warm,
            devices::live::device_touch,
            devices::live::device_release,
            devices::live::device_key,
            devices::live::device_keyboard,
            devices::live::device_rotate,
            devices::live::device_landscape,
            devices::live::device_screenshot,
            devices::live::device_record,
            devices::live::device_recording,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            pet::opened(app, urls.iter().filter_map(|u| u.to_file_path().ok()).collect());
            show_main(app);
        }
        RunEvent::ExitRequested { code, api, .. } if code != Some(tauri::RESTART_EXIT_CODE) => {
            if store::hold_quit_for_save(app, code.unwrap_or(0)) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            chrome::stop();
            kill_children(app)
        }
        _ => {}
    });
}
