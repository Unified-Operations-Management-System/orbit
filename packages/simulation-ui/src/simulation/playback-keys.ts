export interface PlaybackKeyContext {
  /** Focus is inside an input, textarea, select, or contentEditable. */
  typing: boolean;
  /** Focus is on a native button (Space would activate it). */
  onButton: boolean;
  /** Ctrl, Meta, or Alt is held; those combinations belong to the editor. */
  withModifier: boolean;
}

export type PlaybackKeyAction =
  | "toggle"
  | "previous-day"
  | "next-day"
  | "first-day"
  | "last-day";

/**
 * Playback shortcut table, scoped to the run bar. Space is deliberately
 * skipped when a button has focus so the browser's native activation
 * (play, restart, next day, …) runs once instead of twice.
 */
export function resolvePlaybackKeyAction(
  key: string,
  context: PlaybackKeyContext,
): PlaybackKeyAction | null {
  if (context.typing || context.withModifier) {
    return null;
  }

  if (key === " " || key === "Spacebar") {
    return context.onButton ? null : "toggle";
  }
  if (key.toLowerCase() === "k") {
    return "toggle";
  }
  if (key === "ArrowLeft" || key === ",") {
    return "previous-day";
  }
  if (key === "ArrowRight" || key === ".") {
    return "next-day";
  }
  if (key === "Home") {
    return "first-day";
  }
  if (key === "End") {
    return "last-day";
  }

  return null;
}
