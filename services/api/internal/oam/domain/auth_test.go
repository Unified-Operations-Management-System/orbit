package domain_test

import (
	"errors"
	"net/netip"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

func TestAuthPolicyAllowed(t *testing.T) {
	policy := domain.DefaultAuthPolicy()
	policy.Methods[domain.RoleEmployee] = []domain.AuthMethod{domain.AuthMethodPassword, domain.AuthMethodBadgeQR}

	cases := []struct {
		name   string
		role   domain.Role
		method domain.AuthMethod
		want   bool
	}{
		{"owner password", domain.RoleOwner, domain.AuthMethodPassword, true},
		{"employee password", domain.RoleEmployee, domain.AuthMethodPassword, true},
		{"employee badge qr", domain.RoleEmployee, domain.AuthMethodBadgeQR, true},
		{"employee badge nfc", domain.RoleEmployee, domain.AuthMethodBadgeNFC, false},
		{"supervisor badge qr", domain.RoleSupervisor, domain.AuthMethodBadgeQR, false},
	}
	for _, tc := range cases {
		if got := policy.Allowed(tc.role, tc.method); got != tc.want {
			t.Errorf("%s: Allowed(%s, %s) = %v, want %v", tc.name, tc.role, tc.method, got, tc.want)
		}
	}
}

func TestAuthPolicySatisfiesSite(t *testing.T) {
	const (
		plantLat = 43.2557
		plantLng = -79.8711
	)
	inside := &domain.Location{Lat: plantLat + 0.0005, Lng: plantLng + 0.0005} // ~70 m away
	outside := &domain.Location{Lat: plantLat + 0.02, Lng: plantLng + 0.02}    // ~2.5 km away

	withChecks := func(checks ...domain.SiteCheck) domain.AuthPolicy {
		p := domain.DefaultAuthPolicy()
		p.SiteChecks[domain.RoleEmployee] = checks
		return p
	}

	cases := []struct {
		name   string
		policy domain.AuthPolicy
		in     domain.SiteInput
		want   bool
	}{
		{"no checks passes", withChecks(), domain.SiteInput{}, true},
		{"network inside", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckNetwork)
			p.TrustedCIDRs = []string{"10.0.0.0/8"}
			return p
		}(), domain.SiteInput{IP: netip.MustParseAddr("10.2.3.4")}, true},
		{"network outside", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckNetwork)
			p.TrustedCIDRs = []string{"10.0.0.0/8"}
			return p
		}(), domain.SiteInput{IP: netip.MustParseAddr("192.168.1.10")}, false},
		{"network without address", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckNetwork)
			p.TrustedCIDRs = []string{"10.0.0.0/8"}
			return p
		}(), domain.SiteInput{}, false},
		{"location inside", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckLocation)
			p.Geofence = &domain.Geofence{Lat: plantLat, Lng: plantLng, RadiusM: 250}
			return p
		}(), domain.SiteInput{Location: inside}, true},
		{"location outside", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckLocation)
			p.Geofence = &domain.Geofence{Lat: plantLat, Lng: plantLng, RadiusM: 250}
			return p
		}(), domain.SiteInput{Location: outside}, false},
		{"location without position", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckLocation)
			p.Geofence = &domain.Geofence{Lat: plantLat, Lng: plantLng, RadiusM: 250}
			return p
		}(), domain.SiteInput{}, false},
		{"kiosk device present", withChecks(domain.SiteCheckKioskDevice), domain.SiteInput{KioskDevice: true}, true},
		{"kiosk device absent", withChecks(domain.SiteCheckKioskDevice), domain.SiteInput{}, false},
		{"every check must pass", func() domain.AuthPolicy {
			p := withChecks(domain.SiteCheckNetwork, domain.SiteCheckLocation)
			p.TrustedCIDRs = []string{"10.0.0.0/8"}
			p.Geofence = &domain.Geofence{Lat: plantLat, Lng: plantLng, RadiusM: 250}
			return p
		}(), domain.SiteInput{IP: netip.MustParseAddr("10.2.3.4"), Location: outside}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.policy.SatisfiesSite(domain.RoleEmployee, tc.in); got != tc.want {
				t.Fatalf("SatisfiesSite = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAuthPolicyValidate(t *testing.T) {
	tests := []struct {
		name  string
		edit  func(*domain.AuthPolicy)
		field string
	}{
		{name: "default", edit: func(*domain.AuthPolicy) {}},
		{name: "bad method", edit: func(p *domain.AuthPolicy) {
			p.Methods[domain.RoleEmployee] = []domain.AuthMethod{"telepathy"}
		}, field: "method"},
		{name: "bad check", edit: func(p *domain.AuthPolicy) {
			p.SiteChecks[domain.RoleEmployee] = []domain.SiteCheck{"vibes"}
		}, field: "check"},
		{name: "missing role", edit: func(p *domain.AuthPolicy) {
			delete(p.Methods, domain.RoleSupervisor)
		}, field: "methods"},
		{name: "owner has no method", edit: func(p *domain.AuthPolicy) {
			p.Methods[domain.RoleOwner] = nil
		}, field: "methods"},
		{name: "bad cidr", edit: func(p *domain.AuthPolicy) {
			p.TrustedCIDRs = []string{"10.0.0.0"}
		}, field: "trustedCidrs"},
		{name: "bad geofence", edit: func(p *domain.AuthPolicy) {
			p.Geofence = &domain.Geofence{Lat: 120, Lng: 0, RadiusM: 250}
		}, field: "geofence"},
		{name: "zero radius", edit: func(p *domain.AuthPolicy) {
			p.Geofence = &domain.Geofence{Lat: 43, Lng: -79, RadiusM: 0}
		}, field: "geofence"},
		{name: "non-positive ttl", edit: func(p *domain.AuthPolicy) {
			p.SessionTTLMinutes[domain.AuthMethodPassword] = 0
		}, field: "sessionTtlMinutes"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			p := domain.DefaultAuthPolicy()
			tc.edit(&p)
			err := p.Validate()
			if tc.field == "" {
				if err != nil {
					t.Fatalf("Validate: %v", err)
				}
				return
			}
			var ve domain.ValidationError
			if !errors.As(err, &ve) || ve.Field != tc.field {
				t.Fatalf("got %v, want ValidationError{Field: %s}", err, tc.field)
			}
		})
	}
}

func TestGeofenceContains(t *testing.T) {
	centre := domain.Location{Lat: 43.2557, Lng: -79.8711}
	fence := domain.Geofence{Lat: centre.Lat, Lng: centre.Lng, RadiusM: 100}

	if !fence.Contains(centre) {
		t.Fatal("the centre is not inside its own fence")
	}
	if fence.Contains(domain.Location{Lat: centre.Lat, Lng: centre.Lng + 0.01}) {
		t.Fatal("a point ~800 m east is inside a 100 m fence")
	}
}

func TestAllMethods(t *testing.T) {
	p := domain.DefaultAuthPolicy()
	if got := p.AllMethods(); len(got) != 1 || got[0] != domain.AuthMethodPassword {
		t.Fatalf("default methods = %v, want [password]", got)
	}
	p.Methods[domain.RoleEmployee] = []domain.AuthMethod{domain.AuthMethodBadgeQR, domain.AuthMethodBadgeNFC}
	if got := len(p.AllMethods()); got != 3 {
		t.Fatalf("methods after enabling badges = %d, want 3", got)
	}
}

func TestSessionActive(t *testing.T) {
	now := testNow()
	session := domain.Session{ExpiresAt: now.Add(time.Hour)}
	if !session.Active(now) {
		t.Fatal("a fresh session is not active")
	}
	session.Revoke(now)
	if session.Active(now) {
		t.Fatal("a revoked session is still active")
	}
	if !session.RevokedAt.Equal(now) {
		t.Fatalf("RevokedAt = %v, want %v", session.RevokedAt, now)
	}
	session.Revoke(now.Add(time.Hour))
	if !session.RevokedAt.Equal(now) {
		t.Fatal("revoking twice changed the first time")
	}
	expired := domain.Session{ExpiresAt: now}
	if expired.Active(now) {
		t.Fatal("a session at its expiry is still active")
	}
}
