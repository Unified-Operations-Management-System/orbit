package app_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

// SCRUM-16: employees request time off; their supervisor approves or rejects it.

func TestRequestTimeOff(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)
	day := f.monday.AddDate(0, 0, 23).Add(5 * time.Hour) // a Wednesday in three weeks, midnight in Toronto

	to, err := f.svc.RequestTimeOff(ctx, f.who["employee"], app.TimeOffInput{
		StartsAt: day, EndsAt: day.AddDate(0, 0, 2), Kind: domain.TimeOffVacation, Note: "Cousin's wedding",
	})
	if err != nil {
		t.Fatal(err)
	}
	if to.Status != domain.TimeOffPending || to.MemberID != "m-3" {
		t.Fatalf("new request: %+v", to)
	}

	var overlap domain.TimeOffOverlapError
	if _, err := f.svc.RequestTimeOff(ctx, f.who["employee"], app.TimeOffInput{StartsAt: day.AddDate(0, 0, 1), EndsAt: day.AddDate(0, 0, 3), Kind: domain.TimeOffPersonal}); !errors.As(err, &overlap) {
		t.Fatalf("overlap: want TimeOffOverlapError, got %v", err)
	}
	if _, err := f.svc.RequestTimeOff(ctx, f.who["employee"], app.TimeOffInput{StartsAt: f.monday, EndsAt: f.monday.AddDate(0, 0, 1), Kind: domain.TimeOffSick}); !isField(err, "endsAt") {
		t.Fatalf("in the past: want endsAt error, got %v", err)
	}

	// Withdrawn requests free the days again.
	if _, err := f.svc.WithdrawTimeOff(ctx, f.who["supervisor"], to.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("someone else's: want ErrNotFound, got %v", err)
	}
	if w, err := f.svc.WithdrawTimeOff(ctx, f.who["employee"], to.ID); err != nil || w.Status != domain.TimeOffWithdrawn {
		t.Fatalf("withdraw: %+v %v", w, err)
	}
	if _, err := f.svc.WithdrawTimeOff(ctx, f.who["employee"], to.ID); !errors.Is(err, domain.ErrNotPending) {
		t.Fatalf("withdraw twice: want ErrNotPending, got %v", err)
	}
	if _, err := f.svc.RequestTimeOff(ctx, f.who["employee"], app.TimeOffInput{StartsAt: day, EndsAt: day.AddDate(0, 0, 1), Kind: domain.TimeOffPersonal}); err != nil {
		t.Fatalf("after withdrawing: %v", err)
	}
}

func TestReviewTimeOff(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)

	if _, err := f.svc.ReviewTimeOff(ctx, f.who["employee"], "to-sam-w2-fri", true); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee: want ErrForbidden, got %v", err)
	}
	to, err := f.svc.ReviewTimeOff(ctx, f.who["supervisor"], "to-sam-w2-fri", true)
	if err != nil || to.Status != domain.TimeOffApproved || to.ReviewerID != "m-2" || to.ReviewedAt == nil {
		t.Fatalf("approve: %+v %v", to, err)
	}
	if _, err := f.svc.ReviewTimeOff(ctx, f.who["supervisor"], "to-sam-w2-fri", false); !errors.Is(err, domain.ErrNotPending) {
		t.Fatalf("review twice: want ErrNotPending, got %v", err)
	}

	// Jordan can't approve his own request.
	day := f.monday.AddDate(0, 0, 30).Add(5 * time.Hour)
	mine, err := f.svc.RequestTimeOff(ctx, f.who["supervisor"], app.TimeOffInput{StartsAt: day, EndsAt: day.AddDate(0, 0, 1), Kind: domain.TimeOffPersonal})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ReviewTimeOff(ctx, f.who["supervisor"], mine.ID, true); !errors.Is(err, domain.ErrSelfApproval) {
		t.Fatalf("own request: want ErrSelfApproval, got %v", err)
	}
	if to, err := f.svc.ReviewTimeOff(ctx, f.who["owner"], mine.ID, false); err != nil || to.Status != domain.TimeOffRejected {
		t.Fatalf("owner rejects: %+v %v", to, err)
	}
}

func TestTimeOffAndTheSchedule(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)

	// The seeded approved vacation (week-1 Wednesday) blocks scheduling that day.
	wed := f.monday.AddDate(0, 0, 9).Add(12 * time.Hour)
	var onLeave domain.OnTimeOffError
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], app.ShiftInput{MemberID: "m-3", StartsAt: wed, EndsAt: wed.Add(8 * time.Hour), Station: "Mixing Line 1"}); !errors.As(err, &onLeave) {
		t.Fatalf("on approved leave: want OnTimeOffError, got %v", err)
	}

	// Reviewers see how many shifts a request covers; the seeded request covers none, so
	// schedule one that Friday first.
	fri := f.monday.AddDate(0, 0, 18).Add(12 * time.Hour)
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], app.ShiftInput{MemberID: "m-3", StartsAt: fri, EndsAt: fri.Add(8 * time.Hour), Station: "Mixing Line 1"}); err != nil {
		t.Fatalf("pending leave doesn't block: %v", err)
	}
	pending, err := f.svc.ListTimeOff(ctx, f.who["supervisor"], app.TimeOffQuery{Statuses: []domain.TimeOffStatus{domain.TimeOffPending}})
	if err != nil || len(pending) != 1 || pending[0].ShiftsAffected != 1 || pending[0].MemberName != "Sam Patel" {
		t.Fatalf("pending list: %+v %v", pending, err)
	}

	// Rejected requests drop off the schedule.
	if _, err := f.svc.ReviewTimeOff(ctx, f.who["supervisor"], "to-sam-w2-fri", false); err != nil {
		t.Fatal(err)
	}
	week := app.ScheduleQuery{From: f.monday.AddDate(0, 0, 14), To: f.monday.AddDate(0, 0, 21)}
	sched, err := f.svc.Schedule(ctx, f.who["employee"], week)
	if err != nil || len(sched.TimeOff) != 0 {
		t.Fatalf("rejected leave on the schedule: %+v %v", sched.TimeOff, err)
	}
}
