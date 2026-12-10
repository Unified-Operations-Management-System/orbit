import { Jost_400Regular, Jost_500Medium, Jost_700Bold, Jost_800ExtraBold, useFonts } from "@expo-google-fonts/jost";
import { QueryClientProvider } from "@tanstack/react-query";
import { DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as ScreenOrientation from "expo-screen-orientation";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Platform } from "react-native";

import { TabletShell } from "@/components/tablet-shell";
import { useIsTablet } from "@/lib/device";
import { RoleProvider } from "@/lib/role";
import { queryClient } from "@/lib/query-client";
import { colors } from "@/theme";

SplashScreen.preventAutoHideAsync();

const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: colors.paper, primary: colors.red, text: colors.ink } };

export default function RootLayout() {
  const [loaded] = useFonts({ Jost_400Regular, Jost_500Medium, Jost_700Bold, Jost_800ExtraBold });
  const isTablet = useIsTablet();

  useEffect(() => {
    if (loaded) SplashScreen.hideAsync();
  }, [loaded]);

  // Orientation is unlocked in app.json for iPad; phones keep their portrait-only feel.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const lock = isTablet
      ? ScreenOrientation.unlockAsync()
      : ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    lock.catch(() => {});
  }, [isTablet]);

  if (!loaded) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <RoleProvider>
        <ThemeProvider value={theme}>
          <TabletShell>
            <Stack screenOptions={{ headerShown: false }} />
          </TabletShell>
          <StatusBar style="dark" />
        </ThemeProvider>
      </RoleProvider>
    </QueryClientProvider>
  );
}
