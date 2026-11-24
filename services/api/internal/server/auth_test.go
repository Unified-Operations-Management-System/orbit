package server

import (
	"net/http/httptest"
	"testing"
)

func TestClientIP(t *testing.T) {
	tests := []struct {
		name       string
		remoteAddr string
		forwarded  string
		trustProxy string
		want       string
	}{
		{"connection address", "10.0.0.9:5555", "", "", "10.0.0.9"},
		{"forwarded ignored without trust", "10.0.0.9:5555", "203.0.113.5, 10.0.0.1", "", "10.0.0.9"},
		{"forwarded used with trust", "10.0.0.9:5555", "203.0.113.5, 10.0.0.1", "1", "203.0.113.5"},
		{"trusted proxy without header", "10.0.0.9:5555", "", "1", "10.0.0.9"},
		{"address without a port", "10.0.0.9", "", "", "10.0.0.9"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_TRUST_PROXY", tc.trustProxy)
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
