package httpx

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

func TestLimitBodyWithinLimitPassesBodyThroughUnchanged(t *testing.T) {
	payload := `{"title":"ok"}`
	called := false
	var got []byte
	downstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		got, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/todos", strings.NewReader(payload))
	LimitBody(downstream).ServeHTTP(rec, req)

	if !called {
		t.Fatal("downstream was not called")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if string(got) != payload {
		t.Fatalf("downstream body = %q, want %q unchanged", got, payload)
	}
}

func TestLimitBodyAtLimitPassesThrough(t *testing.T) {
	payload := bytes.Repeat([]byte("a"), int(MaxRequestBodyBytes))
	called := false
	var gotLen int
	downstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		b, _ := io.ReadAll(r.Body)
		gotLen = len(b)
		w.WriteHeader(http.StatusOK)
	})

	rec := httptest.NewRecorder()
	LimitBody(downstream).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/todos", bytes.NewReader(payload)))

	if !called || rec.Code != http.StatusOK {
		t.Fatalf("called=%v status=%d, want called with %d", called, rec.Code, http.StatusOK)
	}
	if gotLen != int(MaxRequestBodyBytes) {
		t.Fatalf("downstream read %d bytes, want %d", gotLen, MaxRequestBodyBytes)
	}
}

func TestLimitBodyOverLimitReturns413AndDoesNotCallDownstream(t *testing.T) {
	payload := bytes.Repeat([]byte("a"), int(MaxRequestBodyBytes)+1)
	called := false
	downstream := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/auth/sign-in", bytes.NewReader(payload))
	LimitBody(downstream).ServeHTTP(rec, req)

	if called {
		t.Fatal("downstream was called for an over-limit body")
	}
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, http.StatusRequestEntityTooLarge, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/problem+json" {
		t.Fatalf("Content-Type = %q, want application/problem+json", ct)
	}
	var p oapi.Problem
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatalf("413 body is not problem+json: %v; body: %s", err, rec.Body.String())
	}
	if p.Status != http.StatusRequestEntityTooLarge || p.Title != http.StatusText(http.StatusRequestEntityTooLarge) {
		t.Fatalf("problem = %+v, want status/title for 413", p)
	}
	if p.Detail == nil || *p.Detail != "request body too large" {
		t.Fatalf("problem detail = %v, want %q", p.Detail, "request body too large")
	}
}
