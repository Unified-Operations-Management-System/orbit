import { describe, expect, it } from "vitest";
import {
  findBlockInDirection,
  offsetGridPosition,
  resolveGridKeyAction,
  type GridKeyContext,
} from "../src/simulation/keyboard-nav";

const base: GridKeyContext = {
  hasBlockAtCursor: false,
  movingBlock: false,
  placementArmed: false,
  hasSelectedWire: false,
  withModifier: false,
};

describe("resolveGridKeyAction", () => {
  it("moves the keyboard cursor with arrow keys", () => {
    expect(resolveGridKeyAction("ArrowRight", base)).toEqual({
      type: "move-cursor",
      direction: "right",
    });
    expect(resolveGridKeyAction("ArrowUp", base)).toEqual({
      type: "move-cursor",
      direction: "up",
    });
  });

  it("nudges the moving block instead of moving focus", () => {
    expect(
      resolveGridKeyAction("ArrowDown", { ...base, movingBlock: true }),
    ).toEqual({ type: "nudge", direction: "down" });
  });

  it("starts or completes a connection from a focused block", () => {
    expect(
      resolveGridKeyAction("Enter", { ...base, hasBlockAtCursor: true }),
    ).toEqual({ type: "connect" });
    expect(
      resolveGridKeyAction(" ", { ...base, hasBlockAtCursor: true }),
    ).toEqual({ type: "connect" });
  });

  it("places the armed block type on an empty cell only", () => {
    expect(
      resolveGridKeyAction("Enter", { ...base, placementArmed: true }),
    ).toEqual({ type: "place" });
    expect(
      resolveGridKeyAction(" ", { ...base, placementArmed: true }),
    ).toEqual({ type: "place" });
    expect(resolveGridKeyAction("Enter", base)).toBeNull();
  });

  it("deletes the focused block, else the selected connection", () => {
    expect(
      resolveGridKeyAction("Delete", { ...base, hasBlockAtCursor: true }),
    ).toEqual({ type: "delete-block" });
    expect(
      resolveGridKeyAction("Backspace", { ...base, hasSelectedWire: true }),
    ).toEqual({ type: "delete-wire" });
    expect(resolveGridKeyAction("Delete", base)).toBeNull();
  });

  it("prefers the focused block over the selected wire when both exist", () => {
    expect(
      resolveGridKeyAction("Delete", {
        ...base,
        hasBlockAtCursor: true,
        hasSelectedWire: true,
      }),
    ).toEqual({ type: "delete-block" });
  });

  it("zooms and resets with plus, minus, and zero", () => {
    expect(resolveGridKeyAction("+", base)).toEqual({
      type: "zoom",
      direction: 1,
    });
    expect(resolveGridKeyAction("=", base)).toEqual({
      type: "zoom",
      direction: 1,
    });
    expect(resolveGridKeyAction("-", base)).toEqual({
      type: "zoom",
      direction: -1,
    });
    expect(resolveGridKeyAction("_", base)).toEqual({
      type: "zoom",
      direction: -1,
    });
    expect(resolveGridKeyAction("0", base)).toEqual({ type: "zoom-reset" });
  });

  it("ignores shortcuts while Ctrl, Meta, or Alt is held", () => {
    expect(
      resolveGridKeyAction("ArrowRight", { ...base, withModifier: true }),
    ).toBeNull();
    expect(
      resolveGridKeyAction("Delete", {
        ...base,
        hasBlockAtCursor: true,
        withModifier: true,
      }),
    ).toBeNull();
  });

  it("ignores unrelated keys", () => {
    expect(resolveGridKeyAction("a", base)).toBeNull();
    expect(resolveGridKeyAction("Escape", base)).toBeNull();
  });
});

describe("offsetGridPosition", () => {  it("returns the same position for a zero-cell offset", () => {
    expect(offsetGridPosition({ column: 4, row: 7 }, "left", 0)).toEqual({
      column: 4,
      row: 7,
    });
  });

  it("offsets one cell in each direction", () => {
    expect(offsetGridPosition({ column: 4, row: 7 }, "right")).toEqual({
      column: 5,
      row: 7,
    });
    expect(offsetGridPosition({ column: 4, row: 7 }, "down")).toEqual({
      column: 4,
      row: 8,
    });
  });

  it("clamps to the 128x128 grid instead of wrapping", () => {
    expect(offsetGridPosition({ column: 0, row: 0 }, "left")).toEqual({
      column: 0,
      row: 0,
    });
    expect(offsetGridPosition({ column: 127, row: 127 }, "down")).toEqual({
      column: 127,
      row: 127,
    });
  });
});

describe("findBlockInDirection", () => {
  const blocks = [
    { id: "from", column: 10, row: 10 },
    { id: "near", column: 14, row: 10 },
    { id: "far", column: 30, row: 10 },
    { id: "above", column: 10, row: 4 },
    { id: "diagonal", column: 14, row: 12 },
  ];

  it("picks the nearest block strictly in the arrow's direction", () => {
    expect(
      findBlockInDirection(blocks, { column: 10, row: 10 }, "right")?.id,
    ).toBe("near");
    expect(
      findBlockInDirection(blocks, { column: 10, row: 10 }, "down")?.id,
    ).toBe("diagonal");
    expect(
      findBlockInDirection(blocks, { column: 10, row: 10 }, "up")?.id,
    ).toBe("above");
  });

  it("ignores blocks that are not in the direction", () => {
    expect(
      findBlockInDirection(blocks, { column: 10, row: 10 }, "left"),
    ).toBeNull();
  });

  it("matches the exact block the cursor is on instead of skipping past it", () => {
    expect(
      findBlockInDirection(blocks, { column: 14, row: 10 }, "right")?.id,
    ).toBe("far");
  });

  it("breaks ties by perpendicular distance, then id", () => {
    const tied = [
      { id: "b", column: 12, row: 4 },
      { id: "a", column: 12, row: 6 },
      { id: "c", column: 12, row: 6 },
    ];
    expect(findBlockInDirection(tied, { column: 10, row: 5 }, "right")?.id).toBe(
      "a",
    );
  });
});
