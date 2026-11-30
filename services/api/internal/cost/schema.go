// Package cost is the Cost Analytics and Reporting area: purchase orders, shipment
// charges and landed cost. Its layers live in domain/, app/ and infra/; this file hands
// the area's SQL to the shared database.
package cost

import (
	"embed"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
)

//go:embed migrations seed
var files embed.FS

// Schema is Cost Analytics' migrations and seed data, applied by internal/db on start.
var Schema = db.Source{Area: "cost", Files: files}
