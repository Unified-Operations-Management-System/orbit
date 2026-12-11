package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// stubPinger records how it was called so tests can prove the handler
// actually pinged, with a bounded context.
type stubPinger struct {
	err         error
	calls       int
	hasDeadline bool
}

func (p *stubPinger) PingContext(ctx context.Context) error {
	p.calls++
	_, p.hasDeadline = ctx.Deadline()
	return p.err
}

func TestGetHealthReturnsOKWhenDatabasePingSucceeds(t *testing.T) {
	pinger := &stubPinger{}
	s := New(nil, nil, nil, nil, nil, WithHealthPinger(pinger))

	resp, err := s.GetHealth(context.Background(), oapi.GetHealthRequestObject{})
	if err != nil {
		t.Fatalf("GetHealth: %v", err)
	}
	okResp, ok := resp.(oapi.GetHealth200JSONResponse)
	if !ok {
		t.Fatalf("response = %T, want GetHealth200JSONResponse", resp)
	}
	if okResp.Status != oapi.Ok {
		t.Fatalf("status = %q, want %q", okResp.Status, oapi.Ok)
	}
	rec := httptest.NewRecorder()
	if err := okResp.VisitGetHealthResponse(rec); err != nil {
		t.Fatalf("VisitGetHealthResponse: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("http status = %d, want %d", rec.Code, http.StatusOK)
	}
	if pinger.calls != 1 {
		t.Fatalf("pinger calls = %d, want 1", pinger.calls)
	}
	if !pinger.hasDeadline {
		t.Fatal("ping context has no deadline; want a timeout")
	}
}

func TestGetHealthReturns503WhenDatabasePingFails(t *testing.T) {
	pinger := &stubPinger{err: errors.New("connection refused")}
	s := New(nil, nil, nil, nil, nil, WithHealthPinger(pinger))

	resp, err := s.GetHealth(context.Background(), oapi.GetHealthRequestObject{})
	if err != nil {
		t.Fatalf("GetHealth: %v", err)
	}
	unavail, ok := resp.(oapi.GetHealth503ApplicationProblemPlusJSONResponse)
	if !ok {
		t.Fatalf("response = %T, want GetHealth503ApplicationProblemPlusJSONResponse", resp)
	}
	if unavail.Status != http.StatusServiceUnavailable {
		t.Fatalf("problem status = %d, want %d", unavail.Status, http.StatusServiceUnavailable)
	}
	if unavail.Title != http.StatusText(http.StatusServiceUnavailable) {
		t.Fatalf("problem title = %q, want %q", unavail.Title, http.StatusText(http.StatusServiceUnavailable))
	}
	if unavail.Detail == nil || *unavail.Detail != "database unavailable" {
		t.Fatalf("problem detail = %v, want %q", unavail.Detail, "database unavailable")
	}
	rec := httptest.NewRecorder()
	if err := unavail.VisitGetHealthResponse(rec); err != nil {
		t.Fatalf("VisitGetHealthResponse: %v", err)
	}
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("http status = %d, want %d; body: %s", rec.Code, http.StatusServiceUnavailable, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/problem+json" {
		t.Fatalf("Content-Type = %q, want application/problem+json", ct)
	}
	var p oapi.Problem
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatalf("503 body is not problem+json: %v", err)
	}
	if pinger.calls != 1 || !pinger.hasDeadline {
		t.Fatalf("pinger calls=%d hasDeadline=%v, want 1 call with a deadline", pinger.calls, pinger.hasDeadline)
	}
}

func TestGetHealthReturns503WhenNoPingerConfigured(t *testing.T) {
	s := New(nil, nil, nil, nil, nil)

	resp, err := s.GetHealth(context.Background(), oapi.GetHealthRequestObject{})
	if err != nil {
		t.Fatalf("GetHealth: %v", err)
	}
	if _, ok := resp.(oapi.GetHealth503ApplicationProblemPlusJSONResponse); !ok {
		t.Fatalf("response = %T, want GetHealth503ApplicationProblemPlusJSONResponse", resp)
	}
}
