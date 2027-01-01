//! Authenticated DNS-over-TLS reachability check (RFC 7858, RFC 8310).
//! Never modifies Windows DNS, routes, service, or credentials.
//! Uses the platform TLS trust store; certificate and hostname verification
//! remain enabled. No plaintext DNS fallback is performed by this probe.

use super::{decode_dns_name, parse_reply, query_packet, EndpointProbe, NEXT_DNS_ID};
use native_tls::TlsConnector;
use serde::Serialize;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

pub(crate) const DOT_PORT: u16 = 853;
pub(crate) const IO_TIMEOUT: Duration = Duration::from_millis(3500);
const CONNECT_TIMEOUT: Duration = Duration::from_millis(2500);
const MAX_IP_ADDRESSES: usize = 5;
// DoT uses a 16-bit length prefix; preserve full legitimate DNS/TCP frames.
pub(crate) const MAX_DNS_FRAME: usize = u16::MAX as usize;
const MAX_OS_ADDRESSES: usize = 32;

pub(crate) type AuthenticatedStream = native_tls::TlsStream<TcpStream>;

/// DNS-over-TLS must not allow slow trickle responses to prolong a probe
/// indefinitely: each read is bounded by the time LEFT in one frame deadline.
pub(crate) trait DnsIo: Read + Write {
    fn set_read_budget(&self, remaining: Duration) -> io::Result<()>;
}
impl DnsIo for AuthenticatedStream {
    fn set_read_budget(&self, remaining: Duration) -> io::Result<()> {
        self.get_ref().set_read_timeout(Some(remaining))
    }
}

pub(crate) fn read_exact_until<S: DnsIo>(
    stream: &mut S,
    bytes: &mut [u8],
    deadline: Instant,
) -> Result<(), &'static str> {
    let mut offset = 0usize;
    while offset < bytes.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Время ожидания DNS-ответа через TLS истекло");
        }
        stream
            .set_read_budget(remaining)
            .map_err(|_| "Не удалось ограничить ожидание DNS-ответа")?;
        match stream.read(&mut bytes[offset..]) {
            Ok(0) => return Err("DNS-сервер разорвал TLS-соединение до полного ответа"),
            Ok(n) => offset += n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("Не удалось прочитать DNS-ответ внутри TLS"),
        }
        if Instant::now() > deadline {
            return Err("Время ожидания DNS-ответа через TLS истекло");
        }
    }
    Ok(())
}

/// Prefer IPv4 where the personal service has no IPv6 record, but never
/// discard all IPv6 candidates just because Windows listed them first.
/// Deduplicate and bound retries to keep a failed probe responsive.
pub(crate) fn candidate_addresses(addresses: impl Iterator<Item = SocketAddr>) -> Vec<SocketAddr> {
    let mut ipv4 = Vec::new();
    let mut ipv6 = Vec::new();
    for address in addresses.take(MAX_OS_ADDRESSES) {
        let bucket = if address.is_ipv4() {
            &mut ipv4
        } else {
            &mut ipv6
        };
        if !bucket.contains(&address) {
            bucket.push(address);
        }
    }
    ipv4.into_iter()
        .take(3)
        .chain(ipv6.into_iter().take(2))
        .take(MAX_IP_ADDRESSES)
        .collect()
}

/// Resolve the personal DoT hostname before Windows DNS is redirected to
/// localhost. The returned socket addresses are persisted so the service can
/// restart after reboot without depending on the DNS resolver it replaces.
pub fn resolve_dot_addresses(hostname: &str) -> Result<Vec<SocketAddr>, String> {
    let host = normalize_dns_input(hostname)?;
    let addresses = (host.as_str(), DOT_PORT)
        .to_socket_addrs()
        .map_err(|_| "Не удалось разрешить имя персонального DoT-сервера".to_owned())?;
    let candidates = candidate_addresses(addresses);
    if candidates.is_empty() {
        return Err("Для персонального DoT-сервера не найден IP-адрес".into());
    }
    Ok(candidates)
}

