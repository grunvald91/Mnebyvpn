//! Disposable CI Windows runner only; never run on an installed customer profile.
#[cfg(windows)]
fn main() -> Result<(), String> {
    use mnebydns_ipc::{read_service_status, send_control, ControlRequest};
    use mnebydns_journal::{ControllerConfig, ProtectedJournal};
    use std::{thread, time::Duration};

    let journal = ProtectedJournal::open_service()?;
    journal.ensure_safe_to_enable()?;
    if journal.read_controller_config()?.is_some()
        || journal.read_regional_profile("de")?.is_some()
        || journal.read_regional_profile("fi")?.is_some()
    {
        return Err("Regional smoke requires a fresh disposable service".into());
    }
    let germany = ControllerConfig {
        version: 1,
        enabled: false,
        dot_host: "abcdefghijkl.dns.mnebyvpn.site".into(),
        upstream_addresses: vec!["192.0.2.1:853".parse().unwrap()],
        country: Some("de".into()),
    };
    let finland = ControllerConfig {
        version: 1,
        enabled: false,
        dot_host: "mnopqrstuvwx.fi.mnebyvpn.site".into(),
        upstream_addresses: vec!["192.0.2.2:853".parse().unwrap()],
        country: Some("fi".into()),
    };
    journal.write_controller_config(&germany)?;
    journal.archive_regional_profile(&finland)?;
    assert_eq!(journal.read_regional_profile("de")?, Some(germany.clone()));
    send_control(ControlRequest::SelectFinland)?;
    assert_eq!(journal.read_controller_config()?, Some(finland.clone()));
    send_control(ControlRequest::SelectGermany)?;
    assert_eq!(journal.read_controller_config()?, Some(germany.clone()));
    let reopened = ProtectedJournal::open_service()?;
    assert_eq!(reopened.read_regional_profile("de")?, Some(germany));
    assert_eq!(reopened.read_regional_profile("fi")?, Some(finland));
    assert!(reopened.read_regional_profile("../invalid").is_err());
    for _ in 0..30 {
        if let Ok(status) = read_service_status() {
            if status.dns_state.as_deref() == Some("disabled")
                && status.recovery_state.as_deref() == Some("clear")
                && status.profile_region.as_deref() == Some("de")
                && status.saved_regions == ["de", "fi"]
            {
                println!("Independent protected profiles, legacy migration and IPC verified");
                return Ok(());
            }
        }
        thread::sleep(Duration::from_millis(500));
    }
    Err("Regional profile status was not confirmed".into())
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Windows-only regional profile smoke");
    std::process::exit(2);
}
