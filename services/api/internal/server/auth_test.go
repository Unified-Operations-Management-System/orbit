package server

import (
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestClientIP(t *testing.T) {
	tests := []struct {
		name       string
		hops       string
		cidrs      string
		remoteAddr string
		forwarded  string
		want       string
	}{
		{"forged XFF ignored by default", "", "", "10.0.0.9:5555", "10.0.0.5", "10.0.0.9"},
		{"connection address", "", "", "10.0.0.9:5555", "", "10.0.0.9"},
		{"configured chain resolves client", "1", "10.0.0.0/8", "10.0.0.9:5555", "203.0.113.5, 10.0.0.1", "203.0.113.5"},
		{"missing forwarded chain fails closed", "1", "10.0.0.0/8", "10.0.0.9:5555", "", ""},
		{"spoofed proxy beyond hops fails closed", "1", "10.0.0.0/8", "10.0.0.9:5555", "10.0.0.5, 10.0.0.6", ""},
		{"hops without cidrs is not enabled", "1", "", "10.0.0.9:5555", "203.0.113.5", "10.0.0.9"},
		{"address without a port", "", "", "10.0.0.9", "", "10.0.0.9"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_TRUSTED_PROXY_HOPS", tc.hops)
			t.Setenv("ORBIT_TRUSTED_PROXY_CIDRS", tc.cidrs)
			r := httptest.NewRequest("GET", "/", nil)
			r.RemoteAddr = tc.remoteAddr
			if tc.forwarded != "" {
				r.Header.Set("X-Forwarded-For", tc.forwarded)
			}
			if got := clientIP(r); got != tc.want {
				t.Fatalf("clientIP = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestResolveClientIP(t *testing.T) {
	oneHop := trustedProxyConfig{hops: 1, cidrs: mustPrefixes(t, "10.0.0.0/8")}
	twoHops := trustedProxyConfig{hops: 2, cidrs: mustPrefixes(t, "10.0.0.0/8", "192.168.0.0/16")}

	tests := []struct {
		name string
		cfg  trustedProxyConfig
		xff  string
		want string
		ok   bool
	}{
		{"empty is rejected", oneHop, "", "", false},
		{"blank is rejected", oneHop, "  ", "", false},
		{"malformed entry is rejected", oneHop, "10.0.0.1, not-an-ip", "", false},
		{"single trusted proxy then client", oneHop, "203.0.113.5, 10.0.0.1", "203.0.113.5", true},
		{"client only", oneHop, "203.0.113.5", "203.0.113.5", true},
		{"all trusted, client missing", oneHop, "10.0.0.1", "", false},
		{"spoofed proxy beyond hop budget", oneHop, "203.0.113.5, 10.0.0.1, 10.0.0.2", "", false},
		{"two trusted proxies", twoHops, "203.0.113.5, 192.168.0.1, 10.0.0.1", "203.0.113.5", true},
		{"ipv4-mapped address is unmapped", oneHop, "::ffff:203.0.113.5, 10.0.0.1", "203.0.113.5", true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := resolveClientIP(tc.xff, tc.cfg)
			if ok != tc.ok || got != tc.want {
				t.Fatalf("resolveClientIP(%q) = %q, %v; want %q, %v", tc.xff, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func mustPrefixes(t *testing.T, raws ...string) []netip.Prefix {
	t.Helper()
	out := make([]netip.Prefix, 0, len(raws))
	for _, raw := range raws {
		p, err := netip.ParsePrefix(raw)
		if err != nil {
			t.Fatalf("ParsePrefix(%q): %v", raw, err)
		}
		out = append(out, p)
	}
	return out
}
