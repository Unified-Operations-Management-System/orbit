import { useWindowDimensions } from "react-native";

/** Same tablet rule as the rest of the app: short side at least 600 pt. */
const TABLET_MIN = 600;

/**
 * Kiosk screens are split two-up on a tablet: a scanner/identity half and an
 * information/PIN half. Landscape sits them side by side, portrait stacks them.
 */
export function useKioskLayout() {
  const { width, height } = useWindowDimensions();
  return {
    tablet: Math.min(width, height) >= TABLET_MIN,
    landscape: width >= height,
  };
}
