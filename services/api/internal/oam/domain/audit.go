package domain

import (
	"context"
	"time"
)

// AuditAction names a recorded change; the values match the web's audit filters.
type AuditAction string

// The recorded changes (BR-OAM-R10).
const (
	AuditMemberInvited         AuditAction = "member.invited"
	AuditInviteResent          AuditAction = "member.invite.resent"
	AuditMemberInviteRevoked   AuditAction = "member.invite.revoked"
	AuditMemberInviteAccepted  AuditAction = "member.invite.accepted"
	AuditMemberApproved        AuditAction = "member.approved"
	AuditMemberDeactivated     AuditAction = "member.deactivated"
	AuditRoleChanged           AuditAction = "role.changed"
	AuditPermissionsUpdated    AuditAction = "permissions.updated"
	AuditSignedIn              AuditAction = "auth.signed_in"
	AuditSignInFailed          AuditAction = "auth.sign_in_failed"
	AuditAuthPolicyUpdated     AuditAction = "auth.policy_updated"
	AuditBadgeIssued           AuditAction = "badge.issued"
	AuditBadgeLocked           AuditAction = "badge.locked"
	AuditBadgeRevoked          AuditAction = "badge.revoked"
	AuditBadgeNFCUpdated       AuditAction = "badge.nfc_updated"
	AuditKioskDeviceRegistered AuditAction = "kiosk.device_registered"
	AuditKioskDeviceRevoked    AuditAction = "kiosk.device_revoked"

	// Cost and inventory.
	AuditPurchaseOrderRecorded AuditAction = "cost.purchase_order_recorded"
	AuditLandedCostFinalised   AuditAction = "cost.landed_cost_finalised"
	AuditReceiptRecorded       AuditAction = "cost.receipt_recorded"

	// HR: schedules, timecards and requests.
	AuditHRSchedulePublished  AuditAction = "hr.schedule_published"
	AuditHRTimecardCorrected  AuditAction = "hr.timecard_corrected"
	AuditHRCorrectionReviewed AuditAction = "hr.correction_reviewed"
	AuditHRTimeOffReviewed    AuditAction = "hr.time_off_reviewed"

	// Process design, simulation runs and tasks.
	AuditProcessDesignSaved     AuditAction = "process.design_saved"
	AuditProcessDesignPublished AuditAction = "process.design_published"
	AuditSimRunStarted          AuditAction = "sim.run_started"
	AuditSimRunFailed           AuditAction = "sim.run_failed"
	AuditTaskAssigned           AuditAction = "task.assigned"
	AuditTaskCompleted          AuditAction = "task.completed"
)

// AuditEntry is one change: who did what, when.
type AuditEntry struct {
	ID        string
	OrgID     OrgID
	At        time.Time
	ActorID   MemberID
	ActorName string // filled in when reading
	Action    AuditAction
	Summary   string
}

// AuditLog records changes and lists them newest first.
type AuditLog interface {
	Record(ctx context.Context, e AuditEntry) error
	List(ctx context.Context, org OrgID, limit int) ([]AuditEntry, error)
}
