mod diagnostics;

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};

const TRAY_ID: &str = "main-tray";
const TRAY_ICON_SIZE: u32 = 64;
const WINDOW_ICON_RGBA: &[u8] = include_bytes!("../icons/window-icon.rgba");
const TRAY_ACTIVE_RGBA: &[u8] = include_bytes!("../icons/tray-active.rgba");
const TRAY_INACTIVE_RGBA: &[u8] = include_bytes!("../icons/tray-inactive.rgba");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayVisual {
    Active,
    Inactive,
}

struct TrayState(std::sync::Mutex<Option<(TrayVisual, &'static str)>>);

fn classify_tray_state(report: Option<&mnebydns_core::ServiceReport>) -> (TrayVisual, &'static str) {
    let Some(report) = report else {
        return (TrayVisual::Inactive, "MNEBY Smart DNS — Выключен");
    };
    match report.dns_state.as_deref() {
        Some("active")
            if report.probe.ipv4.ok && report.probe.ipv6.ok && report.last_error.is_none() =>
        {
            (TrayVisual::Active, "MNEBY Smart DNS — Включён")
        }
        Some("active") => (
            TrayVisual::Inactive,
            "MNEBY Smart DNS — Нет связи (интернет заблокирован)",
        ),
        Some("starting") => (TrayVisual::Inactive, "MNEBY Smart DNS — Подключение…"),
        _ => (TrayVisual::Inactive, "MNEBY Smart DNS — Выключен"),
    }
}

fn tray_image(visual: TrayVisual) -> Image<'static> {
    let bytes = match visual {
        TrayVisual::Active => TRAY_ACTIVE_RGBA,
        TrayVisual::Inactive => TRAY_INACTIVE_RGBA,
    };
    Image::new_owned(bytes.to_vec(), TRAY_ICON_SIZE, TRAY_ICON_SIZE)
}

fn sync_tray_state(app: &tauri::AppHandle, report: Option<&mnebydns_core::ServiceReport>) {
    let next = classify_tray_state(report);
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.0.lock() {
            if *guard == Some(next) {
                return;
            }
            *guard = Some(next);
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_icon(Some(tray_image(next.0)));
        let _ = tray.set_tooltip(Some(next.1));
    }
}

#[tauri::command]
async fn preflight_dns_adapter(guid: String) -> Result<mnebydns_network::AdapterPreflight, String> {
    tauri::async_runtime::spawn_blocking(move || mnebydns_network::preflight_adapter(&guid))
        .await
        .map_err(|error| format!("Предпроверка DNS не выполнена: {error}"))?
}

#[tauri::command]
async fn list_network_adapters() -> Result<Vec<mnebydns_network::AdapterInfo>, String> {
    tauri::async_runtime::spawn_blocking(mnebydns_network::list_adapters)
        .await
        .map_err(|error| format!("Не удалось получить список адаптеров: {error}"))?
}

#[tauri::command]
async fn probe_personal_dot(host: String) -> Result<mnebydns_core::DotProbeReport, String> {
    tauri::async_runtime::spawn_blocking(move || mnebydns_core::probe_dot_strict(&host))
        .await
        .map_err(|_| "Проверка DoT завершилась внутренней ошибкой".to_owned())?
}

#[tauri::command]
async fn smoke_local_dot_proxy(host: String) -> Result<mnebydns_core::UdpDotSmokeReport, String> {
    tauri::async_runtime::spawn_blocking(move || mnebydns_core::smoke_udp_dot_preview(&host))
        .await
        .map_err(|_| {
            "Проверка локального UDP/DoT-прокси завершилась внутренней ошибкой".to_owned()
        })?
}

/// Run the elevated installer only when the existing protected profile needs
/// initial setup, a deliberate server change, recovery on a legacy service, or
/// a safe one-time service upgrade. Never open a visible console window.
#[cfg(windows)]
fn run_elevated_setup(command: &str) -> Result<String, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }
    let exe = std::env::current_exe().map_err(|_| "Не найден путь приложения".to_owned())?;
    let helper = exe
        .parent()
        .ok_or_else(|| "Не найден каталог приложения".to_owned())?
        .join("mnebydns-setup.exe");
    if !helper.is_file() {
        return Err("Файл mnebydns-setup.exe не найден. Распакуйте полный архив.".to_owned());
    }
    let verb = wide(std::ffi::OsStr::new("runas"));
    let program = wide(helper.as_os_str());
    let parameters = wide(std::ffi::OsStr::new(command));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = program.as_ptr();
    info.lpParameters = parameters.as_ptr();
    info.nShow = 0; // SW_HIDE: the elevated setup helper must remain invisible.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let code = unsafe { GetLastError() };
        return Err(if code == 1223 {
            "Подтверждение администратора отменено".to_owned()
        } else {
            format!("Windows не удалось запустить DNS-установщик (ошибка {code})")
        });
    }
    if info.hProcess.is_null() {
        return Err("Не удалось отслеживать выполнение DNS-установщика".to_owned());
    }
    let result = unsafe { WaitForSingleObject(info.hProcess, 120_000) };
    let mut exit_code = 0u32;
    let read_code = result == WAIT_OBJECT_0
        && unsafe { GetExitCodeProcess(info.hProcess, &mut exit_code) } != 0;
    unsafe { CloseHandle(info.hProcess) };
    if !read_code {
        return Err(
            "Установщик не подтвердил завершение операции. Проверьте состояние DNS.".to_owned(),
        );
    }
    if exit_code != 0 {
        return Err(format!(
            "Установщик не завершил операцию (код {exit_code}). Исходные настройки не считаются восстановленными."
        ));
    }
    Ok("Запрос выполнен. Проверяю фактическое состояние службы и адаптеров.".to_owned())
}