pub(crate) fn connect_authenticated(
    host: &str,
    addresses: impl Iterator<Item = SocketAddr>,
    connector: &TlsConnector,
) -> Result<AuthenticatedStream, String> {
    let mut tls_failed = false;
    for address in candidate_addresses(addresses) {
        let connection = match TcpStream::connect_timeout(&address, CONNECT_TIMEOUT) {
            Ok(connection) => connection,
            Err(_) => continue,
        };
        if connection.set_read_timeout(Some(IO_TIMEOUT)).is_err()
            || connection.set_write_timeout(Some(IO_TIMEOUT)).is_err()
            || connection.set_nodelay(true).is_err()
        {
            continue;
        }
        match connector.connect(host, connection) {
            Ok(tls) => return Ok(tls),
            Err(_) => tls_failed = true,
        }
    }
    if tls_failed {
        Err("TCP:853 доступен, но TLS-сертификат или рукопожатие не прошли проверку".to_owned())
    } else {
        Err("Не удалось установить TCP-соединение с DoT-сервером на порту 853".to_owned())
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DotProbeReport {
    pub tls_verified: bool,
    pub ipv4: EndpointProbe,
    pub ipv6: EndpointProbe,
    pub elapsed_ms: u64,
    /// True only if both DNS queries were validated through authenticated TLS.
    pub complete: bool,
}

/// Normalize a user-supplied DNS link or hostname into a canonical ASCII DoT
/// hostname. Accepts bare hostnames as well as `tls://`, `dot://`, `https://`,
/// `http://`, and `dns://` links with optional paths/queries/fragments and
/// `:853` (or `:443` with `https://`). Rejects IP literals, local names,
/// userinfo, other schemes, and non-standard ports.
pub fn normalize_dns_input(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Введите ссылку или адрес DNS-сервера".into());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("Ссылка DNS не должна содержать пробелы или управляющие символы".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    let (is_https, rest) = if lower.starts_with("tls://") {
        (false, &trimmed["tls://".len()..])
    } else if lower.starts_with("dot://") {
        (false, &trimmed["dot://".len()..])
    } else if lower.starts_with("https://") {
        (true, &trimmed["https://".len()..])
    } else if lower.starts_with("http://") {
        (false, &trimmed["http://".len()..])
    } else if lower.starts_with("dns://") {
        (false, &trimmed["dns://".len()..])
    } else if lower.contains("://") {
        return Err(
            "Поддерживаются только адреса dns://, tls://, dot://, https:// или домен".into(),
        );
    } else {
        (false, trimmed)
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return Err("В ссылке DNS не указано доменное имя".into());
    }
    if authority.contains('@') {
        return Err("Ссылка DNS не должна содержать логин или пароль".into());
    }
    let host_part = if authority.contains('[') || authority.contains(']') {
        return Err("Укажите доменное имя сервера, без IPv6-адреса".into());
    } else if let Some((h, port)) = authority.split_once(':') {
        if port.is_empty() || port.contains(':') {
            return Err(
                "Поддерживается DNS-over-TLS (порт 853). Укажите домен без нестандартного порта"
                    .into(),
            );
        }
        let port_num: u16 = port.parse().map_err(|_| {
            "Поддерживается DNS-over-TLS (порт 853). Укажите домен без нестандартного порта"
                .to_owned()
        })?;
        let allowed_port = port_num == DOT_PORT || (is_https && port_num == 443);
        if !allowed_port {
            return Err(
                "Поддерживается DNS-over-TLS (порт 853). Укажите домен без нестандартного порта"
                    .into(),
            );
        }
        h
    } else {
        authority
    };
    let host = host_part.trim_end_matches('.');
    checked_hostname(host)
}

pub(crate) fn checked_hostname(input: &str) -> Result<String, String> {
    // DNS authentication requires the exact hostname from the trusted profile.
    // Reject URLs, ports, IP literals, control characters and whitespace.
    let host = input.trim().to_ascii_lowercase();
    if host.len() < 4 || host.len() > 253 || host.parse::<IpAddr>().is_ok() {
        return Err("Укажите полное DNS-имя сервера, без IP-адреса".into());
    }
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err("Локальные имена нельзя использовать как персональный DoT-сервер".into());
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2
        || labels.iter().any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part
                    .bytes()
                    .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'-')
        })
    {
        return Err("Некорректное DNS-имя. Нужен хост без https://, пути и порта".into());
    }
    Ok(host)
}

