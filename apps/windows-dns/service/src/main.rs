//! Persistent Windows DNS controller service.
//! Owns the authenticated DoT loopback listener, per-interface IPv4/IPv6 DNS
//! configuration, and crash-safe recovery journal. No plaintext fallback.

use mnebydns_core::{
    now_ms, probe_loopback, DnsProbeReport, EndpointProbe, LoopbackDnsServer, ServiceReport,
};
use mnebydns_ipc::{
    send_control, serve_local_control, serve_local_recovery, serve_local_status, ControlRequest,
};
use mnebydns_journal::{ControllerConfig, ProtectedJournal, SystemDnsJournal};
use mnebydns_network::{
    apply_adapter_loopback_dns, capture_adapter_dns, flush_dns_cache, list_adapters,
    restore_adapter_dns, verify_adapter_loopback_dns, verify_adapter_restored, AdapterDnsSnapshot,
    AdapterInfo,
};
use std::collections::HashSet;
use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex, RwLock,
};
use std::thread;
use std::time::Duration;
use windows_service::service::{
    ServiceAccess, ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState,
    ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_service::{define_windows_service, service_dispatcher};

const SERVICE_NAME: &str = "MnebyDnsHealth";
const RECOVERY_SERVICE_NAME: &str = "MnebyDnsRecovery";
const LOOPBACK_PORT: u16 = 53;
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const MAX_UNHEALTHY_PROBES: u8 = 3;
const HEALTHY_PROBE_TICKS: u8 = 4;
const KILLSWITCH_RETRY_TICKS: u8 = 3;
const MAX_APPLY_RETRIES_BEFORE_ERROR: u8 = 3;
const MAX_SERVER_START_FAILURES: u8 = 3;
const ADAPTER_VERIFY_SETTLE_DELAY: Duration = Duration::from_millis(250);

define_windows_service!(ffi_service_main, service_main);
define_windows_service!(ffi_recovery_main, recovery_service_main);

fn recovery_service_main(_args: Vec<OsString>) {
    if let Err(error) = run_recovery_service() {
        eprintln!("Independent DNS recovery broker stopped: {error}");
    }
}

fn service_main(_args: Vec<OsString>) {
    if let Err(error) = run_service() {
        eprintln!("MnebyDnsHealth service failed: {error}");
    }
}

fn publish(
    journal: &ProtectedJournal,
    system_journal: &SystemDnsJournal,
    state: &str,
    adapter_count: u32,
    last_error: Option<&str>,
    probe: DnsProbeReport,
) -> io::Result<ServiceReport> {
    let recovery_state = match (
        journal.check_recovery_pending(),
        system_journal.has_pending(),
    ) {
        (Ok(false), Ok(false)) => "clear",
        (Ok(true), _) | (_, Ok(true)) => "pending",
        _ => "unreadable",
    };
    let saved_profile = journal.read_controller_config().ok().flatten();
    let profile_region = saved_profile.as_ref().and_then(ControllerConfig::region);
    let saved_regions = journal.list_saved_regions().unwrap_or_default();
    let report = ServiceReport {
        schema_version: 1,
        updated_at_ms: now_ms(),
        probe,
        recovery_state: Some(recovery_state.to_owned()),
        dns_state: Some(state.to_owned()),
        adapter_count: Some(adapter_count),
        configured: saved_profile.is_some(),
        profile_region,
        saved_regions,
        last_error: last_error.map(|value| value.chars().take(1024).collect()),
    };
    let payload = serde_json::to_vec(&report)?;
    // The authenticated IPC snapshot and health watchdog must not depend on
    // the optional diagnostic file being writable.
    if let Err(error) = journal
        .protected_status_path()
        .map_err(io::Error::other)
        .and_then(|path| fs::write(path, payload))
    {
        eprintln!("Could not write DNS diagnostic status: {error}");
    }
    Ok(report)
}

/// The resolver must keep running while any active managed adapter still
/// points at localhost. If the user manually restores those adapters, a stuck
/// service stop may finish WITHOUT deleting any unverified backup.
fn has_active_localhost_resolver(adapters: &[AdapterInfo]) -> bool {
    adapters.iter().any(|adapter| {
        adapter.operational
            && adapter.likely_physical
            && !adapter.is_tunnel
            && (adapter.dns_ipv4.iter().any(|dns| dns == "127.0.0.1")
                || adapter.dns_ipv6.iter().any(|dns| dns == "::1"))
    })
}

fn active_localhost_resolver_present() -> Result<bool, String> {
    Ok(has_active_localhost_resolver(&list_adapters()?))
}

fn restore_all(system_journal: &mut SystemDnsJournal) -> Result<(), String> {
    let snapshots = system_journal.read_all()?;
    let current = list_adapters()?;
    let mut errors = Vec::new();
    for snapshot in snapshots {
        if !current
            .iter()
            .any(|adapter| adapter.guid.eq_ignore_ascii_case(&snapshot.interface_guid))
        {
            // A disconnected adapter is normally still returned by IP Helper.
            // If removed, retain its backup but continue restoring other NICs.
            errors.push(format!(
                "Адаптер {} ({}) больше не обнаружен; его backup сохранён",
                snapshot.adapter_name, snapshot.interface_guid
            ));
            continue;
        }
        match restore_adapter_dns(&snapshot)
            .and_then(|_| verify_adapter_restored(&snapshot))
            .and_then(|_| system_journal.clear_verified(&snapshot.interface_guid))
        {
            Ok(()) => {}
            Err(error) => errors.push(format!("{}: {error}", snapshot.adapter_name)),
        }
    }
    if system_journal.has_pending()? {
        errors.push("Остались не восстановленные DNS snapshots".into());
    }
    if errors.is_empty() {
        flush_dns_cache();
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

fn ensure_snapshots(
    system_journal: &mut SystemDnsJournal,
    adapters: &[mnebydns_network::AdapterInfo],
) -> Result<Vec<AdapterDnsSnapshot>, String> {
    let mut snapshots = system_journal.read_all()?;
    for adapter in adapters
        .iter()
        .filter(|item| item.operational && item.likely_physical && !item.is_tunnel)
    {
        if snapshots
            .iter()
            .any(|saved| saved.interface_guid.eq_ignore_ascii_case(&adapter.guid))
        {
            continue;
        }
        // The per-adapter recovery record is committed before any DNS write.
        let snapshot = capture_adapter_dns(&adapter.guid)?;
        system_journal.save_before_change(&snapshot)?;
        snapshots.push(snapshot);
    }
    Ok(snapshots)
}

fn apply_all(
    system_journal: &mut SystemDnsJournal,
    applied: &mut HashSet<String>,
) -> Result<(u32, bool), String> {
    let adapters = list_adapters()?;
    let targets: Vec<_> = adapters
        .iter()
        .filter(|adapter| adapter.operational && adapter.likely_physical && !adapter.is_tunnel)
        .collect();
    if targets.is_empty() {
        return Err("Windows не обнаружила сетевых адаптеров для системного DNS".into());
    }

    let snapshots = ensure_snapshots(system_journal, &adapters)?;
    let mut applied_count = 0u32;
    let mut any_changed = false;
    for adapter in targets {
        let guid = adapter.guid.to_ascii_lowercase();
        let saved = snapshots
            .iter()
            .find(|snapshot| snapshot.interface_guid.eq_ignore_ascii_case(&guid))
            .ok_or_else(|| format!("Нет recovery backup для адаптера {}", adapter.name))?;

        let already_applied = applied.contains(&guid);
        let needs_apply = if already_applied && adapter.operational {
            verify_adapter_loopback_dns(&guid).is_err()
        } else {
            !already_applied
        };
        if needs_apply {
            any_changed = true;
            if let Err(apply_error) = apply_adapter_loopback_dns(saved) {
                let rollback = restore_adapter_dns(saved)
                    .and_then(|_| verify_adapter_restored(saved))
                    .and_then(|_| system_journal.clear_verified(&guid));
                applied.remove(&guid);
                return Err(match rollback {
                    Ok(()) => format!(
                        "Не удалось применить DNS к {}: {}; исходные настройки восстановлены",
                        adapter.name, apply_error
                    ),
                    Err(restore_error) => format!(
                        "Не удалось применить DNS к {}: {}; ОШИБКА ВОССТАНОВЛЕНИЯ: {}",
                        adapter.name, apply_error, restore_error
                    ),
                });
            }
            if adapter.operational {
                let verified = verify_adapter_loopback_dns(&guid).or_else(|_| {
                    thread::sleep(ADAPTER_VERIFY_SETTLE_DELAY);
                    apply_adapter_loopback_dns(saved)?;
                    verify_adapter_loopback_dns(&guid)
                });
                if let Err(verify_error) = verified {
                    let rollback = restore_adapter_dns(saved)
                        .and_then(|_| verify_adapter_restored(saved))
                        .and_then(|_| system_journal.clear_verified(&guid));
                    applied.remove(&guid);
                    return Err(match rollback {
                        Ok(()) => format!(
                            "DNS адаптера {} не прошёл проверку: {}; исходные настройки восстановлены",
                            adapter.name, verify_error
                        ),
                        Err(restore_error) => format!(
                            "DNS адаптера {} не прошёл проверку: {}; ОШИБКА ВОССТАНОВЛЕНИЯ: {}",
                            adapter.name, verify_error, restore_error
                        ),
                    });
                }
            }
            applied.insert(guid.clone());
        } else if adapter.operational {
            // Verify effective resolvers every poll to detect VPN/DHCP changes.
            if let Err(verify_error) = verify_adapter_loopback_dns(&guid) {
                thread::sleep(ADAPTER_VERIFY_SETTLE_DELAY);
                let retry = if verify_adapter_loopback_dns(&guid).is_ok() {
                    Ok(())
                } else {
                    any_changed = true;
                    apply_adapter_loopback_dns(saved).and_then(|_| {
                        thread::sleep(ADAPTER_VERIFY_SETTLE_DELAY);
                        verify_adapter_loopback_dns(&guid)
                    })
                };
                retry.map_err(|retry_error| {
                    format!(
                        "DNS адаптера {} не проходит проверку: {}; повтор: {}",
                        adapter.name, verify_error, retry_error
                    )
                })?;
            }
        }
        applied_count += 1;
    }
    Ok((applied_count, any_changed))
}

fn validate_server(host: &str, addresses: &[std::net::SocketAddr]) -> Result<(), String> {
    if addresses.is_empty()
        || addresses.len() > 5
        || addresses.iter().any(|address| {
            address.port() != 853
                || address.ip().is_loopback()
                || address.ip().is_unspecified()
                || address.ip().is_multicast()
        })
    {
        return Err("Некорректный закреплённый адрес DoT-сервера".into());
    }
    if host.len() < 4 || host.len() > 253 || !host.is_ascii() {
        return Err("Некорректное имя DoT-сервера".into());
    }
    Ok(())
}

/// An emergency latch must not be lifted merely because DoT comes back.
/// A disabled configuration must first have been observed AFTER restoration,
/// and the user must explicitly request a fresh enable with no pending backup.
fn may_rearm_after_recovery(
    emergency_latched: bool,
    safe_disabled_seen: bool,
    enable_requested: bool,
    recovery_clear: bool,
    listener_stopped: bool,
) -> bool {
    emergency_latched
        && safe_disabled_seen
        && enable_requested
        && recovery_clear
        && listener_stopped
}

fn next_probe_failure_count(previous: u8, network_available: bool, healthy: bool) -> u8 {
    if !network_available || healthy {
        0
    } else {
        previous.saturating_add(1)
    }
}

fn initial_dns_state(
    config: Result<Option<ControllerConfig>, String>,
    pending: Result<bool, String>,
) -> &'static str {
    match (config, pending) {
        (Ok(Some(config)), Ok(_)) if config.enabled => "starting",
        (Ok(_), Ok(true)) => "restoring",
        (Ok(_), Ok(false)) => "disabled",
        _ => "error",
    }
}

/// Preserve the saved profile and persist the disabled intent before rollback.
/// If another control request changed it, do not overwrite the newer profile.
fn persist_emergency_disable(
    journal: &ProtectedJournal,
    active: &ControllerConfig,
) -> Result<(), String> {
    if let Some(current) = journal.read_controller_config()? {
        if current == *active && current.enabled {
            journal.write_controller_config(&ControllerConfig {
                enabled: false,
                ..current
            })?;
        }
    }
    Ok(())
}

fn wake_loop(signal: &(Mutex<bool>, Condvar)) {
    let (lock, cvar) = signal;
    if let Ok(mut pending) = lock.lock() {
        *pending = true;
        cvar.notify_all();
    }
}

fn wait_for_poll_or_wake(signal: &(Mutex<bool>, Condvar), timeout: Duration) {
    let (lock, cvar) = signal;
    if let Ok(pending) = lock.lock() {
        let result = cvar.wait_timeout_while(pending, timeout, |woken| !*woken);
        if let Ok((mut woken, _)) = result {
            *woken = false;
        }
    } else {
        thread::sleep(timeout);
    }
}

fn refresh_shared_profile(shared: &Arc<RwLock<ServiceReport>>, journal: &ProtectedJournal) {
    let saved_profile = journal.read_controller_config().ok().flatten();
    let profile_region = saved_profile.as_ref().and_then(ControllerConfig::region);
    let saved_regions = journal.list_saved_regions().unwrap_or_default();
    if let Ok(mut current) = shared.write() {
        current.updated_at_ms = now_ms();
        current.configured = saved_profile.is_some();
        current.profile_region = profile_region;
        current.saved_regions = saved_regions;
    }
}

fn offline_probe_report(reason: &str) -> DnsProbeReport {
    let endpoint = EndpointProbe {
        ok: false,
        latency_ms: None,
        answer_count: 0,
        error: Some(reason.to_owned()),
    };
    DnsProbeReport {
        checked_at_ms: now_ms(),
        ipv4: endpoint.clone(),
        ipv6: endpoint,
    }
}

fn should_run_loopback_probe(
    state: &str,
    server_verified: bool,
    unhealthy_count: u8,
    ticks_since_probe: u8,
) -> bool {
    if state == "active" && server_verified && unhealthy_count == 0 {
        return ticks_since_probe >= HEALTHY_PROBE_TICKS;
    }
    if unhealthy_count >= MAX_UNHEALTHY_PROBES {
        return ticks_since_probe >= KILLSWITCH_RETRY_TICKS;
    }
    true
}

fn killswitch_state_after_apply(server_verified: bool, has_applied: bool) -> &'static str {
    if server_verified || has_applied {
        "active"
    } else {
        "starting"
    }
}

fn killswitch_error_for_failures(unhealthy_count: u8, server_verified: bool) -> Option<&'static str> {
    if unhealthy_count >= MAX_UNHEALTHY_PROBES {
        Some("Нет связи с DNS — интернет заблокирован. Нажмите «Выключить».")
    } else if unhealthy_count >= 2 || !server_verified {
        Some("Проверка связи с Smart DNS — трафик заблокирован без DoT…")
    } else {
        None
    }
}

