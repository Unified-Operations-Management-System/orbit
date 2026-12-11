import { useEffect, type Dispatch, type SetStateAction } from "react";
import {
  advancePlayback,
  type SimulationPlaybackState,
} from "@orbit/sim-view";

/**
 * The 50ms playback advance loop, extracted verbatim from the editor
 * component. Subscribes only while playback is playing; each tick
 * advances playback by the real elapsed time since the previous tick.
 */
export function usePlaybackTimer(
  playback: SimulationPlaybackState | null,
  setPlayback: Dispatch<SetStateAction<SimulationPlaybackState | null>>,
): void {
  useEffect(() => {
    if (!playback?.isPlaying) {
      return;
    }

    let previousFrame = performance.now();
    const timer = window.setInterval(() => {
      const currentFrame = performance.now();
      const elapsedMilliseconds = currentFrame - previousFrame;
      previousFrame = currentFrame;
      setPlayback((current) =>
        current ? advancePlayback(current, elapsedMilliseconds) : current,
      );
    }, 50);

    return () => window.clearInterval(timer);
  }, [playback?.isPlaying]);
}