fn exchange<S: DnsIo>(stream: &mut S, id: u16, kind: u16) -> Result<EndpointProbe, &'static str> {
    let query = query_packet(id, kind);
    let size = u16::try_from(query.len()).map_err(|_| "Слишком большой DNS-запрос")?;
    let started = Instant::now();
    stream
        .write_all(&size.to_be_bytes())
        .and_then(|_| stream.write_all(&query))
        .and_then(|_| stream.flush())
        .map_err(|_| "Не удалось отправить DNS-запрос внутри TLS")?;

    let deadline = Instant::now() + IO_TIMEOUT;
    let mut header = [0u8; 2];
    read_exact_until(stream, &mut header, deadline)?;
    let length = u16::from_be_bytes(header) as usize;
    if !(12..=MAX_DNS_FRAME).contains(&length) {
        return Err("Некорректный размер DNS-ответа внутри TLS");
    }
    let mut packet = vec![0u8; length];
    read_exact_until(stream, &mut packet, deadline)?;
    let answer_count =
        parse_reply(&packet, id, kind).map_err(|_| "DNS-ответ внутри TLS не прошёл проверку")?;
    Ok(EndpointProbe {
        ok: true,
        latency_ms: Some(started.elapsed().as_millis().try_into().unwrap_or(u64::MAX)),
        answer_count,
        error: None,
    })
}

/// Performs a strict upstream check without persisting the hostname.
/// Verifies the certificate chain AND authentication hostname using native-tls.
/// TCP 853 is fixed, and no fallback to cleartext DNS is allowed.
pub fn probe_dot_strict(input: &str) -> Result<DotProbeReport, String> {
    let host = normalize_dns_input(input)?;
    // Diagnostic for a NEW hostname. Bootstrap resolution uses the OS.
    let addresses = (host.as_str(), DOT_PORT)
        .to_socket_addrs()
        .map_err(|_| "Windows не смогла определить IP-адрес DoT-сервера".to_owned())?;
    probe_dot_using_addresses(&host, addresses)
}

fn build_a_query(id: u16, encoded_qname: &[u8]) -> Vec<u8> {
    let mut request = vec![
        (id >> 8) as u8,
        (id & 0xff) as u8,
        0x01,
        0x00,
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
    ];
    request.extend_from_slice(encoded_qname);
    request.extend_from_slice(&1u16.to_be_bytes()); // QTYPE = A
    request.extend_from_slice(&1u16.to_be_bytes()); // QCLASS = IN
    request
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || is_cgnat)
}

fn parse_first_public_a_record(
    packet: &[u8],
    expected_id: u16,
    expected_qname: &[u8],
) -> Option<Ipv4Addr> {
    if packet.len() < 12 {
        return None;
    }
    if u16::from_be_bytes([packet[0], packet[1]]) != expected_id {
        return None;
    }
    if packet[2] & 0x80 == 0 || packet[2] & 0x78 != 0 {
        return None;
    }
    if packet[3] & 0x0f != 0 {
        return None;
    }
    if u16::from_be_bytes([packet[4], packet[5]]) != 1 {
        return None;
    }
    let answer_count = u16::from_be_bytes([packet[6], packet[7]]);
    if answer_count == 0 {
        return None;
    }
    let question_end = 12 + expected_qname.len() + 4;
    if packet.len() < question_end
        || !packet[12..12 + expected_qname.len()].eq_ignore_ascii_case(expected_qname)
    {
        return None;
    }
    let qtype = u16::from_be_bytes([
        packet[12 + expected_qname.len()],
        packet[13 + expected_qname.len()],
    ]);
    let qclass = u16::from_be_bytes([
        packet[14 + expected_qname.len()],
        packet[15 + expected_qname.len()],
    ]);
    if qtype != 1 || qclass != 1 {
        return None;
    }
    let mut cursor = question_end;
    for _ in 0..answer_count {
        let (_owner, next) = decode_dns_name(packet, cursor)?;
        cursor = next;
        if packet.len() < cursor + 10 {
            return None;
        }
        let rr_type = u16::from_be_bytes([packet[cursor], packet[cursor + 1]]);
        let rr_class = u16::from_be_bytes([packet[cursor + 2], packet[cursor + 3]]);
        let rdlen = u16::from_be_bytes([packet[cursor + 8], packet[cursor + 9]]) as usize;
        cursor += 10;
        let data_end = cursor.checked_add(rdlen)?;
        if data_end > packet.len() {
            return None;
        }
        if rr_type == 1 && rr_class == 1 && rdlen == 4 {
            let ip = Ipv4Addr::new(
                packet[cursor],
                packet[cursor + 1],
                packet[cursor + 2],
                packet[cursor + 3],
            );
            if is_public_ipv4(ip) {
                return Some(ip);
            }
        }
        cursor = data_end;
    }
    None
}

