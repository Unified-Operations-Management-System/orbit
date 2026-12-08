package domain

import (
	"errors"
	"fmt"
	"math"
	"time"

	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Business rules for simulated payroll (SCRUM-21), pay statements (SCRUM-18) and the
// yearly tax summary (SCRUM-19).
//
// Payroll is SIMULATED: it shows how approved hours turn into pay, but the deductions are
// simple estimates of Canadian payroll deductions for a bi-weekly pay period, not real
// payroll. Money is kept in whole cents so totals always add up.

type (
	RunID       string
	StatementID string
)

// Cents is an amount of money in cents.
type Cents int64

// Dollars formats cents as "$1,234.56".
func (c Cents) Dollars() string {
	sign := ""
	if c < 0 {
		sign, c = "-", -c
	}
	whole, frac := int64(c)/100, int64(c)%100
	s := fmt.Sprintf("%d", whole)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return fmt.Sprintf("%s$%s.%02d", sign, s, frac)
}

// Deduction estimates for a bi-weekly pay period (26 pays a year). These follow the shape
// of CPP, EI and income tax withholding but leave out maximums, credits and the other
// details of the real tables.
const (
	PaysPerYear       = 26
	CPPRate           = 0.0595 // employee CPP contribution rate
	CPPYearlyExempt   = 3500.0 // basic exemption, spread over the year's pays
	EIRate            = 0.0164 // employee EI premium rate (estimate)
	FederalTaxRate    = 0.14   // lowest federal bracket
	OntarioTaxRate    = 0.0505 // lowest Ontario bracket
	FederalBasicAmt   = 16452.0
	OntarioBasicAmt   = 12747.0
	OvertimeRateRatio = 1.5 // overtime is paid at time and a half
)

var (
	ErrPeriodNotClosed = errors.New("close the pay period before running payroll")
	ErrAlreadyRun      = errors.New("payroll has already been run for this pay period")
)

// PayRate is a member's hourly rate.
type PayRate struct {
	OrgID      oam.OrgID
	MemberID   oam.MemberID
	MemberName string
	Hourly     Cents
	UpdatedAt  time.Time
}

// MaxHourly caps a rate at $500/h to catch typing mistakes.
const MaxHourly Cents = 500_00

// ValidateRate checks an hourly rate: above zero and not absurd.
func ValidateRate(c Cents) error {
	if c <= 0 || c > MaxHourly {
		return ValidationError{Field: "hourlyRate", Message: "must be between $0.01 and $500.00 an hour"}
	}
	return nil
}

// Deductions withheld from one pay.
type Deductions struct {
	CPP, EI, IncomeTax Cents
}

// Total is everything withheld.
func (d Deductions) Total() Cents { return d.CPP + d.EI + d.IncomeTax }

// round turns dollars into whole cents.
func round(dollars float64) Cents { return Cents(math.Round(dollars * 100)) }

// GrossPay is regular hours at the rate plus overtime hours at time and a half.
func GrossPay(regular, overtime float64, hourly Cents) Cents {
	rate := float64(hourly) / 100
	return round(regular*rate + overtime*rate*OvertimeRateRatio)
}

// EstimateDeductions works out the withholding on one bi-weekly gross pay.
func EstimateDeductions(gross Cents) Deductions {
	g := float64(gross) / 100
	cpp := math.Max(0, (g-CPPYearlyExempt/PaysPerYear)*CPPRate)
	ei := g * EIRate
	yearly := g * PaysPerYear
	fed := math.Max(0, yearly-FederalBasicAmt) * FederalTaxRate
	ont := math.Max(0, yearly-OntarioBasicAmt) * OntarioTaxRate
	return Deductions{CPP: round(cpp), EI: round(ei), IncomeTax: round((fed + ont) / PaysPerYear)}
}

// PayStatement is one member's pay for one pay period.
type PayStatement struct {
	ID            StatementID
	OrgID         oam.OrgID
	RunID         RunID
	Period        PayPeriod
	MemberID      oam.MemberID
	MemberName    string
	RegularHours  float64
	OvertimeHours float64
	Hourly        Cents
	Gross         Cents
	Deductions    Deductions
	Net           Cents
}

// NewStatement works out a statement from approved hours and the member's rate.
func NewStatement(regular, overtime float64, hourly Cents) PayStatement {
	gross := GrossPay(regular, overtime, hourly)
	d := EstimateDeductions(gross)
	return PayStatement{
		RegularHours: regular, OvertimeHours: overtime, Hourly: hourly,
		Gross: gross, Deductions: d, Net: gross - d.Total(),
	}
}

// PayrollRun is one run of payroll for a closed pay period.
type PayrollRun struct {
	ID         RunID
	OrgID      oam.OrgID
	Period     PayPeriod
	RunByID    oam.MemberID
	RunByName  string
	RunAt      time.Time
	Statements []PayStatement
}

// Totals adds up a run's statements.
func (r PayrollRun) Totals() (gross, deductions, net Cents) {
	for _, s := range r.Statements {
		gross += s.Gross
		deductions += s.Deductions.Total()
		net += s.Net
	}
	return
}

// CanRunPayroll: only the owner and HR administrators handle pay.
func CanRunPayroll(role oam.Role) bool { return role == oam.RoleOwner || role == oam.RoleHRAdmin }

// MissingRateError says who has hours in the period but no pay rate.
type MissingRateError struct{ Names []string }

func (e MissingRateError) Error() string {
	return fmt.Sprintf("set a pay rate first for: %s", joinNames(e.Names))
}

// PendingCorrectionError says hours in the period are still waiting on review.
type PendingCorrectionError struct{ Names []string }

func (e PendingCorrectionError) Error() string {
	return fmt.Sprintf("review the pending time corrections first for: %s", joinNames(e.Names))
}

func joinNames(names []string) string {
	switch len(names) {
	case 0:
		return ""
	case 1:
		return names[0]
	}
	out := names[0]
	for i, n := range names[1:] {
		if i == len(names)-2 {
			out += " and " + n
		} else {
			out += ", " + n
		}
	}
	return out
}

// TaxSummary is a member's year of pay in the boxes of a T4 slip (SCRUM-19). It is built
// from the year's pay statements, by pay date.
type TaxSummary struct {
	MemberID   oam.MemberID
	MemberName string
	Year       int
	Statements int
	Box14      Cents // employment income
	Box16      Cents // employee's CPP contributions
	Box18      Cents // employee's EI premiums
	Box22      Cents // income tax deducted
	Box24      Cents // EI insurable earnings
	Box26      Cents // CPP pensionable earnings
}

// SummarizeYear adds up the statements whose pay date falls in year.
func SummarizeYear(year int, member oam.MemberID, name string, statements []PayStatement) TaxSummary {
	t := TaxSummary{MemberID: member, MemberName: name, Year: year}
	for _, s := range statements {
		if len(s.Period.PayDate) < 4 || s.Period.PayDate[:4] != fmt.Sprint(year) {
			continue
		}
		t.Statements++
		t.Box14 += s.Gross
		t.Box16 += s.Deductions.CPP
		t.Box18 += s.Deductions.EI
		t.Box22 += s.Deductions.IncomeTax
		t.Box24 += s.Gross
		t.Box26 += s.Gross
	}
	return t
}
