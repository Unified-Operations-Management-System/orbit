import { useRef, useState } from "react";
import {
  createModelHistory,
  recordModelHistory,
  redoModelHistory,
  undoModelHistory,
  type ModelHistory,
  type SimulationModel,
} from "@orbit/sim-view";

/**
 * Bounded whole-model undo/redo history (model plus its embedded schedule).
 *
 * Callers push the current model before committing a mutated model; every
 * mutation kind (place, move, name/capacity, part, wire, schedule edit,
 * clear-grid) is captured without per-action inverse tokens. The history
 * keeps at most {@link MODEL_HISTORY_LIMIT} prior states; a new edit clears
 * the redo branch. Undo/redo return the next model for the caller to commit.
 */
export function useUndo() {
  const historyRef = useRef<ModelHistory>(createModelHistory());
  const [depths, setDepths] = useState({ past: 0, future: 0 });

  function syncDepths(): void {
    setDepths({
      past: historyRef.current.past.length,
      future: historyRef.current.future.length,
    });
  }

  function pushUndo(previous: SimulationModel): void {
    historyRef.current = recordModelHistory(historyRef.current, previous);
    syncDepths();
  }

  function clearUndo(): void {
    historyRef.current = createModelHistory();
    syncDepths();
  }

  function undoLast(current: SimulationModel): SimulationModel | null {
    const result = undoModelHistory(historyRef.current, current);
    if (!result) {
      return null;
    }
    historyRef.current = result.history;
    syncDepths();
    return result.model;
  }

  function redoLast(current: SimulationModel): SimulationModel | null {
    const result = redoModelHistory(historyRef.current, current);
    if (!result) {
      return null;
    }
    historyRef.current = result.history;
    syncDepths();
    return result.model;
  }

  return {
    pushUndo,
    clearUndo,
    undoLast,
    redoLast,
    canUndo: depths.past > 0,
    canRedo: depths.future > 0,
  };
}
