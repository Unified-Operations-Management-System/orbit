package domain

import (
	"errors"
	"fmt"
	"time"

	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Business rules for shift swaps (SCRUM-15): an employee asks to hand one of their
// published, upcoming shifts to someone on their team. Their supervisor (or the owner / an
// HR administrator) approves or rejects it, but never a swap they're part of. Approving
// moves the shift, so it must still fit the new person: no overlap, no approved time off,
// inside their availability.

type SwapID string

// SwapStatus uses the same four states as time off.
type SwapStatus string

const (
	SwapPending   SwapStatus = "Pending"
	SwapApproved  SwapStatus = "Approved"
	SwapRejected  SwapStatus = "Rejected"
	SwapWithdrawn SwapStatus = "Withdrawn"
)

// MaxSwapNote caps the employee's note.
const MaxSwapNote = 500

var (
	ErrSwapPending = errors.New("this shift already has a pending swap")
	ErrSwapNotTeam = errors.New("you can only hand a shift to someone active on your team")
	ErrSwapParty   = errors.New("you can't review a swap you're part of; the owner or HR will")
)

// Swap is a request to move a shift from one employee to another.
type Swap struct {
	ID          SwapID
	OrgID       oam.OrgID
	Shift       Shift // as it is now: times, station, current owner
	FromID      oam.MemberID
	FromName    string
	ToID        oam.MemberID
	ToName      string
	Status      SwapStatus
	Note        string
	SubmittedAt time.Time
	ReviewerID  oam.MemberID
	ReviewedAt  *time.Time
}

// SwapCandidate is a teammate who might take a shift, and if not, why.
type SwapCandidate struct {
	MemberID oam.MemberID
	Name     string
	Free     bool
	Reason   string // why they can't, when Free is false
}

// SwappedNote is the change note the new person sees on the shift.
func SwappedNote(from string) string { return fmt.Sprintf("Picked up from %s", from) }
