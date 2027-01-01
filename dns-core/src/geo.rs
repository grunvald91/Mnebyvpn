//! Automatic country detection for DoT resolvers.
//! Checks explicit MNEBY zone markers first, then falls back to bounded
//! HTTPS GeoIP lookups using the pinned resolver IP (zero extra dependencies).

use native_tls::{Protocol, TlsConnector};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

const GEO_TIMEOUT: Duration = Duration::from_millis(2500);
const MAX_HTTP_BYTES: usize = 8192;

/// True iff `code` is exactly two lowercase ASCII letters (`a`..=`z`).
pub fn is_valid_country_code(code: &str) -> bool {
    code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_lowercase())
}

/// Offline-only fallback for the two unambiguous legacy MNEBY zones.
/// Never guess country from `.by.mnebyvpn.site` (which may route via DE)
/// or any third-party hostname — live egress/server IP GeoIP runs first.
pub fn detect_country_from_host(host: &str) -> Option<String> {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let prefix = normalized.strip_suffix(".mnebyvpn.site")?;
    let zone = prefix.rsplit('.').next()?;
    if prefix == zone {
        return None;
    }
    match zone {
        "dns" => Some("de".to_owned()),
        "fi" => Some("fi".to_owned()),
        _ => None,
    }
}

/// Detect the country code for a DoT resolver:
/// 1. Send a real test A query over DoT (`whoami.akamai.net` / `myip.opendns.com`)
///    and look up the resolver's egress IP via GeoIP.
/// 2. Fall back to GeoIP on the resolved DoT server IP.
/// 3. Only if offline / GeoIP fails completely, fall back to unambiguous legacy
///    MNEBY zone markers (`*.dns.mnebyvpn.site` -> `de`, `*.fi.mnebyvpn.site` -> `fi`),
///    otherwise `"xx"`.
pub fn detect_country(host: &str, addresses: &[SocketAddr]) -> String {
    if let Some(egress_ip) = super::dot::probe_dot_egress_ip(host, addresses) {
        if let Some(code) = detect_country_from_ip(egress_ip) {
            return code;
        }
    }
    let server_ip = addresses
        .iter()
        .find(|addr| addr.is_ipv4())
        .or_else(|| addresses.first())
        .map(|addr| addr.ip());
    if let Some(ip) = server_ip {
        if let Some(code) = detect_country_from_ip(ip) {
            return code;
        }
    }
    detect_country_from_host(host).unwrap_or_else(|| "xx".to_owned())
}

fn normalize_detected_code(raw: &str) -> Option<String> {
    let code = raw.trim().to_ascii_lowercase();
    if is_valid_country_code(&code) && code != "xx" {
        Some(code)
    } else {
        None
    }
}

fn detect_country_from_ip(ip: IpAddr) -> Option<String> {
    let ip_str = ip.to_string();
    let providers: [(&str, String, fn(&str) -> Option<String>); 3] = [
        (
            "ipinfo.io",
            format!("/{ip_str}/country"),
            parse_plain_country,
        ),
        ("api.country.is", format!("/{ip_str}"), |body| {
            parse_json_string_field(body, "country")
        }),
        ("ipwho.is", format!("/{ip_str}"), |body| {
            parse_json_string_field(body, "country_code")
        }),
    ];
    let connector = TlsConnector::builder()
        .min_protocol_version(Some(Protocol::Tlsv12))
        .build()
        .ok()?;
    for (host, path, parser) in providers {
        if let Some(body) = https_get_body(host, &path, &connector) {
            if let Some(code) = parser(&body) {
                return Some(code);
            }
        }
    }
    None
}

fn https_get_body(host: &str, path: &str, connector: &TlsConnector) -> Option<String> {
    let addrs = (host, 443).to_socket_addrs().ok()?;
    let mut connected = None;
    for addr in addrs.take(4) {
        if let Ok(stream) = TcpStream::connect_timeout(&addr, GEO_TIMEOUT) {
            connected = Some(stream);
            break;
        }
    }
    let tcp = connected?;
    tcp.set_read_timeout(Some(GEO_TIMEOUT)).ok()?;
    tcp.set_write_timeout(Some(GEO_TIMEOUT)).ok()?;
    tcp.set_nodelay(true).ok()?;

    let mut tls = connector.connect(host, tcp).ok()?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: mnebyDNS/0.18\r\nAccept: application/json, text/plain\r\nConnection: close\r\n\r\n"
    );
    tls.write_all(request.as_bytes()).ok()?;
    tls.flush().ok()?;

    let mut raw = Vec::new();
    tls.take(MAX_HTTP_BYTES as u64 + 1)
        .read_to_end(&mut raw)
        .ok()?;
    parse_http_response(&raw)
}