fn exchange_egress_ipv4<S: DnsIo>(
    stream: &mut S,
    id: u16,
    encoded_qname: &[u8],
) -> Option<Ipv4Addr> {
    let query = build_a_query(id, encoded_qname);
    let size = u16::try_from(query.len()).ok()?;
    stream
        .write_all(&size.to_be_bytes())
        .and_then(|_| stream.write_all(&query))
        .and_then(|_| stream.flush())
        .ok()?;
    let deadline = Instant::now() + IO_TIMEOUT;
    let mut header = [0u8; 2];
    read_exact_until(stream, &mut header, deadline).ok()?;
    let length = u16::from_be_bytes(header) as usize;
    if !(12..=MAX_DNS_FRAME).contains(&length) {
        return None;
    }
    let mut packet = vec![0u8; length];
    read_exact_until(stream, &mut packet, deadline).ok()?;
    parse_first_public_a_record(&packet, id, encoded_qname)
}

/// Probe the authenticated DoT resolver's real egress IP via `whoami.akamai.net`
/// (with `myip.opendns.com` fallback). Returns `None` if probing fails.
pub fn probe_dot_egress_ip(host: &str, addresses: &[SocketAddr]) -> Option<IpAddr> {
    let canonical = checked_hostname(host).ok()?;
    if addresses.is_empty()
        || addresses.len() > MAX_IP_ADDRESSES
        || addresses.iter().any(|addr| {
            addr.port() != DOT_PORT
                || addr.ip().is_loopback()
                || addr.ip().is_unspecified()
                || addr.ip().is_multicast()
        })
    {
        return None;
    }
    let connector = TlsConnector::builder()
        .min_protocol_version(Some(native_tls::Protocol::Tlsv12))
        .build()
        .ok()?;
    let mut tls = connect_authenticated(&canonical, addresses.iter().copied(), &connector).ok()?;
    const WHOAMI_AKAMAI: &[u8] = b"\x06whoami\x06akamai\x03net\x00";
    const MYIP_OPENDNS: &[u8] = b"\x04myip\x07opendns\x03com\x00";
    for qname in [WHOAMI_AKAMAI, MYIP_OPENDNS] {
        let id = NEXT_DNS_ID.fetch_add(1, Ordering::Relaxed);
        if let Some(ip) = exchange_egress_ipv4(&mut tls, id, qname) {
            return Some(IpAddr::V4(ip));
        }
    }
    None
}

/// Checks an already saved DoT profile without asking Windows to resolve its
/// hostname again. This avoids DNS bootstrap loops while system DNS is active
/// and never exposes the customer's personalized domain to the GUI.
pub fn probe_dot_pinned(host: &str, addresses: &[SocketAddr]) -> Result<DotProbeReport, String> {
    let host = checked_hostname(host)?;
    if addresses.is_empty()
        || addresses.len() > MAX_IP_ADDRESSES
        || addresses.iter().any(|addr| {
            addr.port() != DOT_PORT
                || addr.ip().is_loopback()
                || addr.ip().is_unspecified()
                || addr.ip().is_multicast()
        })
    {
        return Err("Некорректные сохранённые адреса DoT".to_owned());
    }
    probe_dot_using_addresses(&host, addresses.iter().copied())
}

