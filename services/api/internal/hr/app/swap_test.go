package app_test

import (
	"context"
	"errors"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SCRUM-15: an employee hands a shift to a teammate; a reviewer who isn't part of the swap
// approves it and the shift moves.

func TestSwapCandidates(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)

	// Next Tuesday Jordan is free; tomorrow he works the same hours as Sam.
	free, err := f.svc.SwapCandidates(ctx, f.who["employee"], "sh-sam-w1-tue")
	if err != nil || len(free) != 1 || free[0].MemberID != "m-2" || !free[0].Free {
		t.Fatalf("next Tuesday: %+v %v", free, err)
	}
	busy, err := f.svc.SwapCandidates(ctx, f.who["employee"], "sh-sam-w0-wed")
	if err != nil || len(busy) != 1 || busy[0].Free || busy[0].Reason == "" {
		t.Fatalf("tomorrow: %+v %v", busy, err)
	}
	if _, err := f.svc.SwapCandidates(ctx, f.who["employee"], "sh-sam-w2-mon"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("draft shift: want ErrNotFound, got %v", err)
	}
}

func TestRequestAndReviewSwap(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)
	ask := func(shift domain.ShiftID, to string) (domain.Swap, error) {
		return f.svc.RequestSwap(ctx, f.who["employee"], app.SwapInput{ShiftID: shift, ToID: oam.MemberID(to), Note: "Exam that afternoon"})
	}

	w, err := ask("sh-sam-w1-tue", "m-2")
	if err != nil || w.Status != domain.SwapPending || w.ToName != "Jordan Lee" {
		t.Fatalf("request: %+v %v", w, err)
	}
	if _, err := ask("sh-sam-w1-tue", "m-2"); !errors.Is(err, domain.ErrSwapPending) {
		t.Fatalf("again: want ErrSwapPending, got %v", err)
	}
	for _, c := range []struct {
		name, shift, to string
		want            error
	}{
		{"to themselves", "sh-sam-w1-fri", "m-3", domain.ErrSwapNotTeam},
		{"to another team", "sh-sam-w1-fri", "m-6", domain.ErrSwapNotTeam},
		{"someone else's shift", "sh-jor-w0-fri", "m-2", domain.ErrNotFound},
		{"a draft", "sh-sam-w2-mon", "m-2", domain.ErrNotFound},
		{"already started", "sh-sam-w0-mon", "m-2", domain.ErrShiftStarted},
	} {
		if _, err := ask(domain.ShiftID(c.shift), c.to); !errors.Is(err, c.want) {
			t.Errorf("%s: want %v, got %v", c.name, c.want, err)
		}
	}

	if _, err := f.svc.ReviewSwap(ctx, f.who["employee"], w.ID, true); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee reviews: want ErrForbidden, got %v", err)
	}
	if _, err := f.svc.ReviewSwap(ctx, f.who["supervisor"], w.ID, true); !errors.Is(err, domain.ErrSwapParty) {
		t.Fatalf("Jordan reviews a swap to himself: want ErrSwapParty, got %v", err)
	}
	done, err := f.svc.ReviewSwap(ctx, f.who["owner"], w.ID, true)
	if err != nil || done.Status != domain.SwapApproved || done.Shift.MemberID != "m-2" || done.Shift.ChangeNote != "Picked up from Sam Patel" {
		t.Fatalf("owner approves: %+v %v", done, err)
	}
	if _, err := f.svc.ReviewSwap(ctx, f.who["owner"], w.ID, false); !errors.Is(err, domain.ErrNotPending) {
		t.Fatalf("review twice: want ErrNotPending, got %v", err)
	}
	if sh, err := f.svc.Shift(ctx, f.who["supervisor"], "sh-sam-w1-tue"); err != nil || sh.MemberID != "m-2" {
		t.Fatalf("shift after the swap: %+v %v", sh, err)
	}

	// Withdrawing frees the shift for another request.
	w2, err := ask("sh-sam-w1-fri", "m-2")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := f.svc.WithdrawSwap(ctx, f.who["employee"], w2.ID); err != nil || got.Status != domain.SwapWithdrawn {
		t.Fatalf("withdraw: %+v %v", got, err)
	}
	if _, err := ask("sh-sam-w1-fri", "m-2"); err != nil {
		t.Fatalf("after withdrawing: %v", err)
	}
	mine, err := f.svc.ListSwaps(ctx, f.who["employee"], "")
	if err != nil || len(mine) != 3 {
		t.Fatalf("Sam's swaps: %d %v", len(mine), err)
	}
}
