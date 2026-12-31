//! Finds the address other devices on the same Wi-Fi or cable network can reach.

use std::net::{IpAddr, Ipv4Addr};

/// Whether this address belongs to a home or office network, or to this PC, and not to the internet.
pub fn is_local_peer(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.is_private() || ip.is_link_local() || ip.is_loopback(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local() || ip.is_loopback(),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Adapter {
    pub ip: Ipv4Addr,
    pub prefix_len: u8,
    pub wifi: bool,
    /// A real network card, not one made by a VPN or a virtual machine.
    pub hardware: bool,
    pub has_gateway: bool,
    pub metric: u32,
    pub description: String,
}

impl Adapter {
    pub fn label(&self) -> &'static str {
        match (self.wifi, self.hardware) {
            (true, true) => "Wi-Fi",
            (true, false) => "Hotspot",
            _ => "Ethernet",
        }
    }

    fn network(&self) -> u32 {
        let mask = u32::MAX.checked_shl(32 - u32::from(self.prefix_len.min(32))).unwrap_or(0);
        u32::from(self.ip) & mask
    }
}

/// Some VPNs pretend to be a cable connection.
const VPN_NAMES: [&str; 11] = [
    "vpn", "tap-", "wintun", "wireguard", "tailscale", "zerotier", "hamachi", "anyconnect", "fortinet", "pangp", "sonicwall",
];

/// The best address first, plus a second one when the PC is really in two networks.
fn choose(mut adapters: Vec<Adapter>) -> Vec<Adapter> {
    adapters.retain(|a| {
        let name = a.description.to_lowercase();
        !(a.ip.is_loopback() || a.ip.is_link_local() || a.ip.is_unspecified())
            && !VPN_NAMES.iter().any(|vpn| name.contains(vpn))
            // Virtual machine networks have no way out; the PC's own Wi-Fi hotspot looks the same but is useful
            && (a.hardware || a.has_gateway || a.wifi)
    });
    adapters.sort_by_key(|a| (!a.has_gateway, !a.hardware, a.metric));
    let mut chosen: Vec<Adapter> = Vec::new();
    for a in adapters {
        if chosen.len() < 2 && chosen.iter().all(|c| c.network() != a.network()) {
            chosen.push(a);
        }
    }
    chosen
}

pub fn reachable_adapters() -> Vec<Adapter> {
    choose(list_adapters())
}

#[cfg(target_os = "windows")]
fn list_adapters() -> Vec<Adapter> {
    use windows::Win32::NetworkManagement::IpHelper::*;
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    const ETHERNET: u32 = 6;
    const WIFI: u32 = 71;

    let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size = 16 * 1024u32;
    let mut buffer: Vec<u64> = Vec::new();
    let mut found = Vec::new();
    for _ in 0..3 {
        buffer.resize(size as usize / 8 + 1, 0);
        let first = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: the buffer is aligned and at least `size` bytes; the list inside it is read before it is dropped
        let res = unsafe { GetAdaptersAddresses(AF_INET.0 as u32, flags, None, Some(first), &mut size) };
        if res == 111 {
            continue; // ERROR_BUFFER_OVERFLOW: `size` now says how much is needed
        }
        if res != 0 {
            break;
        }
        let mut next = first.cast_const();
        // SAFETY: Windows links the entries and addresses inside the buffer and ends each list with null
        while let Some(adapter) = unsafe { next.as_ref() } {
            next = adapter.Next;
            if adapter.OperStatus != IfOperStatusUp || !matches!(adapter.IfType, ETHERNET | WIFI) {
                continue;
            }
            let mut row = MIB_IF_ROW2 { InterfaceLuid: adapter.Luid, ..Default::default() };
            let hardware = unsafe { GetIfEntry2(&mut row) }.0 == 0 && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0;
            let description = unsafe { adapter.Description.to_string() }.unwrap_or_default();
            let mut address = adapter.FirstUnicastAddress.cast_const();
            while let Some(unicast) = unsafe { address.as_ref() } {
                address = unicast.Next;
                let Some(socket) = (unsafe { unicast.Address.lpSockaddr.cast::<SOCKADDR_IN>().as_ref() }) else { continue };
                if socket.sin_family != AF_INET {
                    continue;
                }
                found.push(Adapter {
                    ip: Ipv4Addr::from(u32::from_be(unsafe { socket.sin_addr.S_un.S_addr })),
                    prefix_len: unicast.OnLinkPrefixLength,
                    wifi: adapter.IfType == WIFI,
                    hardware,
                    has_gateway: !adapter.FirstGatewayAddress.is_null(),
                    metric: adapter.Ipv4Metric,
                    description: description.clone(),
                });
            }
        }
        break;
    }
    found
}

#[cfg(not(target_os = "windows"))]
fn list_adapters() -> Vec<Adapter> {
    let route = || -> Option<Ipv4Addr> {
        let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
        socket.connect("8.8.8.8:80").ok()?;
        match socket.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(ip) => Some(ip),
            _ => None,
        }
    };
    route()
        .map(|ip| Adapter { ip, prefix_len: 24, wifi: true, hardware: true, has_gateway: true, metric: 0, description: String::new() })
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(ip: [u8; 4], description: &str) -> Adapter {
        Adapter {
            ip: ip.into(),
            prefix_len: 24,
            wifi: false,
            hardware: true,
            has_gateway: true,
            metric: 25,
            description: description.into(),
        }
    }

    fn ips(adapters: Vec<Adapter>) -> Vec<String> {
        choose(adapters).iter().map(|a| a.ip.to_string()).collect()
    }

    #[test]
    fn only_addresses_of_the_own_network_are_local() {
        for ip in [
            "127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.137.20", "169.254.3.4", "::1", "fe80::1", "fd00::1", "::ffff:192.168.1.2",
        ] {
            assert!(is_local_peer(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.0.1", "100.64.0.1", "0.0.0.0", "2001:4860:4860::8888", "::ffff:8.8.8.8"] {
            assert!(!is_local_peer(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn vpn_and_virtual_networks_are_not_offered() {
        let home = Adapter { wifi: true, ..adapter([192, 168, 1, 20], "Intel(R) Wi-Fi 6") };
        let vpn = Adapter { hardware: false, metric: 1, ..adapter([10, 8, 0, 2], "TAP-Windows Adapter V9") };
        let vm = Adapter { hardware: false, has_gateway: false, ..adapter([172, 20, 0, 1], "Hyper-V Virtual Ethernet Adapter") };
        assert_eq!(ips(vec![vpn, vm, home]), ["192.168.1.20"]);
    }

    #[test]
    fn no_usable_network_gives_nothing() {
        assert!(ips(vec![]).is_empty());
        assert!(ips(vec![adapter([127, 0, 0, 1], "x"), adapter([169, 254, 3, 4], "y")]).is_empty());
    }

    #[test]
    fn two_addresses_only_for_two_networks() {
        let wifi = Adapter { wifi: true, metric: 35, ..adapter([192, 168, 1, 20], "Wi-Fi") };
        assert_eq!(ips(vec![wifi.clone(), adapter([192, 168, 1, 21], "Cable")]), ["192.168.1.21"]);
        assert_eq!(ips(vec![wifi.clone(), adapter([10, 0, 0, 5], "Cable")]), ["10.0.0.5", "192.168.1.20"]);

        let hotspot = Adapter { hardware: false, has_gateway: false, wifi: true, ..adapter([192, 168, 137, 1], "Microsoft Wi-Fi Direct") };
        assert_eq!(hotspot.label(), "Hotspot");
        assert_eq!(ips(vec![hotspot, wifi]), ["192.168.1.20", "192.168.137.1"]);
    }

    #[test]
    fn real_list_never_contains_this_pc_only_addresses() {
        assert!(reachable_adapters().iter().all(|a| !a.ip.is_loopback() && !a.ip.is_link_local()));
    }
}
