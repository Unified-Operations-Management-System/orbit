package app_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

func TestRecordAudit(t *testing.T) {
	ctx := context.Background()
	repo := infra.NewMemoryMemberRepository(infra.DemoMembers(time.Now().UTC())...)
	audit := &infra.MemoryAuditLog{}
	p := principalFor(t, repo, "m-2")

	if err := app.RecordAudit(ctx, audit, p, domain.AuditPurchaseOrderRecorded, "po-1042", "Recorded purchase order"); err != nil {
		t.Fatal(err)
	}
	if len(audit.Entries) != 1 {
		t.Fatalf("recorded %d entries, want 1", len(audit.Entries))
	}
	e := audit.Entries[0]
	if e.OrgID != p.OrgID || e.ActorID != p.MemberID || e.Action != domain.AuditPurchaseOrderRecorded {
		t.Fatalf("entry = %+v, want the caller, org and action", e)
	}
	if !strings.HasPrefix(e.ID, "a-") || len(e.ID) != 14 {
		t.Fatalf("id = %q, want a- plus 12 hex characters", e.ID)
	}
	if !strings.Contains(e.Summary, "Recorded purchase order") || !strings.Contains(e.Summary, "po-1042") {
		t.Fatalf("summary = %q, want the description and the target", e.Summary)
	}
	if e.At.IsZero() {
		t.Fatal("entry has no timestamp")
	}
}