#[tauri::command]
async fn launch_system_dns_action(
    action: String,
    host: Option<String>,
    region: Option<String>,
) -> Result<String, String> {
    if !matches!(
        action.as_str(),
        "Enable"
            | "Save"
            | "TestSaved"
            | "Disable"
            | "Upgrade"
            | "Repair"
            | "SelectGermany"
            | "SelectFinland"
            | "SelectRegion"
            | "RemoveRegion"
    ) {
        return Err("Недопустимая операция системного DNS".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use mnebydns_ipc::{send_control, ControlRequest};
            match action.as_str() {
                "Enable" | "Save" => {
                    if let Some(raw_host) = host.as_deref().map(str::trim).filter(|h| !h.is_empty()) {
                        let hostname = mnebydns_core::normalize_dns_input(raw_host)?;
                        let first_install = service_not_installed();
                        if first_install {
                            run_elevated_setup("install")?;
                        }
                        let request = if action == "Save" {
                            ControlRequest::ConfigureOnly(hostname)
                        } else {
                            ControlRequest::ConfigureAndEnable(hostname)
                        };
                        let mut last_error = String::new();
                        for attempt in 0..12 {
                            match send_control(request.clone()) {
                                Ok(()) => return Ok(if action == "Save" {
                                    "Адрес DNS сохранён. Включение — на главной.".to_owned()
                                } else {
                                    "Запрос подключения передан службе.".to_owned()
                                }),
                                Err(error)
                                    if first_install && error == "CONTROL_PIPE_UNAVAILABLE" && attempt < 11 =>
                                {
                                    last_error = error;
                                    std::thread::sleep(std::time::Duration::from_millis(250));
                                }
                                Err(error) => {
                                    let is_legacy = error == "CONTROL_PIPE_UNAVAILABLE"
                                        || error.contains("Неизвестный ответ");
                                    return Err(if is_legacy {
                                        format!(
                                            "Служба DNS отклонила адрес: {error}. Для старой установки доступна миграция в настройках."
                                        )
                                    } else {
                                        error
                                    });
                                }
                            }
                        }
                        Err(format!("Служба DNS не ответила после установки: {last_error}"))
                    } else if action == "Enable" {
                        send_control(ControlRequest::EnableSaved)
                            .map_err(|error| format!("Не удалось включить DNS: {error}"))?;
                        Ok("Включение запрошено. Проверяю состояние.".to_owned())
                    } else {
                        Err("Введите персональный DNS-адрес.".to_owned())
                    }
                }
                "SelectGermany" | "SelectFinland" => {
                    let request = if action == "SelectGermany" {
                        ControlRequest::SelectGermany
                    } else {
                        ControlRequest::SelectFinland
                    };
                    send_control(request)
                        .map_err(|error| format!("Не удалось выбрать страну: {error}"))?;
                    Ok("Сохранённый профиль выбран.".to_owned())
                }
                "SelectRegion" => {
                    let code = region
                        .as_deref()
                        .map(|s| s.trim().to_ascii_lowercase())
                        .ok_or_else(|| "Не указан код страны DNS.".to_owned())?;
                    if !mnebydns_core::is_valid_country_code(&code) {
                        return Err("Некорректный код страны DNS.".to_owned());
                    }
                    send_control(ControlRequest::SelectRegion(code))
                        .map_err(|error| format!("Не удалось выбрать страну: {error}"))?;
                    Ok("Сохранённый профиль выбран.".to_owned())
                }
                "RemoveRegion" => {
                    let code = region
                        .as_deref()
                        .map(|s| s.trim().to_ascii_lowercase())
                        .ok_or_else(|| "Не указан код страны DNS.".to_owned())?;
                    if !mnebydns_core::is_valid_country_code(&code) {
                        return Err("Некорректный код страны DNS.".to_owned());
                    }
                    send_control(ControlRequest::RemoveRegion(code))
                        .map_err(|error| format!("Не удалось удалить профиль DNS: {error}"))?;
                    Ok("Профиль DNS удалён.".to_owned())
                }
                "TestSaved" => {
                    send_control(ControlRequest::ProbeSaved)
                        .map_err(|error| format!("Сохранённый DNS не прошёл проверку: {error}"))?;
                    Ok("DoT TLS и DNS A/AAAA проверены через сохранённые IP".to_owned())
                }
                "Disable" => match send_control(ControlRequest::Disable) {
                    Ok(()) => Ok(
                        "Запрос отключения принят основной службой. Проверяю возврат DNS.".to_owned()
                    ),
                    Err(primary_error) => {
                        // Independent recovery service is installed using the
                        // FIRST UAC. Even a failed primary IPC must not trigger
                        // another Windows privilege prompt.
                        mnebydns_ipc::send_recovery().map_err(|recovery_error| {
                            format!(
                                "Основная служба недоступна ({primary_error}); независимое восстановление не выполнено ({recovery_error}). Резервные DNS-настройки сохранены."
                            )
                        })?;
                        Ok("Независимая служба восстановления вернула DNS без повторного UAC.".to_owned())
                    }
                },
                "Upgrade" => run_elevated_setup("upgrade"),
                "Repair" => {
                    mnebydns_ipc::send_recovery().map_err(|error| {
                        format!("Независимая служба восстановления недоступна: {error}. Проверьте установленную службу MnebyDnsRecovery.")
                    })?;
                    Ok("Служба восстановления выполнила запрос без повторного UAC. Проверяю сохранённые настройки DNS.".to_owned())
                },
                _ => unreachable!(),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = host;
            Err("Управление системным DNS поддерживается только в Windows".to_owned())
        }
    }).await.map_err(|_| "Не удалось получить результат системной операции".to_owned())?
}