fn probe_dot_using_addresses(
    host: &str,
    addresses: impl Iterator<Item = SocketAddr>,
) -> Result<DotProbeReport, String> {
    let started = Instant::now();
    let mut tls_builder = TlsConnector::builder();
    // Explicitly disallow TLS 1.0/1.1 even when an older Windows policy allows them.
    tls_builder.min_protocol_version(Some(native_tls::Protocol::Tlsv12));
    let connector = tls_builder
        .build()
        .map_err(|_| "Не удалось создать системный TLS-контекст Windows".to_owned())?;
    let mut tls = connect_authenticated(host, addresses, &connector)?;

    let a_id = NEXT_DNS_ID.fetch_add(1, Ordering::Relaxed);
    let ipv4 = match exchange(&mut tls, a_id, 1) {
        Ok(probe) => probe,
        Err(error) => EndpointProbe::failure(error),
    };
    let ipv6 = if ipv4.ok {
        let aaaa_id = NEXT_DNS_ID.fetch_add(1, Ordering::Relaxed);
        match exchange(&mut tls, aaaa_id, 28) {
            Ok(probe) => probe,
            Err(error) => EndpointProbe::failure(error),
        }
    } else {
        EndpointProbe::failure("AAAA не проверялась: предыдущий запрос A завершился ошибкой")
    };
    let complete = ipv4.ok && ipv6.ok;
    Ok(DotProbeReport {
        tls_verified: true,
        ipv4,
        ipv6,
        elapsed_ms: started.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
        complete,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn saved_probe_rejects_missing_or_unsafe_pinned_servers_before_network_io() {
        assert!(probe_dot_pinned("dns.example.net", &[]).is_err());
        assert!(probe_dot_pinned(
            "dns.example.net",
            &[SocketAddr::from(([127, 0, 0, 1], DOT_PORT))]
        )
        .is_err());
        assert!(probe_dot_pinned(
            "dns.example.net",
            &[SocketAddr::from(([198, 51, 100, 1], 443))]
        )
        .is_err());
    }

    struct FakeTls {
        incoming: Cursor<Vec<u8>>,
        sent: Vec<u8>,
    }

    impl Read for FakeTls {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.incoming.read(buf)
        }
    }
    impl DnsIo for FakeTls {
        fn set_read_budget(&self, _: Duration) -> io::Result<()> {
            Ok(())
        }
    }
    impl Write for FakeTls {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.sent.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn valid_reply(id: u16, qtype: u16) -> Vec<u8> {
        let mut answer = query_packet(id, qtype);
        answer[2] = 0x81;
        answer[3] = 0x80;
        answer[7] = 1;
        answer.extend_from_slice(&[0xc0, 0x0c]);
        answer.extend_from_slice(&qtype.to_be_bytes());
        answer.extend_from_slice(&1u16.to_be_bytes());
        answer.extend_from_slice(&60u32.to_be_bytes());
        let addr = if qtype == 1 {
            vec![93, 184, 215, 14]
        } else {
            vec![0u8; 16]
        };
        answer.extend_from_slice(&(addr.len() as u16).to_be_bytes());
        answer.extend_from_slice(&addr);
        let mut framed = (answer.len() as u16).to_be_bytes().to_vec();
        framed.extend_from_slice(&answer);
        framed
    }

    #[test]
    fn host_validation_rejects_urls_ports_ip_literals_and_local() {
        for host in [
            "",
            "localhost",
            "resolver.local",
            "127.0.0.1",
            "::1",
            "https://dns.example.com",
            "dns.example.com:853",
            "dns.example.com/path",
            "bad..example.com",
            "-bad.example.com",
            "dns.example.com\nInjected",
            "dns_example.com",
        ] {
            assert!(checked_hostname(host).is_err(), "Accepted invalid hostname");
        }
        assert_eq!(
            checked_hostname("  A1B2.dns.example.com  ").unwrap(),
            "a1b2.dns.example.com"
        );
    }

    #[test]
    fn normalize_dns_input_accepts_links_and_rejects_invalid() {
        assert_eq!(
            normalize_dns_input("abc.dns.mnebyvpn.site").unwrap(),
            "abc.dns.mnebyvpn.site"
        );
        assert_eq!(
            normalize_dns_input("tls://dns.adguard-dns.com:853").unwrap(),
            "dns.adguard-dns.com"
        );
        assert_eq!(
            normalize_dns_input("https://dns.google/dns-query").unwrap(),
            "dns.google"
        );
        assert_eq!(
            normalize_dns_input("https://dns.quad9.net:443/dns-query").unwrap(),
            "dns.quad9.net"
        );
        assert_eq!(
            normalize_dns_input("dot://one.one.one.one.").unwrap(),
            "one.one.one.one"
        );
        assert_eq!(
            normalize_dns_input("  DNS.NextDNS.io  ").unwrap(),
            "dns.nextdns.io"
        );
        for bad in [
            "",
            "ftp://dns.example.com",
            "dns.example.com:9999",
            "tls://dns.example.com:443",
            "https://user:pass@dns.example.com/dns-query",
            "1.1.1.1",
            "https://[::1]/dns-query",
            "localhost",
            "dns.example.com\nInjected",
            "dns example.com",
        ] {
            assert!(
                normalize_dns_input(bad).is_err(),
                "Should reject DNS input: {bad}"
            );
        }
    }

    #[test]
    fn dot_message_framing_validates_a_and_aaaa() {
        for kind in [1, 28] {
            let mut tls = FakeTls {
                incoming: Cursor::new(valid_reply(0x1248, kind)),
                sent: vec![],
            };
            let probe = exchange(&mut tls, 0x1248, kind).unwrap();
            assert!(probe.ok);
            let sent_len = u16::from_be_bytes([tls.sent[0], tls.sent[1]]) as usize;
            assert_eq!(sent_len, tls.sent.len() - 2);
            assert_eq!(&tls.sent[2..4], &[0x12, 0x48]);
        }
    }

    #[test]
    fn candidates_prefer_ipv4_and_retry_both_families() {
        use std::net::{Ipv4Addr, Ipv6Addr, SocketAddrV4, SocketAddrV6};
        let v6 = SocketAddr::V6(SocketAddrV6::new(Ipv6Addr::LOCALHOST, 853, 0, 0));
        let v4 = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192, 0, 2, 10), 853));
        assert_eq!(candidate_addresses([v6, v6, v4].into_iter()), vec![v4, v6]);
        assert_eq!(candidate_addresses(std::iter::empty()).len(), 0);
        let many = std::iter::repeat(v4).take(100);
        assert_eq!(candidate_addresses(many), vec![v4]);
    }

    #[test]
    fn slow_dns_frame_cannot_ignore_deadline() {
        let mut tls = FakeTls {
            incoming: Cursor::new(valid_reply(6, 1)),
            sent: vec![],
        };
        let mut bytes = [0u8; 2];
        let expired = Instant::now() - Duration::from_millis(1);
        assert!(read_exact_until(&mut tls, &mut bytes, expired).is_err());
    }

    #[test]
    fn dot_rejects_replayed_oversized_and_truncated_frames() {
        let mut replay = FakeTls {
            incoming: Cursor::new(valid_reply(1, 1)),
            sent: vec![],
        };
        assert!(exchange(&mut replay, 2, 1).is_err());
        let mut big = FakeTls {
            incoming: Cursor::new(5000u16.to_be_bytes().to_vec()),
            sent: vec![],
        };
        assert!(exchange(&mut big, 3, 1).is_err());
        let mut truncated = valid_reply(4, 1);
        truncated.pop();
        let mut tls = FakeTls {
            incoming: Cursor::new(truncated),
            sent: vec![],
        };
        assert!(exchange(&mut tls, 4, 1).is_err());
    }

    #[test]
    fn egress_a_parser_extracts_public_ipv4_skips_cname_and_rejects_private() {
        const QNAME: &[u8] = b"\x06whoami\x06akamai\x03net\x00";
        let make_reply = |id: u16, rcode: u8, cname: bool, ip: [u8; 4]| {
            let mut pkt = build_a_query(id, QNAME);
            pkt[2] = 0x81;
            pkt[3] = 0x80 | (rcode & 0x0f);
            pkt[7] = if cname { 2 } else { 1 };
            if cname {
                pkt.extend_from_slice(&[0xc0, 0x0c]);
                pkt.extend_from_slice(&5u16.to_be_bytes()); // CNAME
                pkt.extend_from_slice(&1u16.to_be_bytes());
                pkt.extend_from_slice(&60u32.to_be_bytes());
                let target = b"\x04edge\x03net\x00";
                pkt.extend_from_slice(&(target.len() as u16).to_be_bytes());
                pkt.extend_from_slice(target);
            }
            pkt.extend_from_slice(&[0xc0, 0x0c]);
            pkt.extend_from_slice(&1u16.to_be_bytes()); // A
            pkt.extend_from_slice(&1u16.to_be_bytes());
            pkt.extend_from_slice(&60u32.to_be_bytes());
            pkt.extend_from_slice(&4u16.to_be_bytes());
            pkt.extend_from_slice(&ip);
            pkt
        };
        assert_eq!(
            parse_first_public_a_record(
                &make_reply(0x42, 0, false, [74, 63, 24, 200]),
                0x42,
                QNAME
            ),
            Some(Ipv4Addr::new(74, 63, 24, 200))
        );
        assert_eq!(
            parse_first_public_a_record(
                &make_reply(0x43, 0, true, [89, 125, 90, 101]),
                0x43,
                QNAME
            ),
            Some(Ipv4Addr::new(89, 125, 90, 101))
        );
        assert_eq!(
            parse_first_public_a_record(&make_reply(0x44, 0, false, [10, 0, 0, 1]), 0x44, QNAME),
            None
        );
        assert_eq!(
            parse_first_public_a_record(&make_reply(0x45, 0, false, [127, 0, 0, 1]), 0x45, QNAME),
            None
        );
        assert_eq!(
            parse_first_public_a_record(
                &make_reply(0x46, 0, false, [74, 63, 24, 200]),
                0x99,
                QNAME
            ),
            None
        );
        assert_eq!(
            parse_first_public_a_record(
                &make_reply(0x47, 3, false, [74, 63, 24, 200]),
                0x47,
                QNAME
            ),
            None
        );
    }
}