fn parse_http_response(raw: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(raw).ok()?;
    let (head, body) = text
        .split_once("\r\n\r\n")
        .or_else(|| text.split_once("\n\n"))?;
    let mut lines = head.lines();
    let status_line = lines.next()?;
    let mut status_parts = status_line.split_whitespace();
    let _version = status_parts.next()?;
    let status_code = status_parts.next()?;
    if status_code != "200" {
        return None;
    }
    let chunked = lines.any(|line| {
        if let Some((name, value)) = line.split_once(':') {
            name.trim().eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
        } else {
            false
        }
    });
    if chunked {
        decode_chunked_body(body)
    } else {
        Some(body.to_owned())
    }
}

fn decode_chunked_body(body: &str) -> Option<String> {
    let mut out = String::new();
    let mut rest = body;
    loop {
        let (size_line, after_size) = rest.split_once("\r\n").or_else(|| rest.split_once('\n'))?;
        let hex = size_line.split(';').next()?.trim();
        let size = usize::from_str_radix(hex, 16).ok()?;
        if size == 0 {
            return Some(out);
        }
        if after_size.len() < size {
            return None;
        }
        out.push_str(&after_size[..size]);
        rest = &after_size[size..];
        if let Some(next) = rest.strip_prefix("\r\n") {
            rest = next;
        } else if let Some(next) = rest.strip_prefix('\n') {
            rest = next;
        } else {
            return None;
        }
    }
}

fn parse_plain_country(body: &str) -> Option<String> {
    normalize_detected_code(body)
}

fn parse_json_string_field(body: &str, field: &str) -> Option<String> {
    let needle = format!("\"{field}\"");
    let mut rest = body;
    while let Some(pos) = rest.find(&needle) {
        rest = &rest[pos + needle.len()..];
        let after_ws = rest.trim_start();
        let Some(after_colon) = after_ws.strip_prefix(':') else {
            continue;
        };
        let after_value_ws = after_colon.trim_start();
        let Some(after_quote) = after_value_ws.strip_prefix('"') else {
            continue;
        };
        let end = after_quote.find('"')?;
        let value = &after_quote[..end];
        return normalize_detected_code(value);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn country_code_validation_is_strict() {
        assert!(is_valid_country_code("de"));
        assert!(is_valid_country_code("fi"));
        assert!(is_valid_country_code("xx"));
        for bad in ["", "d", "usa", "DE", "d1", "../", "de "] {
            assert!(!is_valid_country_code(bad), "Should reject {bad:?}");
        }
    }

    #[test]
    fn detects_country_from_mneby_zones_without_guessing_generic_tlds() {
        assert_eq!(
            detect_country_from_host("abcdefghijkl.dns.mnebyvpn.site").as_deref(),
            Some("de")
        );
        assert_eq!(
            detect_country_from_host("short.fi.mnebyvpn.site").as_deref(),
            Some("fi")
        );
        // .by.mnebyvpn.site routes through Germany; never guess BY from hostname.
        assert_eq!(
            detect_country_from_host("abcdefghijkl.by.mnebyvpn.site"),
            None
        );
        assert_eq!(detect_country_from_host("x.NL.mnebyvpn.site."), None);
        assert_eq!(detect_country_from_host("dns.mnebyvpn.site"), None);
        assert_eq!(detect_country_from_host("dns.adguard-dns.com"), None);
        assert_eq!(detect_country_from_host("my.dns.io"), None);
    }

    #[test]
    fn parses_plain_chunked_and_json_http_responses() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nCY\n";
        let body = parse_http_response(plain).unwrap();
        assert_eq!(parse_plain_country(&body).as_deref(), Some("cy"));

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1a\r\n{\"country\":\"NL\",\"ip\":\"1\"}\n\r\n0\r\n\r\n";
        let cbody = parse_http_response(chunked).unwrap();
        assert_eq!(
            parse_json_string_field(&cbody, "country").as_deref(),
            Some("nl")
        );

        let ipwho = r#"{"ip":"94.140.14.14","success":true,"country_code": "US"}"#;
        assert_eq!(
            parse_json_string_field(ipwho, "country_code").as_deref(),
            Some("us")
        );

        let not_found = b"HTTP/1.1 404 Not Found\r\n\r\nDE";
        assert!(parse_http_response(not_found).is_none());

        assert_eq!(parse_plain_country("XX"), None);
        assert_eq!(parse_plain_country("ZZZ"), None);
        assert_eq!(
            parse_json_string_field(r#"{"country":"invalid"}"#, "country"),
            None
        );
    }
}