/// Distinguish first launch from a broken installed service. A connection
/// failure to the IPC pipe alone is NOT evidence that DNS is safely disabled.
#[cfg(windows)]
fn service_not_installed() -> bool {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, SC_MANAGER_CONNECT, SERVICE_QUERY_STATUS,
    };
    let manager = unsafe { OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT) };
    if manager.is_null() {
        return false;
    }
    let name: Vec<u16> = "MnebyDnsHealth".encode_utf16().chain([0]).collect();
    let service = unsafe { OpenServiceW(manager, name.as_ptr(), SERVICE_QUERY_STATUS) };
    let absent = service.is_null() && unsafe { GetLastError() } == 1060;
    if !service.is_null() {
        unsafe { CloseServiceHandle(service) };
    }
    unsafe { CloseServiceHandle(manager) };
    absent
}

#[tauri::command]
async fn system_dns_status(app: tauri::AppHandle) -> Result<mnebydns_core::ServiceReport, String> {
    let result = tauri::async_runtime::spawn_blocking(|| match mnebydns_ipc::read_service_status() {
        Ok(report) => Ok(report),
        Err(error) => {
            #[cfg(windows)]
            if service_not_installed() {
                return Err("SERVICE_NOT_INSTALLED".to_owned());
            }
            Err(error)
        }
    })
    .await
    .map_err(|_| "Не удалось получить статус службы DNS".to_owned())?;
    sync_tray_state(&app, result.as_ref().ok());
    result
}

#[tauri::command]
fn hide_to_tray(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|err| err.to_string())
}

#[tauri::command]
async fn inspect_dns() -> Result<diagnostics::DnsDiagnosticState, String> {
    tauri::async_runtime::spawn_blocking(diagnostics::inspect)
        .await
        .map_err(|error| format!("Диагностика не выполнена: {error}"))
}

#[tauri::command]
async fn inspect_compatibility(host: String) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || diagnostics::compatibility(&host))
            .await
            .map_err(|_| "Диагностика не выполнена".to_owned())?
    }
    #[cfg(not(windows))]
    {
        let _ = host;
        Err("Доступно только в Windows".to_owned())
    }
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(windows)]
fn acquire_single_instance() -> Option<isize> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
    };

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let name = wide("Local\\MnebyDnsGuiSingleInstance");
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Some(0);
    }
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        let title = wide("MNEBY Smart DNS");
        let hwnd = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if !hwnd.is_null() {
            unsafe {
                let cmd = if IsIconic(hwnd) != 0 {
                    SW_RESTORE
                } else {
                    SW_SHOW
                };
                ShowWindow(hwnd, cmd);
                SetForegroundWindow(hwnd);
            }
        }
        unsafe { windows_sys::Win32::Foundation::CloseHandle(handle) };
        return None;
    }
    Some(handle as isize)
}

