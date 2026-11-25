package domain

import (
	"crypto/sha256"
	"math"
	"net/netip"
	"slices"
	"time"
)

// AuthMethod is how a sign-in proves who the caller is.
type AuthMethod string

// The sign-in methods an organization may enable.
const (
	AuthMethodPassword AuthMethod = "password"
	AuthMethodBadgeQR  AuthMethod = "badge_qr"
	AuthMethodBadgeNFC AuthMethod = "badge_nfc"
)

// AllAuthMethods is every sign-in method, in display order.
var AllAuthMethods = []AuthMethod{AuthMethodPassword, AuthMethodBadgeQR, AuthMethodBadgeNFC}

// ParseAuthMethod returns the AuthMethod whose value equals s exactly.
func ParseAuthMethod(s string) (AuthMethod, error) {
	switch AuthMethod(s) {
	case AuthMethodPassword, AuthMethodBadgeQR, AuthMethodBadgeNFC:
		return AuthMethod(s), nil
	}
	return "", ValidationError{Field: "method", Message: "is not a known sign-in method"}
}

// SiteCheck is a condition on where a sign-in happens.
type SiteCheck string

// The site checks an organization may require per role.
const (
	SiteCheckNetwork     SiteCheck = "network"
	SiteCheckLocation    SiteCheck = "location"
	SiteCheckKioskDevice SiteCheck = "kiosk_device"
)

// AllSiteChecks is every site check, in display order.
var AllSiteChecks = []SiteCheck{SiteCheckNetwork, SiteCheckLocation, SiteCheckKioskDevice}

// ParseSiteCheck returns the SiteCheck whose value equals s exactly.
func ParseSiteCheck(s string) (SiteCheck, error) {
	switch SiteCheck(s) {
	case SiteCheckNetwork, SiteCheckLocation, SiteCheckKioskDevice:
		return SiteCheck(s), nil
	}
	return "", ValidationError{Field: "check", Message: "is not a known site check"}
}

// AllRoles is every role, in display order.
var AllRoles = []Role{RoleOwner, RoleSupervisor, RoleEmployee, RoleHRAdmin}

// DefaultSessionTTLMinutes is how long a session lasts when the policy doesn't
// say otherwise: one 12-hour shift.
const DefaultSessionTTLMinutes = 12 * 60

// Location is a point on Earth, in decimal degrees.
type Location struct {
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
}

// Geofence is a circle a sign-in must happen inside.
type Geofence struct {
	Lat     float64 `json:"lat"`
	Lng     float64 `json:"lng"`
	RadiusM float64 `json:"radiusM"`
}

// Validate checks that the centre is a real coordinate and the radius positive.
func (g Geofence) Validate() error {
	invalid := ValidationError{Field: "geofence", Message: "is not a valid fence"}
	if math.IsNaN(g.Lat) || math.IsNaN(g.Lng) || math.IsNaN(g.RadiusM) ||
		math.IsInf(g.Lat, 0) || math.IsInf(g.Lng, 0) || math.IsInf(g.RadiusM, 0) ||
		g.Lat < -90 || g.Lat > 90 || g.Lng < -180 || g.Lng > 180 || g.RadiusM <= 0 {
		return invalid
	}
	return nil
}

// Contains reports whether l is inside the fence, using the haversine distance
// on a spherical Earth. It is approximate at plant scale and deliberately so.
func (g Geofence) Contains(l Location) bool {
	return g.DistanceM(l) <= g.RadiusM
}

// DistanceM returns the haversine distance from the fence centre to l, in metres.
func (g Geofence) DistanceM(l Location) float64 {
	const earthRadiusM = 6371000.0
	rad := func(deg float64) float64 { return deg * math.Pi / 180 }
	lat1, lat2 := rad(g.Lat), rad(l.Lat)
	dLat := lat2 - lat1
	dLng := rad(l.Lng) - rad(g.Lng)
	h := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1)*math.Cos(lat2)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadiusM * math.Asin(math.Sqrt(h))
}

// SiteInput is what the request says about where it comes from.
type SiteInput struct {
	IP          netip.Addr
	Location    *Location
	KioskDevice bool
}

// AuthPolicy says which roles may use which sign-in methods, where they may
// sign in from, and how long their sessions last.
type AuthPolicy struct {
	Methods           map[Role][]AuthMethod `json:"methods"`
	SiteChecks        map[Role][]SiteCheck  `json:"siteChecks"`
	TrustedCIDRs      []string              `json:"trustedCidrs"`
	Geofence          *Geofence             `json:"geofence,omitempty"`
	SessionTTLMinutes map[AuthMethod]int    `json:"sessionTtlMinutes,omitempty"`
}

