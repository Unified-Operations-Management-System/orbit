package server

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
)

type principalKey struct{}
type tokenKey struct{}
type clientIPKey struct{}

// Authenticate reads the bearer token, asks the Authenticator who it belongs to
// and stores the Principal, the raw token and the client's address in the request
// context. It never rejects a request itself: public operations ignore the
// principal, and protected ones answer 401 when PrincipalFrom finds none.
func Authenticate(auth app.Authenticator) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := context.WithValue(r.Context(), clientIPKey{}, clientIP(r))
			if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && token != "" {
				ctx = context.WithValue(ctx, tokenKey{}, token)
				if p, err := auth.Authenticate(ctx, token); err == nil {
					ctx = context.WithValue(ctx, principalKey{}, p)
				}
			}
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// PrincipalFrom returns the caller stored by Authenticate.
func PrincipalFrom(ctx context.Context) (app.Principal, bool) {
	p, ok := ctx.Value(principalKey{}).(app.Principal)
	return p, ok
}

// TokenFrom returns the bearer token stored by Authenticate.
func TokenFrom(ctx context.Context) (string, bool) {
	token, ok := ctx.Value(tokenKey{}).(string)
	return token, ok
}

// ClientIPFrom returns the address stored by Authenticate.
func ClientIPFrom(ctx context.Context) string {
	ip, _ := ctx.Value(clientIPKey{}).(string)
	return ip
}

// clientIP is the caller's address as the server can trust it. By default the
// connection address wins and X-Forwarded-For is ignored, because any caller can
// set that header. Only when ORBIT_TRUSTED_PROXY_HOPS and
// ORBIT_TRUSTED_PROXY_CIDRS are both set is the forwarded chain walked from the
// right, skipping only the addresses of trusted proxies.
func clientIP(r *http.Request) string {
	cfg := loadTrustedProxyConfig()
	if !cfg.enabled() {
		return remoteHost(r)
	}
	ip, ok := resolveClientIP(r.Header.Get("X-Forwarded-For"), cfg)
	if !ok {
		// The forwarded chain is missing, malformed or carries a spoofed hop:
		// fail closed with an address that passes no trusted-network check.
		return ""
	}
	return ip
}

// remoteHost is the peer address from the connection, without its port.
func remoteHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// trustedProxyConfig is the parsed ORBIT_TRUSTED_PROXY_* configuration: how many
// reverse proxies stand in front of the API and which addresses they connect
// from. Both must be set before any X-Forwarded-For value is trusted.
type trustedProxyConfig struct {
	hops  int
	cidrs []netip.Prefix
}

// enabled reports whether the proxy chain is fully configured.
func (c trustedProxyConfig) enabled() bool {
	return c.hops > 0 && len(c.cidrs) > 0
}

// isTrusted reports whether ip is one of the configured proxies.
func (c trustedProxyConfig) isTrusted(ip netip.Addr) bool {
	ip = ip.Unmap()
	for _, p := range c.cidrs {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// loadTrustedProxyConfig reads the proxy configuration from the environment.
// An unset or invalid value leaves the corresponding field at its zero value,
// which disables X-Forwarded-For trust (fail closed).
func loadTrustedProxyConfig() trustedProxyConfig {
	cfg := trustedProxyConfig{}
	if hops, err := strconv.Atoi(strings.TrimSpace(os.Getenv("ORBIT_TRUSTED_PROXY_HOPS"))); err == nil {
		cfg.hops = hops
	}
	for _, raw := range strings.Split(os.Getenv("ORBIT_TRUSTED_PROXY_CIDRS"), ",") {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		if p, err := netip.ParsePrefix(raw); err == nil {
			cfg.cidrs = append(cfg.cidrs, p)
		}
	}
	return cfg
}

// resolveClientIP walks an X-Forwarded-For chain from the right — the side the
// nearest proxy appends to — skipping only trusted proxies, and returns the
// first untrusted address as the client's. It rejects a chain that is empty,
// contains a value that is not an IP, or carries more trusted-proxy addresses
// than the configured hop budget (which would mean the client spoofed one).
func resolveClientIP(xff string, cfg trustedProxyConfig) (string, bool) {
	if strings.TrimSpace(xff) == "" {
		return "", false
	}
	parts := strings.Split(xff, ",")
	hops := cfg.hops
	for i := len(parts) - 1; i >= 0; i-- {
		ip, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
		if err != nil {
			return "", false
		}
		if !cfg.isTrusted(ip) {
			return ip.Unmap().String(), true
		}
		if hops <= 0 {
			return "", false
		}
		hops--
	}
	return "", false
}
