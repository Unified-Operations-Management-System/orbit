import { useCallback, useEffect, useState } from "react";
import { Alert, BackHandler } from "react-native";
import { StatusBar } from "expo-status-bar";

import { kioskSignIn, kioskSignOut, type BadgeScan, type KioskSession } from "./api";
import { IdleView } from "./idle-view";
import { useKioskLayout } from "./layout";
import { PinPadView } from "./pin-pad-view";
import { SessionView } from "./session-view";
import { SetupView } from "./setup-view";
import { clearDevice, loadDevice, type KioskDevice } from "./storage";

// One shared tablet, one flow: register (once) → wait for a badge → PIN → the
// person's shift session. The session token lives only in this state: it is
// never written to storage and it is dropped the moment the shift ends.
export function KioskView() {
  const [device, setDevice] = useState<KioskDevice | null>(null);
  const [ready, setReady] = useState(false);
  const [badge, setBadge] = useState<BadgeScan | null>(null);
  const [failures, setFailures] = useState(0);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<KioskSession | null>(null);
  const { tablet } = useKioskLayout();

  // Reload the stored device whenever we're not ready: on start, and after setup saves one.
  useEffect(() => {
    if (ready) return;
    void loadDevice().then((d) => {
      setDevice(d);
      setReady(true);
    });
  }, [ready]);

  const submitPin = async (pin: string) => {
    if (!device || !badge) return;
    setBusy(true);
    const next = await kioskSignIn(device.token, badge, pin);
    setBusy(false);
    if (!next) {
      setFailures((f) => f + 1);
      setSession(null);
      return;
    }
    setFailures(0);
    setSession(next);
  };

  const endShift = useCallback((ending: KioskSession) => {
    void kioskSignOut(ending.token); // the server copy dies; the local one dies right here
    setSession(null);
    setBadge(null);
    setFailures(0);
  }, []);

  // Android back on the PIN screen means "different badge", not "leave kiosk mode".
  useEffect(() => {
    if (!badge) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setBadge(null);
      setBusy(false);
      return true;
    });
    return () => sub.remove();
  }, [badge]);

  const reset = () => {
    Alert.alert("Reset this tablet?", "The device token is removed and this tablet has to be set up again.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: () => {
          void clearDevice().then(() => {
            setDevice(null);
            setReady(false);
          });
        },
      },
    ]);
  };

  const screen = !ready ? null : session ? (
    <SessionView session={session} onSignOut={() => endShift(session)} />
  ) : !device ? (
    <SetupView onSaved={() => setReady(false)} />
  ) : badge ? (
    <PinPadView
      failures={failures}
      busy={busy}
      onSubmit={(pin) => void submitPin(pin)}
      onCancel={() => {
        setBadge(null);
        setBusy(false);
      }}
    />
  ) : (
    <IdleView
      deviceName={device.name}
      onBadge={(b) => {
        setBadge(b);
        setFailures(0);
      }}
      onReset={reset}
    />
  );

  // A kiosk tablet runs full screen: no status bar, nothing but the flow.
  return (
    <>
      {tablet ? <StatusBar hidden /> : null}
      {screen}
    </>
  );
}
