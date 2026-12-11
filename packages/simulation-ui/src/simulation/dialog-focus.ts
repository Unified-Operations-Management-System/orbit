import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/**
 * Pure tab-cycle arithmetic for a focus trap. Kept DOM-free so the wrap
 * rules are unit tested without a browser; `useDialogFocus` below feeds
 * it the live focusable list.
 */
export function resolveTabStopIndex(
  count: number,
  currentIndex: number,
  shiftKey: boolean,
): number {
  if (count <= 0) {
    return -1;
  }
  if (currentIndex < 0) {
    return shiftKey ? count - 1 : 0;
  }
  return (currentIndex + (shiftKey ? -1 : 1) + count) % count;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((element) => element.tabIndex !== -1 && !element.hidden);
}

export interface DialogFocusOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onClose(): void;
}

/**
 * Shared modal behavior for the hand-rolled portal dialogs in the run bar
 * and the sample-load alertdialog (the editor's native <dialog> elements
 * get this from showModal()):
 *
 * - moves initial focus into the dialog (first focusable, else the dialog),
 * - keeps Tab / Shift+Tab inside it,
 * - closes on Escape without leaking the key to the editor's window-level
 *   shortcuts, and
 * - returns focus to the element that opened it.
 */
export function useDialogFocus({
  open,
  containerRef,
  onClose,
}: DialogFocusOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return;
    }
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const focusable = getFocusableElements(container);
    (focusable[0] ?? container).focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        // Keep the editor's window-level Escape shortcuts from also
        // cancelling a placement or leaving fullscreen.
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      if (!container) {
        return;
      }
      const nodes = getFocusableElements(container);
      if (nodes.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const activeIndex = nodes.indexOf(document.activeElement as HTMLElement);
      const nextIndex = resolveTabStopIndex(
        nodes.length,
        activeIndex,
        event.shiftKey,
      );
      event.preventDefault();
      nodes[nextIndex].focus();
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open, containerRef]);
}
