package domain_test

import (
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

func TestGrossPay(t *testing.T) {
	// 40 regular hours and 4 overtime hours at $19/h: 760 + 4 × 28.50 = 874.
	if got := domain.GrossPay(40, 4, 19_00); got != 874_00 {
		t.Fatalf("gross: %v", got.Dollars())
	}
	if got := domain.GrossPay(7.5, 0, 26_10); got != 195_75 {
		t.Fatalf("part hours: %v", got.Dollars())
	}
}

func TestEstimateDeductions(t *testing.T) {
	d := domain.EstimateDeductions(1520_00) // 80 h at $19
	// CPP: (1520 − 3500/26) × 5.95% = 82.43; EI: 1520 × 1.63% = 24.78
	// tax: ((39520 − 16452) × 14% + (39520 − 12747) × 5.05%) / 26 = 176.21
	if d.CPP != 82_43 || d.EI != 24_78 || d.IncomeTax != 176_21 {
		t.Fatalf("deductions: %+v", d)
	}
	s := domain.NewStatement(80, 0, 19_00)
	if s.Net != s.Gross-d.Total() || s.Net != 1236_58 {
		t.Fatalf("net: %v", s.Net.Dollars())
	}
	// A tiny pay owes nothing but EI.
	small := domain.EstimateDeductions(100_00)
	if small.CPP != 0 || small.IncomeTax != 0 || small.EI != 1_63 {
		t.Fatalf("small pay: %+v", small)
	}
}

func TestValidateRate(t *testing.T) {
	for rate, ok := range map[domain.Cents]bool{0: false, -5: false, 1: true, 19_00: true, 500_00: true, 500_01: false} {
		if got := domain.ValidateRate(rate) == nil; got != ok {
			t.Errorf("%d: valid=%v, want %v", rate, got, ok)
		}
	}
}

func TestDollars(t *testing.T) {
	for c, want := range map[domain.Cents]string{0: "$0.00", 5: "$0.05", 1236_43: "$1,236.43", 1234567_89: "$1,234,567.89", -2_50: "-$2.50"} {
		if got := c.Dollars(); got != want {
			t.Errorf("%d: %q, want %q", c, got, want)
		}
	}
}

func TestSummarizeYear(t *testing.T) {
	st := func(payDate string, gross domain.Cents) domain.PayStatement {
		s := domain.NewStatement(0, 0, 1)
		s.Gross, s.Deductions, s.Period.PayDate = gross, domain.EstimateDeductions(gross), payDate
		return s
	}
	sum := domain.SummarizeYear(2026, "m-3", "Sam Patel", []domain.PayStatement{
		st("2026-11-20", 1520_00), st("2026-12-04", 874_00), st("2027-01-01", 999_00),
	})
	if sum.Statements != 2 || sum.Box14 != 2394_00 || sum.Box24 != sum.Box14 {
		t.Fatalf("summary: %+v", sum)
	}
	d1, d2 := domain.EstimateDeductions(1520_00), domain.EstimateDeductions(874_00)
	if sum.Box16 != d1.CPP+d2.CPP || sum.Box22 != d1.IncomeTax+d2.IncomeTax {
		t.Fatalf("boxes: %+v", sum)
	}
}

func TestPayrollMessages(t *testing.T) {
	if got := (domain.MissingRateError{Names: []string{"Sam Patel", "Jordan Lee", "Riley Chen"}}).Error(); got != "set a pay rate first for: Sam Patel, Jordan Lee and Riley Chen" {
		t.Errorf("%q", got)
	}
}
