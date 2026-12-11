import { describe, expect, it } from "vitest";
import {
  resolvePlaybackKeyAction,
  type PlaybackKeyContext,
} from "../src/simulation/playback-keys";

const base: PlaybackKeyContext = {
  typing: false,
  onButton: false,
  withModifier: false,
};

describe("resolvePlaybackKeyAction", () => {
  it("toggles playback with Space or K", () => {
    expect(resolvePlaybackKeyAction(" ", base)).toBe("toggle");
    expect(resolvePlaybackKeyAction("k", base)).toBe("toggle");
    expect(resolvePlaybackKeyAction("K", base)).toBe("toggle");
  });

  it("leaves Space alone when a button would activate natively", () => {
    expect(resolvePlaybackKeyAction(" ", { ...base, onButton: true })).toBeNull();
    expect(resolvePlaybackKeyAction("k", { ...base, onButton: true })).toBe(
      "toggle",
    );
  });

  it("steps days with arrows, comma, and period", () => {
    expect(resolvePlaybackKeyAction("ArrowLeft", base)).toBe("previous-day");
    expect(resolvePlaybackKeyAction(",", base)).toBe("previous-day");
    expect(resolvePlaybackKeyAction("ArrowRight", base)).toBe("next-day");
    expect(resolvePlaybackKeyAction(".", base)).toBe("next-day");
  });

  it("jumps to the first and last day with Home and End", () => {
    expect(resolvePlaybackKeyAction("Home", base)).toBe("first-day");
    expect(resolvePlaybackKeyAction("End", base)).toBe("last-day");
  });

  it("never intercepts keys while typing", () => {
    for (const key of [" ", "k", "ArrowLeft", "ArrowRight", ",", ".", "Home", "End"]) {
      expect(
        resolvePlaybackKeyAction(key, { ...base, typing: true }),
      ).toBeNull();
    }
  });

  it("ignores shortcuts while Ctrl, Meta, or Alt is held", () => {
    expect(
      resolvePlaybackKeyAction(" ", { ...base, withModifier: true }),
    ).toBeNull();
    expect(
      resolvePlaybackKeyAction("ArrowRight", { ...base, withModifier: true }),
    ).toBeNull();
  });

  it("ignores unrelated keys", () => {
    expect(resolvePlaybackKeyAction("a", base)).toBeNull();
  });
});
