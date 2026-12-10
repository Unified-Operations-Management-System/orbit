import { useWindowDimensions } from "react-native";

// iPad layout breakpoint: the shortest window side decides, so a split-screen iPad
// window counts as a tablet too and a phone never does (max phone side ~932 pt).
export const TABLET_MIN_SIDE = 600;

export function useIsTablet(): boolean {
  const { width, height } = useWindowDimensions();
  return Math.min(width, height) >= TABLET_MIN_SIDE;
}
