package app

import (
	"fmt"
	"slices"
	"strings"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// maxDeactivationReason matches reason in the API contract's
// DeactivateMemberRequest.
const maxDeactivationReason = 500

// matrixRoles lists the four roles, in display order, so permission summaries
// read deterministically.
var matrixRoles = []domain.Role{domain.RoleOwner, domain.RoleHRAdmin, domain.RoleSupervisor, domain.RoleEmployee}

// actionNames renders each matrix row in plain words for the audit summary.
var actionNames = map[domain.Action]string{
	domain.ActionEditCompany:      "edit the company",
	domain.ActionManageMembers:    "manage members",
	domain.ActionAssignRoles:      "assign roles",
	domain.ActionPublishSchedules: "publish schedules",
	domain.ActionApproveTimecards: "approve timecards",
	domain.ActionViewCosts:        "view costs",
	domain.ActionReceiveGoods:     "receive goods",
	domain.ActionClockIn:          "clock in and out",
}

// roleNames renders each role in plural, in the user's voice.
var roleNames = map[domain.Role]string{
	domain.RoleOwner:      "Owners",
	domain.RoleHRAdmin:    "HR Admins",
	domain.RoleSupervisor: "Supervisors",
	domain.RoleEmployee:   "Employees",
}

// permissionsSummary describes what the owner changed from old to new: which
// roles gained or lost each permission. It reads "Updated roles and
// permissions: Supervisors can now manage members; Employees can no longer view
// costs." and stays plain when nothing effectively changed.
func permissionsSummary(old, new domain.Matrix) string {
	var parts []string
	for _, a := range domain.MatrixActions {
		for _, r := range matrixRoles {
			gained := !slices.Contains(old[a], r) && slices.Contains(new[a], r)
			lost := slices.Contains(old[a], r) && !slices.Contains(new[a], r)
			switch {
			case gained:
				parts = append(parts, fmt.Sprintf("%s can now %s", roleNames[r], actionNames[a]))
			case lost:
				parts = append(parts, fmt.Sprintf("%s can no longer %s", roleNames[r], actionNames[a]))
			}
		}
	}
	if len(parts) == 0 {
		return "Updated roles and permissions"
	}
	return "Updated roles and permissions: " + strings.Join(parts, "; ")
}