fn run_service() -> Result<(), Box<dyn Error + Send + Sync>> {
    let journal = ProtectedJournal::open_service().map_err(io::Error::other)?;
    let mut system_journal = journal.system_dns_journal().map_err(io::Error::other)?;
    // Migrate legacy single-profile configs and re-detect stale `.by` / `xx`
    // profiles via real DoT egress IP GeoIP while DNS is stopped.
    if let Ok(Some(mut cfg)) = journal.read_controller_config() {
        let stale_by = cfg.country.as_deref() == Some("by")
            && cfg
                .dot_host
                .to_ascii_lowercase()
                .ends_with(".by.mnebyvpn.site");
        let needs_detect = cfg.country.is_none()
            || (!cfg.enabled && (cfg.country.as_deref() == Some("xx") || stale_by));
        if needs_detect {
            let detected = if cfg.enabled {
                mnebydns_core::detect_country_from_host(&cfg.dot_host)
                    .unwrap_or_else(|| "xx".to_owned())
            } else {
                mnebydns_core::detect_country(&cfg.dot_host, &cfg.upstream_addresses)
            };
            if cfg.country.as_deref() != Some(detected.as_str()) {
                cfg.country = Some(detected.clone());
                if cfg.validate().is_ok() {
                    let _ = journal.archive_regional_profile(&cfg);
                    let _ = journal.remove_duplicate_host_profiles(&cfg.dot_host, &detected);
                    let _ = journal.write_controller_config(&cfg);
                }
            }
        }
    }

    let stop = Arc::new(AtomicBool::new(false));
    let cancel = Arc::clone(&stop);
    let wake = Arc::new((Mutex::new(false), Condvar::new()));
    let wake_on_stop = Arc::clone(&wake);
    let handler = move |control_event| match control_event {
        ServiceControl::Stop => {
            cancel.store(true, Ordering::Release);
            wake_loop(&wake_on_stop);
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    };
    let status_handle = service_control_handler::register(SERVICE_NAME, handler)?;
    let mut status = ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: ServiceState::Running,
        controls_accepted: ServiceControlAccept::STOP,
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::ZERO,
        process_id: None,
    };
    status_handle.set_service_status(status.clone())?;

    let initial_state = initial_dns_state(
        journal.read_controller_config(),
        system_journal.has_pending(),
    );
    let initial = publish(
        &journal,
        &system_journal,
        initial_state,
        0,
        None,
        probe_loopback(),
    )?;
    let initial_probe = initial.probe.clone();
    let shared = Arc::new(RwLock::new(initial));
    let pipe_data = Arc::clone(&shared);
    thread::spawn(move || {
        if let Err(error) = serve_local_status(pipe_data) {
            eprintln!("Authenticated status pipe stopped: {error}");
        }
    });
    // A locally authenticated user may only toggle an already validated
    // and protected DoT profile. Initial installation/profile changes still
    // require elevated setup. No user-supplied paths or network parameters.
    let control_shared = Arc::clone(&shared);
    let control_wake = Arc::clone(&wake);
    thread::spawn(move || {
        if let Err(error) = serve_local_control(|request| {
            let journal = ProtectedJournal::open_service()?;
            // Saving a hostname must never activate the system DNS.
            // Enable is a separate command initiated from the Home screen.
            let save_profile = |host: String, enabled: bool| -> Result<(), String> {
                journal.ensure_safe_to_enable()?;
                if journal
                    .read_controller_config()?
                    .is_some_and(|config| config.enabled)
                {
                    return Err("Сначала отключите Smart DNS перед сменой сервера".to_owned());
                }
                let host = mnebydns_core::normalize_dns_input(&host)?;
                let addresses = mnebydns_core::resolve_dot_addresses(&host)?;
                let country = mnebydns_core::detect_country(&host, &addresses);
                let config = ControllerConfig {
                    version: 1,
                    enabled,
                    dot_host: host,
                    upstream_addresses: addresses,
                    country: Some(country),
                };
                config.validate()?;
                if let Some(previous) = journal.read_controller_config()? {
                    journal.archive_regional_profile(&previous)?;
                }
                journal.archive_regional_profile(&config)?;
                if let Some(country) = config.country.as_deref() {
                    let _ = journal.remove_duplicate_host_profiles(&config.dot_host, country);
                }
                journal.write_controller_config(&config)
            };
            let should_refresh_profile = matches!(
                request,
                ControlRequest::ConfigureOnly(_)
                    | ControlRequest::ConfigureAndEnable(_)
                    | ControlRequest::SelectGermany
                    | ControlRequest::SelectFinland
                    | ControlRequest::SelectRegion(_)
                    | ControlRequest::RemoveRegion(_)
            );
            let should_wake = !matches!(request, ControlRequest::ProbeSaved);
            let result = match request {
                ControlRequest::ConfigureAndEnable(host) => save_profile(host, true),
                ControlRequest::ConfigureOnly(host) => save_profile(host, false),
                ControlRequest::SelectGermany
                | ControlRequest::SelectFinland
                | ControlRequest::SelectRegion(_) => {
                    journal.ensure_safe_to_enable()?;
                    if journal
                        .read_controller_config()?
                        .is_some_and(|config| config.enabled)
                        || !matches!(active_localhost_resolver_present(), Ok(false))
                    {
                        return Err("Сначала восстановите исходный DNS".to_owned());
                    }
                    let region = match request {
                        ControlRequest::SelectGermany => "de".to_owned(),
                        ControlRequest::SelectFinland => "fi".to_owned(),
                        ControlRequest::SelectRegion(code) => code,
                        _ => unreachable!(),
                    };
                    let selected = journal
                        .read_regional_profile(&region)?
                        .ok_or_else(|| "Нет сохранённого DNS выбранной страны".to_owned())?;
                    if let Some(previous) = journal.read_controller_config()? {
                        journal.archive_regional_profile(&previous)?;
                    }
                    journal.write_controller_config(&selected)
                }
                ControlRequest::RemoveRegion(region) => {
                    journal.ensure_safe_to_enable()?;
                    if journal
                        .read_controller_config()?
                        .is_some_and(|config| config.enabled)
                        || !matches!(active_localhost_resolver_present(), Ok(false))
                    {
                        return Err("Сначала восстановите исходный DNS".to_owned());
                    }
                    journal.delete_regional_profile(&region)
                }
                ControlRequest::ProbeSaved => {
                    // Read-only, with pinned IPs so Windows DNS is never used
                    // to resolve its own DoT hostname after activation.
                    let config = journal
                        .read_controller_config()?
                        .ok_or_else(|| "Сначала сохраните персональный DNS-адрес".to_owned())?;
                    let report = mnebydns_core::probe_dot_pinned(
                        &config.dot_host,
                        &config.upstream_addresses,
                    )?;
                    if report.complete {
                        Ok(())
                    } else {
                        Err("DoT отвечает, но проверка DNS A/AAAA не завершилась".to_owned())
                    }
                }
                ControlRequest::EnableSaved => {
                    journal.ensure_safe_to_enable()?;
                    let mut config = journal
                        .read_controller_config()?
                        .ok_or_else(|| "Нет сохранённого персонального DoT-сервера".to_owned())?;
                    if config.upstream_addresses.is_empty() {
                        return Err("Не найден сохранённый IP DoT-сервера".to_owned());
                    }
                    config.enabled = true;
                    journal.write_controller_config(&config)
                }
                ControlRequest::EmergencyRestore => Err(
                    "Recovery operations are handled only by the independent recovery service"
                        .to_owned(),
                ),
                ControlRequest::Disable => {
                    let mut config = journal.read_controller_config()?.ok_or_else(|| {
                        "Не удалось найти профиль для выключения; откройте восстановление"
                            .to_owned()
                    })?;
                    config.enabled = false;
                    journal.write_controller_config(&config)
                }
            };
            if result.is_ok() {
                if should_refresh_profile {
                    refresh_shared_profile(&control_shared, &journal);
                }
                if should_wake {
                    wake_loop(&control_wake);
                }
            }
            result
        }) {
            eprintln!("Authenticated control pipe stopped: {error}");
        }
    });

    let mut server: Option<LoopbackDnsServer> = None;
    let mut server_config: Option<ControllerConfig> = None;
    let mut server_verified = false;
    let mut applied = HashSet::<String>::new();
    let mut state = "disabled".to_owned();
    let mut last_error: Option<String> = None;
    let mut adapter_count = 0u32;
    // A broken controller config or persistent port 53 conflict triggers
    // restoration instead of terminating the service with localhost still
    // configured as the system resolver. Once enabled and listening, DoT
    // outages fail closed (Kill-Switch): OS DNS stays pinned to loopback so
    // traffic never leaks to ISP DNS until DoT recovers or the user disables.
    let mut emergency_reason: Option<String> = None;
    let mut unhealthy_dns_probes = 0u8;
    let mut apply_failure_streak = 0u8;
    let mut server_start_failures = 0u8;
    let mut ticks_since_probe = HEALTHY_PROBE_TICKS;
    let mut last_probe = initial_probe;
    // Allows an explicit re-enable only after the emergency rollback has
    // finished and a durable disabled intent has been observed by the service.
    let mut safe_disabled_seen = false;

    while !stop.load(Ordering::Acquire) {
        let config = match journal.read_controller_config() {
            Ok(config) => config,
            Err(error) => {
                emergency_reason = Some(format!("Не удалось прочитать конфигурацию DNS: {error}"));
                None
            }
        };
        if may_rearm_after_recovery(
            emergency_reason.is_some(),
            safe_disabled_seen,
            config.as_ref().is_some_and(|value| value.enabled),
            matches!(system_journal.has_pending(), Ok(false))
                && matches!(journal.check_recovery_pending(), Ok(false)),
            server.is_none(),
        ) {
            emergency_reason = None;
            safe_disabled_seen = false;
            last_error = None;
            server_start_failures = 0;
        }
        let mut should_enable =
            emergency_reason.is_none() && config.as_ref().is_some_and(|value| value.enabled);
        if should_enable {
            if let Some(current) = config.as_ref() {
                if let Err(error) = validate_server(&current.dot_host, &current.upstream_addresses)
                {
                    emergency_reason = Some(format!("Неверная конфигурация DoT: {error}"));
                    should_enable = false;
                }
            }
        }

        // No physical network during sleep, boot or a Wi-Fi handover is not
        // evidence that the saved DoT profile is broken. Keep the intent.
        // Inventory errors must not silently suppress real health failures.
        let network_available = should_enable
            && list_adapters()
                .map(|adapters| {
                    adapters.iter().any(|adapter| {
                        adapter.operational && adapter.likely_physical && !adapter.is_tunnel
                    })
                })
                .unwrap_or(true);

        if should_enable {
            safe_disabled_seen = false;
            let config = config.expect("enabled config checked above");
            let needs_server_restart = server.is_none()
                || server_config.as_ref().is_none_or(|old| {
                    old.dot_host != config.dot_host
                        || old.upstream_addresses != config.upstream_addresses
                });
            if needs_server_restart {
                state = "starting".to_owned();
                server.take();
                server_verified = false;
                unhealthy_dns_probes = 0;
                ticks_since_probe = HEALTHY_PROBE_TICKS;
                match LoopbackDnsServer::start_pinned(
                    &config.dot_host,
                    config.upstream_addresses.clone(),
                    LOOPBACK_PORT,
                ) {
                    Ok(started) => {
                        server = Some(started);
                        server_config = Some(config.clone());
                        server_start_failures = 0;
                    }
                    Err(error) => {
                        server_start_failures = server_start_failures.saturating_add(1);
                        if server_start_failures < MAX_SERVER_START_FAILURES {
                            state = "starting".to_owned();
                            last_error = Some(error);
                        } else {
                            emergency_reason = Some(error.clone());
                            if let Err(write_error) = persist_emergency_disable(&journal, &config)
                            {
                                emergency_reason = Some(format!(
                                    "{error}; ошибка записи аварийного выключения: {write_error}"
                                ));
                            }
                            state = "error".to_owned();
                            last_error = emergency_reason.clone();
                        }
                    }
                }
            }

            if emergency_reason.is_none() && server.is_some() {
                if !network_available {
                    // Fail-closed Kill-Switch: keep adapters pinned and the
                    // loopback listener alive while waiting for the network.
                    state = if !applied.is_empty() || system_journal.has_pending().unwrap_or(false)
                    {
                        "active".to_owned()
                    } else {
                        "starting".to_owned()
                    };
                    last_error = Some(
                        "Нет активной сети — трафик заблокирован (Kill-Switch). Нажмите «Выключить» для сброса."
                            .to_owned(),
                    );
                } else {
                    // Always enforce loopback DNS while enabled — even before
                    // DoT verification succeeds and during DoT outages — so
                    // ISP DNS can never leak.
                    match apply_all(&mut system_journal, &mut applied) {
                        Ok((count, changed)) => {
                            adapter_count = count;
                            apply_failure_streak = 0;
                            if changed {
                                flush_dns_cache();
                            }
                            state =
                                killswitch_state_after_apply(server_verified, !applied.is_empty())
                                    .to_owned();
                            if server_verified && unhealthy_dns_probes == 0 {
                                last_error = None;
                            }
                        }
                        Err(error) => {
                            apply_failure_streak = apply_failure_streak.saturating_add(1);
                            state = if apply_failure_streak >= MAX_APPLY_RETRIES_BEFORE_ERROR {
                                "error".to_owned()
                            } else if !applied.is_empty() {
                                "active".to_owned()
                            } else {
                                "starting".to_owned()
                            };
                            last_error = Some(error);
                            // Keep the listener and existing locked adapters
                            // alive while retrying newly appearing adapters.
                        }
                    }
                }
            }
        } else {
            apply_failure_streak = 0;
            server_start_failures = 0;
            ticks_since_probe = HEALTHY_PROBE_TICKS;
            if system_journal.has_pending().unwrap_or(true) {
                match restore_all(&mut system_journal) {
                    Ok(()) => {
                        server.take();
                        server_config = None;
                        applied.clear();
                        adapter_count = 0;
                        state = if emergency_reason.is_some() {
                            "error".to_owned()
                        } else {
                            "disabled".to_owned()
                        };
                        last_error = emergency_reason.clone();
                    }
                    Err(error) => {
                        state = "error".to_owned();
                        last_error = Some(match emergency_reason.as_ref() {
                            Some(reason) => format!("{reason}; восстановление: {error}"),
                            None => error,
                        });
                    }
                }
            } else {
                server.take();
                server_config = None;
                applied.clear();
                adapter_count = 0;
                let external_localhost = matches!(active_localhost_resolver_present(), Ok(true));
                state = if emergency_reason.is_some()
                    || !matches!(journal.check_recovery_pending(), Ok(false))
                    || external_localhost
                {
                    "error".to_owned()
                } else {
                    "disabled".to_owned()
                };
                last_error = if emergency_reason.is_some() {
                    emergency_reason.clone()
                } else if external_localhost {
                    Some("Адаптер уже использует 127.0.0.1/::1 (возможно, запущен другой DNS-клиент). Отключите его перед включением.".to_owned())
                } else {
                    None
                };
            }
            // Only an observed disabled intent with *completed* restoration
            // arms the service for the next explicit enable. In particular,
            // a failed emergency config write must not cause auto-reenable.
            if config.as_ref().is_some_and(|value| !value.enabled)
                && matches!(system_journal.has_pending(), Ok(false))
                && server.is_none()
            {
                if matches!(journal.check_recovery_pending(), Ok(false))
                    && matches!(active_localhost_resolver_present(), Ok(false))
                {
                    safe_disabled_seen = true;
                    state = "disabled".to_owned();
                }
            }
        }

        let probe_to_publish = if should_enable && emergency_reason.is_none() && server.is_some() {
            let run_probe = should_run_loopback_probe(
                &state,
                server_verified,
                unhealthy_dns_probes,
                ticks_since_probe,
            );
            if run_probe {
                let was_unhealthy = !server_verified || unhealthy_dns_probes > 0;
                last_probe = probe_loopback();
                ticks_since_probe = 0;
                let healthy = last_probe.ipv4.ok && last_probe.ipv6.ok;
                unhealthy_dns_probes =
                    next_probe_failure_count(unhealthy_dns_probes, network_available, healthy);
                if !network_available {
                    server_verified = false;
                } else if healthy {
                    server_verified = true;
                    if !applied.is_empty() {
                        state = "active".to_owned();
                    }
                    last_error = None;
                    if was_unhealthy {
                        // Drop cached SERVFAIL answers so apps recover instantly.
                        flush_dns_cache();
                    }
                } else {
                    // Strict fail-closed Kill-Switch: NEVER restore ISP DNS,
                    // NEVER stop the loopback listener, and NEVER clear enabled.
                    if unhealthy_dns_probes >= MAX_UNHEALTHY_PROBES {
                        server_verified = false;
                    }
                    if state != "error" {
                        state = killswitch_state_after_apply(server_verified, !applied.is_empty())
                            .to_owned();
                        if let Some(msg) =
                            killswitch_error_for_failures(unhealthy_dns_probes, server_verified)
                        {
                            last_error = Some(msg.to_owned());
                        }
                    }
                }
            } else {
                ticks_since_probe = ticks_since_probe.saturating_add(1);
            }
            last_probe.clone()
        } else {
            unhealthy_dns_probes = 0;
            server_verified = false;
            offline_probe_report("Локальный DNS остановлен")
        };
        if let Ok(report) = publish(
            &journal,
            &system_journal,
            &state,
            adapter_count,
            last_error.as_deref(),
            probe_to_publish,
        ) {
            if let Ok(mut current) = shared.write() {
                *current = report;
            }
        }
        wait_for_poll_or_wake(&wake, POLL_INTERVAL);
    }

    // A normal service stop restores the user's original DNS before the
    // listener exits. If restoration fails, the journal is retained.
    if system_journal.has_pending().unwrap_or(true) {
        if let Err(error) = restore_all(&mut system_journal) {
            eprintln!("Service stop blocked by pending DNS recovery: {error}");
            status.current_state = ServiceState::Running;
            status_handle.set_service_status(status.clone())?;
            // Do not exit while system DNS still points to localhost.
            loop {
                thread::sleep(POLL_INTERVAL);
                match restore_all(&mut system_journal) {
                    Ok(()) => break,
                    Err(restore_error) => {
                        // If a user has manually restored active adapters, it
                        // is safe to stop the listener. The protected journal
                        // stays on disk for an offline exact-backup repair.
                        if matches!(active_localhost_resolver_present(), Ok(false)) {
                            eprintln!(
                                "DNS stop permitted after manual resolver recovery; pending backups retained: {restore_error}"
                            );
                            break;
                        }
                        if let Ok(report) = publish(
                            &journal,
                            &system_journal,
                            "error",
                            0,
                            Some(&restore_error),
                            probe_loopback(),
                        ) {
                            if let Ok(mut current) = shared.write() {
                                *current = report;
                            }
                        }
                    }
                }
            }
        }
    }
    server.take();

    status.current_state = ServiceState::Stopped;
    status.controls_accepted = ServiceControlAccept::empty();
    status_handle.set_service_status(status)?;
    Ok(())
}

