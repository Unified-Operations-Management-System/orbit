package server

import (
	"context"
	"net"
	"net/http"
	"os"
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

// clientIP is the caller's address: the connection's, unless a trusted proxy
// reports it. X-Forwarded-For is only read when ORBIT_TRUST_PROXY=1, because any
// caller can send that header.
func clientIP(r *http.Request) string {
	if os.Getenv("ORBIT_TRUST_PROXY") == "1" {
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			first, _, _ := strings.Cut(forwarded, ",")
			return strings.TrimSpace(first)
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
