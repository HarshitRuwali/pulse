internal import Darwin

/// Looks for a Tailscale address: 100.64.0.0/10 or fd7a:115c:a1e0::/48. Any VPN
/// creates a utun interface, so the interface alone proves nothing.
enum TailnetAddress {
  static func isPresent() -> Bool {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0, let first else { return false }
    defer { freeifaddrs(first) }
    for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
      guard item.pointee.ifa_flags & UInt32(IFF_UP) != 0,
            String(cString: item.pointee.ifa_name).hasPrefix("utun"),
            let address = item.pointee.ifa_addr else { continue }
      switch Int32(address.pointee.sa_family) {
      case AF_INET:
        let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
          UInt32(bigEndian: $0.pointee.sin_addr.s_addr)
        }
        if ip & 0xffc0_0000 == 0x6440_0000 { return true }
      case AF_INET6:
        let ip = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_addr }
        if withUnsafeBytes(of: ip, { $0.starts(with: [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]) }) { return true }
      default: continue
      }
    }
    return false
  }
}
