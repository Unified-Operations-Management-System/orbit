import { describe, expect, it } from "vitest";
import { resolveTabStopIndex } from "../src/simulation/dialog-focus";

describe("resolveTabStopIndex", () => {
  it("returns -1 when the dialog has no focusable elements", () => {
    expect(resolveTabStopIndex(0, -1, false)).toBe(-1);
    expect(resolveTabStopIndex(0, 2, true)).toBe(-1);
  });

  it("wraps forward from the last element to the first", () => {
    expect(resolveTabStopIndex(3, 2, false)).toBe(0);
  });

  it("wraps backward from the first element to the last", () => {
    expect(resolveTabStopIndex(3, 0, true)).toBe(2);
  });

  it("advances and retreats inside the trap", () => {
    expect(resolveTabStopIndex(3, 0, false)).toBe(1);
    expect(resolveTabStopIndex(3, 1, false)).toBe(2);
    expect(resolveTabStopIndex(3, 1, true)).toBe(0);
  });

  it("enters at the first element, or the last when Shift+Tab", () => {
    expect(resolveTabStopIndex(3, -1, false)).toBe(0);
    expect(resolveTabStopIndex(3, -1, true)).toBe(2);
  });
});