pub fn run() {
    #[cfg(windows)]
    let _instance_guard = match acquire_single_instance() {
        Some(handle) => handle,
        None => return,
    };
    tauri::Builder::default()
        .manage(TrayState(std::sync::Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            hide_to_tray,
            inspect_dns,
            inspect_compatibility,
            list_network_adapters,
            preflight_dns_adapter,
            probe_personal_dot,
            smoke_local_dot_proxy,
            launch_system_dns_action,
            system_dns_status
        ])
        .setup(|app| {
            // Explicitly set the runtime window/taskbar icon (bypasses Explorer EXE cache).
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_icon(Image::new_owned(
                    WINDOW_ICON_RGBA.to_vec(),
                    TRAY_ICON_SIZE,
                    TRAY_ICON_SIZE,
                ));
            }
            let open =
                MenuItem::with_id(app, "open", "Открыть MNEBY Smart DNS", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Выйти из интерфейса", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;

            TrayIconBuilder::with_id(TRAY_ID)
                .icon(tray_image(TrayVisual::Inactive))
                .tooltip("MNEBY Smart DNS — Выключен")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main(app),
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
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            let tray_app = app.handle().clone();
            std::thread::spawn(move || loop {
                #[cfg(windows)]
                {
                    let report = mnebydns_ipc::read_service_status().ok();
                    sync_tray_state(&tray_app, report.as_ref());
                }
                #[cfg(not(windows))]
                {
                    let _ = &tray_app;
                }
                std::thread::sleep(std::time::Duration::from_secs(3));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("Failed to run mnebyDNS");
}

#[cfg(test)]
mod tray_tests {
    use super::{
        classify_tray_state, TrayVisual, TRAY_ACTIVE_RGBA, TRAY_ICON_SIZE, TRAY_INACTIVE_RGBA,
        WINDOW_ICON_RGBA,
    };
    use mnebydns_core::{DnsProbeReport, EndpointProbe, ServiceReport};

    fn report(dns_state: &str, ok: bool, last_error: Option<&str>) -> ServiceReport {
        let ep = EndpointProbe {
            ok,
            latency_ms: ok.then_some(12),
            answer_count: u16::from(ok),
            error: (!ok).then(|| "timeout".to_owned()),
        };
        ServiceReport {
            schema_version: 1,
            updated_at_ms: 0,
            probe: DnsProbeReport {
                checked_at_ms: 0,
                ipv4: ep.clone(),
                ipv6: ep,
            },
            recovery_state: Some("clear".to_owned()),
            dns_state: Some(dns_state.to_owned()),
            adapter_count: Some(1),
            configured: true,
            profile_region: Some("de".to_owned()),
            saved_regions: vec!["de".to_owned()],
            last_error: last_error.map(str::to_owned),
        }
    }

    #[test]
    fn tray_rgba_assets_match_expected_dimensions_and_differ() {
        let expected = (TRAY_ICON_SIZE * TRAY_ICON_SIZE * 4) as usize;
        assert_eq!(WINDOW_ICON_RGBA.len(), expected);
        assert_eq!(TRAY_ACTIVE_RGBA.len(), expected);
        assert_eq!(TRAY_INACTIVE_RGBA.len(), expected);
        assert_ne!(TRAY_ACTIVE_RGBA, TRAY_INACTIVE_RGBA);
    }

    #[test]
    fn tray_state_glows_only_when_active_and_healthy() {
        assert_eq!(classify_tray_state(None).0, TrayVisual::Inactive);
        assert_eq!(
            classify_tray_state(Some(&report("disabled", true, None))).0,
            TrayVisual::Inactive
        );
        assert_eq!(
            classify_tray_state(Some(&report("starting", true, None))).0,
            TrayVisual::Inactive
        );
        assert_eq!(
            classify_tray_state(Some(&report("active", false, None))).0,
            TrayVisual::Inactive
        );
        assert_eq!(
            classify_tray_state(Some(&report("active", true, Some("err")))).0,
            TrayVisual::Inactive
        );
        let (visual, tip) = classify_tray_state(Some(&report("active", true, None)));
        assert_eq!(visual, TrayVisual::Active);
        assert!(tip.contains("Включён"));
    }
}
