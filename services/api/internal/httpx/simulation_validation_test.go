package httpx

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers/legacy"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// The simulation request schemas are intentionally flattened (no deeply
// nested component $refs): kin-openapi's schema compiler fails to
// resolve chains like Schematic -> Block -> BlockConfig -> FactoryPart
// ("json-pointer ... not found"), which used to 422 every run/estimate
// request. This pins that a contract-valid body validates on all three
// simulation operations.
func TestSimulationRequestsValidateAgainstContract(t *testing.T) {
	spec, err := oapi.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	spec.Servers = nil
	router, err := legacy.NewRouter(spec)
	if err != nil {
		t.Fatal(err)
	}

	schematic := `{"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},` +
		`"blocks":[{"id":"source","name":"Source","position":{"column":0,"row":0},` +
		`"config":{"capacityPerMinute":60,"enabled":true,"parts":[{"type":"source","item":"ore","quantityPerCycle":2,"intervalTicks":4}]}}],` +
		`"connections":[]}`

	for _, tc := range []struct {
		path, body string
		invalid    bool
	}{
		{"/simulation/runs", `{"schematic":` + schematic + `,"scenario":{"horizonDays":5,"seed":7}}`, false},
		{"/simulation/runs/estimate", `{"schematic":` + schematic + `}`, false},
		{"/simulation/verify", `{"schematic":` + schematic + `}`, false},
		// Invalid bodies must be rejected at the validator, before handlers.
		{"/simulation/runs", `{"schematic":` + schematic + `,"schematic":` + schematic + `}`, true},
		{"/simulation/runs", `{"schematic":` + schematic + `,"bogus":1}`, true},
		{"/simulation/verify", `{"schematic":` + schematic + `,"bogus":1}`, true},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, bytes.NewReader([]byte(tc.body)))
		req.Header.Set("Content-Type", "application/json")
		route, params, err := router.FindRoute(req)
		if err != nil {
			t.Fatalf("%s: route: %v", tc.path, err)
		}
		err = openapi3filter.ValidateRequest(context.Background(), &openapi3filter.RequestValidationInput{
			Request: req, PathParams: params, Route: route,
			Options: &openapi3filter.Options{MultiError: true},
		})
		if tc.invalid {
			if err == nil {
				t.Errorf("%s: contract-invalid body accepted (body prefix %.40s)", tc.path, tc.body)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: contract-valid body rejected: %v", tc.path, err)
		}
	}
}