// DefaultAuthPolicy lets every role sign in with a password and requires no
// site check, so an organization that never edits its policy keeps working.
func DefaultAuthPolicy() AuthPolicy {
	p := AuthPolicy{
		Methods:    make(map[Role][]AuthMethod, len(AllRoles)),
		SiteChecks: make(map[Role][]SiteCheck, len(AllRoles)),
		SessionTTLMinutes: map[AuthMethod]int{
			AuthMethodPassword: DefaultSessionTTLMinutes,
			AuthMethodBadgeQR:  DefaultSessionTTLMinutes,
			AuthMethodBadgeNFC: DefaultSessionTTLMinutes,
		},
	}
	for _, r := range AllRoles {
		p.Methods[r] = []AuthMethod{AuthMethodPassword}
		p.SiteChecks[r] = []SiteCheck{}
	}
	// Floor staff sign in on the shared line tablet with a badge and PIN.
	p.Methods[RoleEmployee] = []AuthMethod{AuthMethodPassword, AuthMethodBadgeQR, AuthMethodBadgeNFC}
	return p
}

// Allowed reports whether role may sign in with method.
func (p AuthPolicy) Allowed(role Role, method AuthMethod) bool {
	return slices.Contains(p.Methods[role], method)
}

// AllMethods returns every method some role may use, in display order. It is
// what the sign-in screen may offer without knowing who the caller is.
func (p AuthPolicy) AllMethods() []AuthMethod {
	out := make([]AuthMethod, 0, len(AllAuthMethods))
	for _, m := range AllAuthMethods {
		for _, r := range AllRoles {
			if p.Allowed(r, m) {
				out = append(out, m)
				break
			}
		}
	}
	return out
}

// SatisfiesSite reports whether every site check configured for role passes.
// A role with no checks passes trivially.
func (p AuthPolicy) SatisfiesSite(role Role, in SiteInput) bool {
	for _, check := range p.SiteChecks[role] {
		switch check {
		case SiteCheckNetwork:
			if !p.ipTrusted(in.IP) {
				return false
			}
		case SiteCheckLocation:
			if p.Geofence == nil || in.Location == nil || !p.Geofence.Contains(*in.Location) {
				return false
			}
		case SiteCheckKioskDevice:
			if !in.KioskDevice {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// SessionTTLOf returns how long a session created with method lasts.
func (p AuthPolicy) SessionTTLOf(method AuthMethod) time.Duration {
	minutes := DefaultSessionTTLMinutes
	if v, ok := p.SessionTTLMinutes[method]; ok && v > 0 {
		minutes = v
	}
	return time.Duration(minutes) * time.Minute
}

// ipTrusted reports whether ip falls inside one of the trusted networks.
func (p AuthPolicy) ipTrusted(ip netip.Addr) bool {
	if !ip.IsValid() {
		return false
	}
	ip = ip.Unmap()
	for _, raw := range p.TrustedCIDRs {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil {
			continue
		}
		if prefix.Contains(ip) {
			return true
		}
	}
	return false
}

// Validate checks an edited policy: known roles, methods and checks, an entry
// for every role, parseable networks, a real geofence, and a positive TTL.
func (p AuthPolicy) Validate() error {
	for role := range p.Methods {
		if _, err := ParseRole(string(role)); err != nil {
			return ValidationError{Field: "methods", Message: "unknown role " + string(role)}
		}
	}
	for role := range p.SiteChecks {
		if _, err := ParseRole(string(role)); err != nil {
			return ValidationError{Field: "siteChecks", Message: "unknown role " + string(role)}
		}
	}
	for _, role := range AllRoles {
		methods, ok := p.Methods[role]
		if !ok {
			return ValidationError{Field: "methods", Message: "missing role " + string(role)}
		}
		seen := make(map[AuthMethod]bool, len(methods))
		for _, m := range methods {
			if _, err := ParseAuthMethod(string(m)); err != nil {
				return err
			}
			if seen[m] {
				return ValidationError{Field: "methods", Message: "duplicate method " + string(m)}
			}
			seen[m] = true
		}
		checks, ok := p.SiteChecks[role]
		if !ok {
			return ValidationError{Field: "siteChecks", Message: "missing role " + string(role)}
		}
		seenChecks := make(map[SiteCheck]bool, len(checks))
		for _, c := range checks {
			if _, err := ParseSiteCheck(string(c)); err != nil {
				return err
			}
			if seenChecks[c] {
				return ValidationError{Field: "siteChecks", Message: "duplicate check " + string(c)}
			}
			seenChecks[c] = true
		}
	}
	if len(p.Methods[RoleOwner]) == 0 {
		return ValidationError{Field: "methods", Message: "the owner needs at least one sign-in method"}
	}
	for _, raw := range p.TrustedCIDRs {
		if _, err := netip.ParsePrefix(raw); err != nil {
			return ValidationError{Field: "trustedCidrs", Message: "is not a valid CIDR: " + raw}
		}
	}
	if p.Geofence != nil {
		if err := p.Geofence.Validate(); err != nil {
			return err
		}
	}
	for method, minutes := range p.SessionTTLMinutes {
		if _, err := ParseAuthMethod(string(method)); err != nil {
			return ValidationError{Field: "sessionTtlMinutes", Message: "unknown method " + string(method)}
		}
		if minutes <= 0 {
			return ValidationError{Field: "sessionTtlMinutes", Message: "must be positive"}
		}
	}
	return nil
}

// HashToken returns the SHA-256 of a session token, the only form stored.
func HashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}