/// The recovery broker is installed alongside the DNS resolver with the
/// same initial UAC. It does not bind port 53, nor alter any DNS on startup.
fn run_recovery_service() -> Result<(), Box<dyn Error + Send + Sync>> {
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = Arc::clone(&stop);
    let handler = move |control_event| match control_event {
        ServiceControl::Stop => {
            cancel.store(true, Ordering::Release);
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    };
    let status_handle = service_control_handler::register(RECOVERY_SERVICE_NAME, handler)?;
    let mut status = ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: ServiceState::Running,
        controls_accepted: ServiceControlAccept::STOP,
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::ZERO,
        process_id: None,
    };
    status_handle.set_service_status(status.clone())?;
    thread::spawn(|| {
        if let Err(err) = serve_local_recovery(recover_dns_without_uac) {
            eprintln!("Independent DNS recovery IPC failed: {err}");
        }
    });
    while !stop.load(Ordering::Acquire) {
        thread::sleep(Duration::from_millis(500));
    }
    status.current_state = ServiceState::Stopped;
    status.controls_accepted = ServiceControlAccept::empty();
    status_handle.set_service_status(status)?;
    Ok(())
}

/// Reconcile the protected snapshots exactly. The normal controller is first
/// asked to stop changing DNS; if it cannot confirm recovery, the recovery
/// broker stops it through SCM before touching its journal.
fn recover_dns_without_uac() -> Result<(), String> {
    let journal = ProtectedJournal::open_service()?;
    if let Some(mut config) = journal.read_controller_config()? {
        config.enabled = false;
        journal.write_controller_config(&config)?;
    }
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .map_err(|e| e.to_string())?;
    let mut stopped_primary = false;
    let primary_service = manager
        .open_service(
            SERVICE_NAME,
            ServiceAccess::QUERY_STATUS | ServiceAccess::STOP | ServiceAccess::START,
        )
        .ok();
    if let Some(service) = primary_service.as_ref() {
        if service
            .query_status()
            .map_err(|e| e.to_string())?
            .current_state
            != ServiceState::Stopped
        {
            let _ = send_control(ControlRequest::Disable);
            let started = std::time::Instant::now();
            while started.elapsed() < Duration::from_secs(25) {
                if let Ok(report) = mnebydns_ipc::read_service_status() {
                    if report.dns_state.as_deref() == Some("disabled")
                        && report.recovery_state.as_deref() == Some("clear")
                    {
                        return Ok(());
                    }
                }
                thread::sleep(Duration::from_millis(400));
            }
            // It must not race with a live controller. Stop it via SCM, then
            // do the snapshot restoration as an independent LocalSystem app.
            service
                .stop()
                .map_err(|e| format!("Cannot safely stop main DNS service: {e}"))?;
            stopped_primary = true;
            let started = std::time::Instant::now();
            while started.elapsed() < Duration::from_secs(25) {
                if service
                    .query_status()
                    .map_err(|e| e.to_string())?
                    .current_state
                    == ServiceState::Stopped
                {
                    break;
                }
                thread::sleep(Duration::from_millis(400));
            }
            if service
                .query_status()
                .map_err(|e| e.to_string())?
                .current_state
                != ServiceState::Stopped
            {
                return Err("DNS service is still running. Refusing concurrent recovery; saved snapshots preserved".to_owned());
            }
        }
    }
    let mut recovery = journal.system_dns_journal()?;
    let snapshots = recovery.read_all()?;
    let had_snapshots = !snapshots.is_empty();
    let mut failures = Vec::new();
    for saved in snapshots {
        match restore_adapter_dns(&saved)
            .and_then(|_| verify_adapter_restored(&saved))
            .and_then(|_| recovery.clear_verified(&saved.interface_guid))
        {
            Ok(()) => {}
            Err(reason) => failures.push(format!("{}: {reason}", saved.adapter_name)),
        }
    }
    if recovery.has_pending()? {
        failures.push("Recovery snapshots remain; they were not discarded".to_owned());
    }
    // Without a saved snapshot, there is no proof that localhost DNS was
    // originally configured by this app. Never claim successful recovery
    // while a physical interface still depends on it.
    if !had_snapshots && active_localhost_resolver_present()? {
        failures.push(
            "An active adapter still uses localhost DNS but no original backup exists".to_owned(),
        );
    }
    if failures.is_empty() {
        if stopped_primary {
            if let Some(service) = primary_service.as_ref() {
                let _ = service.start::<&str>(&[]);
            }
        }
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

fn main() -> windows_service::Result<()> {
    // Choose mode by the installed protected executable name rather than
    // a command-line switch that would complicate SCM path verification.
    let recovery_image = std::env::current_exe()
        .ok()
        .and_then(|path| path.file_name().map(|name| name.to_os_string()))
        .is_some_and(|name| {
            name.to_string_lossy()
                .eq_ignore_ascii_case("mnebydns-recovery-service.exe")
        });
    if recovery_image {
        service_dispatcher::start(RECOVERY_SERVICE_NAME, ffi_recovery_main)
    } else {
        service_dispatcher::start(SERVICE_NAME, ffi_service_main)
    }
}

#[cfg(test)]
mod stop_recovery_tests {
    use super::{has_active_localhost_resolver, AdapterInfo};

    fn adapter(physical: bool, dns: &str) -> AdapterInfo {
        AdapterInfo {
            guid: "12345678-1234-1234-1234-123456789abc".into(),
            name: "Ethernet".into(),
            kind: "Ethernet".into(),
            operational: true,
            ipv6_enabled: true,
            is_tunnel: !physical,
            is_loopback: false,
            likely_physical: physical,
            dns_ipv4: vec![dns.into()],
            dns_ipv6: vec![],
            note: String::new(),
        }
    }

    #[test]
    fn preserves_service_while_physical_adapter_depends_on_localhost() {
        assert!(has_active_localhost_resolver(&[adapter(true, "127.0.0.1")]));
        assert!(!has_active_localhost_resolver(&[adapter(true, "1.1.1.1")]));
        assert!(!has_active_localhost_resolver(&[adapter(
            false,
            "127.0.0.1"
        )]));
    }

    #[test]
    fn recognizes_ipv6_loopback_as_live_dependency() {
        let mut physical = adapter(true, "1.1.1.1");
        physical.dns_ipv6.push("::1".into());
        assert!(has_active_localhost_resolver(&[physical]));
    }
}

#[cfg(test)]
mod recovery_rearm_tests {
    use super::{initial_dns_state, may_rearm_after_recovery, next_probe_failure_count};
    use mnebydns_journal::ControllerConfig;

    #[test]
    fn temporary_network_loss_does_not_accumulate_failures() {
        assert_eq!(next_probe_failure_count(2, false, false), 0);
        assert_eq!(next_probe_failure_count(0, true, false), 1);
        assert_eq!(next_probe_failure_count(1, true, false), 2);
        assert_eq!(next_probe_failure_count(2, true, false), 3);
        assert_eq!(next_probe_failure_count(2, true, true), 0);
    }

    #[test]
    fn startup_status_never_claims_disabled_with_pending_dns() {
        let config = ControllerConfig {
            version: 1,
            enabled: true,
            dot_host: "dns.example.net".into(),
            upstream_addresses: vec!["192.0.2.1:853".parse().unwrap()],
            country: None,
        };
        assert_eq!(
            initial_dns_state(Ok(Some(config.clone())), Ok(true)),
            "starting"
        );
        assert_eq!(initial_dns_state(Ok(Some(config)), Ok(false)), "starting");
        assert_eq!(initial_dns_state(Ok(None), Ok(true)), "restoring");
        assert_eq!(initial_dns_state(Ok(None), Ok(false)), "disabled");
        assert_eq!(
            initial_dns_state(Err("unreadable".into()), Ok(false)),
            "error"
        );
    }

    #[test]
    fn emergency_requires_explicit_enable_after_verified_rollback() {
        assert!(!may_rearm_after_recovery(true, false, true, true, true));
        assert!(!may_rearm_after_recovery(true, true, true, false, true));
        assert!(!may_rearm_after_recovery(true, true, true, true, false));
        assert!(!may_rearm_after_recovery(true, true, false, true, true));
        assert!(!may_rearm_after_recovery(false, true, true, true, true));
        assert!(may_rearm_after_recovery(true, true, true, true, true));
    }

    #[test]
    fn killswitch_keeps_active_state_and_reports_block_without_restore() {
        use super::{
            killswitch_error_for_failures, killswitch_state_after_apply, MAX_UNHEALTHY_PROBES,
        };
        assert_eq!(killswitch_state_after_apply(false, false), "starting");
        assert_eq!(killswitch_state_after_apply(false, true), "active");
        assert_eq!(killswitch_state_after_apply(true, false), "active");
        assert_eq!(killswitch_state_after_apply(true, true), "active");
        // Single transient blip while previously verified keeps UI quiet.
        assert_eq!(killswitch_error_for_failures(1, true), None);
        // Unverified or 2nd consecutive failure surfaces fail-closed notice.
        assert!(killswitch_error_for_failures(1, false)
            .unwrap()
            .contains("заблокирован"));
        assert!(killswitch_error_for_failures(2, true)
            .unwrap()
            .contains("заблокирован"));
        // Sustained outage clearly tells the user to click disable for normal internet.
        let outage = killswitch_error_for_failures(MAX_UNHEALTHY_PROBES, false).unwrap();
        assert!(outage.contains("интернет заблокирован"));
        assert!(outage.contains("Выключить"));
    }

    #[test]
    fn healthy_and_killswitch_probe_cadence_behaves_as_expected() {
        use super::{
            should_run_loopback_probe, HEALTHY_PROBE_TICKS, KILLSWITCH_RETRY_TICKS,
            MAX_UNHEALTHY_PROBES,
        };
        assert!(!should_run_loopback_probe("active", true, 0, 0));
        assert!(!should_run_loopback_probe(
            "active",
            true,
            0,
            HEALTHY_PROBE_TICKS - 1
        ));
        assert!(should_run_loopback_probe(
            "active",
            true,
            0,
            HEALTHY_PROBE_TICKS
        ));
        assert!(should_run_loopback_probe("starting", false, 0, 0));
        assert!(should_run_loopback_probe("active", true, 1, 0));
        assert!(!should_run_loopback_probe(
            "active",
            false,
            MAX_UNHEALTHY_PROBES,
            KILLSWITCH_RETRY_TICKS - 1
        ));
        assert!(should_run_loopback_probe(
            "active",
            false,
            MAX_UNHEALTHY_PROBES,
            KILLSWITCH_RETRY_TICKS
        ));
    }
}
