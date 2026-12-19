use std::sync::OnceLock;
use std::time::Duration;

pub const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Settings tuned for mobile networks: operators silently drop idle connections
/// (CGNAT), and the network can switch Wi-Fi <-> mobile at any moment.
/// - short pool idle time + TCP keepalive so dead pooled connections aren't reused;
/// - read timeout so a dead connection fails fast instead of hanging forever
///   (it's per read, so long audio streams are fine).
fn builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(BROWSER_UA)
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(25))
        .pool_idle_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(15))
}

/// One shared HTTP client for every provider (connection pooling, gzip/brotli).
pub fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| builder().build().expect("http client"))
}

/// YouTube stream links are bound to the IP that requested them (`ip=` in the URL).
/// Mobile networks have both IPv4 and IPv6, and a link made over IPv6 fails with 403
/// when fetched over IPv4 (and vice versa). This picks a client pinned to the same
/// IP family as the link; for other URLs it's the normal client.
pub fn client_for(url: &str) -> &'static reqwest::Client {
    static V4: OnceLock<reqwest::Client> = OnceLock::new();
    static V6: OnceLock<reqwest::Client> = OnceLock::new();
    let ip = url::Url::parse(url)
        .ok()
        .and_then(|u| u.query_pairs().find(|(k, _)| k == "ip").map(|(_, v)| v.into_owned()));
    match ip {
        Some(ip) if ip.contains(':') => V6.get_or_init(|| {
            builder()
                .local_address(std::net::IpAddr::V6(std::net::Ipv6Addr::UNSPECIFIED))
                .build()
                .expect("http client v6")
        }),
        Some(ip) if ip.contains('.') => V4.get_or_init(|| {
            builder()
                .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
                .build()
                .expect("http client v4")
        }),
        _ => client(),
    }
}

/// Turns any error into a String so it can cross the Tauri IPC boundary.
pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}
