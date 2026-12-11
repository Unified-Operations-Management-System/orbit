import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSchematicModel } from "../src/editor-storage";

// Shared contract fixtures (testdata/schematics) asserted by the Go
// middleware (backend/contract_fixtures_test.go) and the C++ parser
// (core/tests/schematic_test.cpp) as well. Expectations differ where
// the TS importer is intentionally looser or stricter than the
// backend/CLI validators:
//
// - valid-legacy.json omits `parts`/`delayTicks`; Go and C++ default
//   them, but the TS importer requires explicit parts.
// - invalid-unknown-field.json carries an extra config key; Go and C++
//   reject unknown fields while the TS importer ignores them.
const expectations: Record<
  string,
  { defined: boolean; blocks?: number; wires?: number }
> = {
  "valid-full.json": { defined: true, blocks: 3, wires: 2 },
  "valid-minimal.json": { defined: true, blocks: 1, wires: 0 },
  "valid-legacy.json": { defined: false },
  "invalid-dup-block-id.json": { defined: false },
  "invalid-unknown-endpoint.json": { defined: false },
  "invalid-out-of-range.json": { defined: false },
  "invalid-unknown-field.json": { defined: true, blocks: 1, wires: 0 },
  "invalid-bad-part.json": { defined: false },
  "invalid-zero-delay.json": { defined: false },
};

// Adjusted for Orbit's layout: fixtures live in services/testdata
// (shared with the C++ and Go suites) instead of factory_core's root
// testdata directory.
const fixtureDir = new URL("../../../services/testdata/schematics", import.meta.url);

describe("shared schematic contract fixtures", () => {
  const files = readdirSync(fixtureDir)
    .filter((file) => file.endsWith(".json"))
    .sort();

  it("covers every fixture with an explicit expectation", () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const file of files) {
      expect(
        Object.prototype.hasOwnProperty.call(expectations, file),
        `missing TS expectation for fixture ${file}`,
      ).toBe(true);
    }
  });

  for (const [file, expected] of Object.entries(expectations)) {
    it(`matches the backend/CLI verdict for ${file}`, () => {
      const raw = readFileSync(new URL(file, `${fixtureDir}/`), "utf8");
      const model = parseSchematicModel(JSON.parse(raw));
      if (!expected.defined) {
        expect(model).toBeUndefined();
        return;
      }
      expect(model?.blocks.length).toBe(expected.blocks);
      expect(model?.wires.length).toBe(expected.wires);
    });
  }
});
