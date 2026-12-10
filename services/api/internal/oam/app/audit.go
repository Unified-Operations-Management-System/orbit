package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// RecordAudit records one change for another area inside that area's own
// transaction, so the change and its audit entry commit together. action is one
// of the domain.AuditAction values (including the cost, HR, process and
// simulation actions), target names the affected record (e.g. "po-1042",
// "m-3") and summary is the one-line description shown in the audit history.
// The target is appended to the summary in parentheses when it isn't already
// mentioned.
//
// Call it from a use case that has already started a transaction; it only uses
// the audit log it is given:
//
//	err := tx.WithinTx(ctx, func(ctx context.Context) error {
//		if err := orders.Save(ctx, po); err != nil {
//			return err
//		}
//		return oamapp.RecordAudit(ctx, auditLog, p, domain.AuditPurchaseOrderRecorded, po.ID, "Recorded purchase order")
//	})
func RecordAudit(ctx context.Context, log domain.AuditLog, p Principal, action domain.AuditAction, target, summary string) error {
	switch {
	case target == "":
	case summary == "":
		summary = target
	case !strings.Contains(summary, target):
		summary = fmt.Sprintf("%s (%s)", summary, target)
	}
	id, err := newAuditID()
	if err != nil {
		return err
	}
	return log.Record(ctx, domain.AuditEntry{
		ID: id, OrgID: p.OrgID, At: time.Now().UTC(), ActorID: p.MemberID,
		Action: action, Summary: summary,
	})
}

// newAuditID returns a new audit entry ID: "a-" followed by 12 random hex
// characters, matching the IDs MemberService writes.
func newAuditID() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("new audit id: %w", err)
	}
	return "a-" + hex.EncodeToString(b[:]), nil
}
