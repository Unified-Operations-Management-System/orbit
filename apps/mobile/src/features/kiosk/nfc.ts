import Constants, { ExecutionEnvironment } from "expo-constants";
import { Platform } from "react-native";

// react-native-nfc-manager ships a custom native module: it doesn't exist in Expo
// Go or on web, and touching it there would crash. Load it lazily and async so
// those runs get `null` and the UI hides the badge-tap button cleanly.
export async function loadNfc(): Promise<typeof import("react-native-nfc-manager") | null> {
  if (Platform.OS === "web") return null;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  try {
    return await import("react-native-nfc-manager");
  } catch {
    return null;
  }
}
