package simdomain

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestContractFixtures runs the shared schematics in
// testdata/schematics through the same validation pipeline as live
// requests. The filename encodes the expectation: valid-* must pass
// all three stages, invalid-* must fail at least one. The C++ parser
// (core/tests/schematic_test.cpp) and the TS importer
// (packages/sim-view/test/contract-fixtures.test.ts) assert the same
// fixtures, so drift between the duplicated contract implementations
// fails loudly here instead of at demo time.
func TestContractFixtures(t *testing.T) {
	fixtures, err := filepath.Glob("../../../testdata/schematics/*.json")
	if err != nil {
		t.Fatalf("glob contract fixtures: %v", err)
	}
	if len(fixtures) < 9 {
		t.Fatalf("want at least 9 contract fixtures, got %d", len(fixtures))
	}

	for _, fixture := range fixtures {
		name := filepath.Base(fixture)
		var expectValid bool
		switch {
		case strings.HasPrefix(name, "valid-"):
			expectValid = true
		case strings.HasPrefix(name, "invalid-"):
			expectValid = false
		default:
			t.Errorf("fixture %s must start with valid- or invalid-", name)
			continue
		}

		data, err := os.ReadFile(fixture)
		if err != nil {
			t.Errorf("read fixture %s: %v", name, err)
			continue
		}

		var model Schematic
		valid := ValidateSchematicFields(data) == nil
		if valid {
			valid = DecodeStrict(data, &model) == nil
		}
		if valid {
			valid = ValidateSchematic(model) == nil
		}
		if valid != expectValid {
			t.Errorf("fixture %s: valid = %v, want %v", name, valid, expectValid)
		}
	}
}
