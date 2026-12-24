package httpx

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// ClientAddress returns the IP address a request comes from. proxies is how many proxies the installation says stand
// between the browser and this server: each adds the address it was called from to the end of X-Forwarded-For, so the
// browser's is that many entries from the end, and whatever stands before it the browser may have made up itself.
//
// certain is false where that says nothing: the installation names no proxies, or the header has fewer entries. The
// address is then that of the connection, which behind a proxy is the proxy's and therefore everybody's.
func ClientAddress(r *http.Request, proxies int) (address netip.Addr, certain bool) {
	if proxies > 0 {
		entries := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		if len(entries) >= proxies {
			if address, ok := parseAddress(entries[len(entries)-proxies]); ok {
				return address, true
			}
		}
	}
	address, _ = parseAddress(r.RemoteAddr)
	return address, false
}

// parseAddress reads an address with or without a port, as some proxies write one.
func parseAddress(value string) (netip.Addr, bool) {
	value = strings.TrimSpace(value)
	if host, _, err := net.SplitHostPort(value); err == nil {
		value = host
	}
	address, err := netip.ParseAddr(strings.Trim(value, "[]"))
	if err != nil {
		return netip.Addr{}, false
	}
	return address.Unmap().WithZone(""), true
}
