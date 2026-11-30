package domain

import (
	"fmt"
	"math/big"
	"regexp"
	"strings"
)

// Money is kept as whole cents (int64) and every rate or ratio as an exact rational
// (math/big.Rat), so no figure ever passes through a float (Financial accuracy NFR).
// Rounding happens only at the points the business rules name, half away from zero.

// Cents is an amount of money in hundredths of its currency.
type Cents int64

var moneyPattern = regexp.MustCompile(`^(-)?(\d+)(?:\.(\d{1,2}))?$`)

// ParseMoney reads "1240", "1240.5" or "-1240.50".
func ParseMoney(s string) (Cents, error) {
	m := moneyPattern.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return 0, fmt.Errorf("not an amount: %q", s)
	}
	var whole, frac int64
	if _, err := fmt.Sscan(m[2], &whole); err != nil {
		return 0, fmt.Errorf("not an amount: %q", s)
	}
	if m[3] != "" {
		_, _ = fmt.Sscan(m[3]+strings.Repeat("0", 2-len(m[3])), &frac)
	}
	c := Cents(whole*100 + frac)
	if m[1] == "-" {
		c = -c
	}
	return c, nil
}

// String formats with exactly two decimals: "1240.00", "-87.25".
func (c Cents) String() string {
	sign := ""
	if c < 0 {
		sign, c = "-", -c
	}
	return fmt.Sprintf("%s%d.%02d", sign, c/100, c%100)
}

// Rat is the amount as an exact rational number of currency units.
func (c Cents) Rat() *big.Rat { return big.NewRat(int64(c), 100) }

// ParseDecimal reads a non-negative decimal such as an exchange rate ("1.3720") or a
// weight ("18.4") exactly.
func ParseDecimal(s string) (*big.Rat, error) {
	r, ok := new(big.Rat).SetString(strings.TrimSpace(s))
	if !ok || r.Sign() < 0 || strings.ContainsAny(s, "eE/") {
		return nil, fmt.Errorf("not a decimal: %q", s)
	}
	return r, nil
}

// RoundCents rounds a rational amount of currency units to the cent, halves away from zero.
func RoundCents(r *big.Rat) Cents {
	scaled := new(big.Rat).Mul(r, big.NewRat(100, 1))
	n, _ := new(big.Int).SetString(scaled.FloatString(0), 10)
	return Cents(n.Int64())
}

// Decimal formats r with places decimals, halves away from zero ("31.5717").
func Decimal(r *big.Rat, places int) string { return r.FloatString(places) }

// Rate formats an exchange rate the way the API sends it: four decimals.
func Rate(r *big.Rat) string { return Decimal(r, 4) }
