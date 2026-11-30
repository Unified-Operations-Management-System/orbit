import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useRole } from "@/lib/role";
import { Alert, Button, Card, EmptyState, Input, Sheet, Skeleton, T } from "@/components/ui";
import { colors, fonts, space } from "@/theme";
import {
  formatDate,
  problemMessage,
  useKioskDevices,
  useRegisterKioskDevice,
  useRevokeKioskDevice,
  type KioskDevice,
  type KioskDeviceIssued,
} from "./api";
import { TwoPane, useIsWide } from "./shell";

/**
 * Kiosk tablets (owner only). Registering returns the device token once — only
 * its hash is stored — so it is shown in full and never again (UC-OAM devices).
 */
export function DevicesView() {
  const { role } = useRole();
  const isWide = useIsWide();
  const devices = useKioskDevices();
  const register = useRegisterKioskDevice();
  const revoke = useRevokeKioskDevice();

  const [registering, setRegistering] = useState(false);
  const [issued, setIssued] = useState<KioskDeviceIssued | null>(null); // a registered device whose token is on screen
  const [token, setToken] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<KioskDevice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (role !== "owner") {
    return (
      <EmptyState area="organization" title="Owner only" body="Only the owner can see and register kiosk devices." />
    );
  }

  const registerDevice = async (name: string): Promise<boolean> => {
    setError(null);
    try {
      const created = await register.mutateAsync({ body: { name } });
      setIssued(created);
      setToken(created.deviceToken);
      return true;
    } catch (e) {
      setError(`Couldn't register the device: ${problemMessage(e)}`);
      return false;
    }
  };

  const confirmRevoke = async (d: KioskDevice) => {
    setRevoking(null);
    setError(null);
    try {
      await revoke.mutateAsync({ params: { path: { id: d.id } } });
      setNotice(`${d.name} was revoked.`);
    } catch (e) {
      setError(`Couldn't revoke ${d.name}: ${problemMessage(e)}`);
    }
  };

  const registerPane = (
    <RegisterCard
      issued={issued}
      token={token}
      busy={register.isPending}
      error={error}
      showError={!isWide}
      onRegister={(name) => void registerDevice(name)}
      onDone={() => {
        setIssued(null);
        setToken(null);
      }}
    />
  );

  return (
    <View style={styles.stack}>
      {notice ? <Alert tone="success" title={notice} message="" /> : null}
      {devices.isPending ? (
        <View style={styles.stack}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={52} />
          ))}
        </View>
      ) : devices.isError ? (
        <>
          <Alert tone="error" title="Couldn't load devices" message={problemMessage(devices.error)} />
          <Button variant="secondary" title="Retry" onPress={() => void devices.refetch()} />
        </>
      ) : (
        <>
          {error && !registering ? <Alert tone="error" title="Not saved" message={error} /> : null}
          <TwoPane
            wide={isWide}
            left={
              <View style={styles.stack}>
                {(devices.data ?? []).length === 0 ? (
                  <EmptyState area="organization" title="No devices yet" body="Register a shared tablet to use it as a kiosk." />
                ) : null}
                {(devices.data ?? []).map((d) => (
                  <View key={d.id} style={styles.row}>
                    <View style={styles.grow}>
                      <T style={styles.name}>{d.name}</T>
                      <T style={styles.muted}>Registered {formatDate.format(new Date(d.createdAt))}</T>
                    </View>
                    <Button variant="ghost" title="Revoke" disabled={revoke.isPending} onPress={() => setRevoking(d)} />
                  </View>
                ))}
              </View>
            }
            right={isWide ? registerPane : undefined}
          />
        </>
      )}

      {!isWide ? (
        <>
          <Button variant="secondary" title="Register device" onPress={() => { setError(null); setRegistering(true); }} />
          <Sheet
            visible={registering || !!token}
            onClose={() => {
              setRegistering(false);
              setIssued(null);
              setToken(null);
            }}
            title={token ? "Device registered" : "Register device"}
          >
            {token ? (
              <View style={styles.stack}>
                <T style={styles.muted}>Enter this token on the tablet. It is shown only once.</T>
                <T style={styles.token}>{token}</T>
                <Button title="Done" onPress={() => { setRegistering(false); setIssued(null); setToken(null); }} />
              </View>
            ) : (
              registerPane
            )}
          </Sheet>
        </>
      ) : null}

      {revoking ? (
        <Sheet visible onClose={() => setRevoking(null)} title={`Revoke ${revoking.name}?`}>
          <View style={styles.stack}>
            <T style={styles.muted}>{"This device is signed out right away and can't be used again until it's registered."}</T>
            <View style={styles.buttonRow}>
              <Button variant="ghost" title="Cancel" onPress={() => setRevoking(null)} />
              <Button title="Revoke device" disabled={revoke.isPending} onPress={() => void confirmRevoke(revoking)} />
            </View>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/** The register form; after a successful registration it shows the one-time token instead. */
function RegisterCard({
  issued,
  token,
  busy,
  error,
  showError,
  onRegister,
  onDone,
}: {
  issued: KioskDeviceIssued | null;
  token: string | null;
  busy: boolean;
  error: string | null;
  showError: boolean;
  onRegister: (name: string) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  if (token) {
    return (
      <Card accent="red" style={styles.stack}>
        <T variant="h2">{issued?.name ?? "Device"} registered</T>
        <T style={styles.muted}>Enter this token on the tablet. It is shown only once.</T>
        <T style={styles.token}>{token}</T>
        <Button title="Done" onPress={onDone} />
      </Card>
    );
  }
  return (
    <Card accent="red" style={styles.stack}>
      <T variant="h2">Register a device</T>
      <T style={styles.muted}>A shared tablet signs people in with their badge; the tablet sends its token on every sign-in.</T>
      {showError && error ? <Alert tone="error" title="Not registered" message={error} /> : null}
      <Input label="Device name" value={name} onChangeText={setName} placeholder="Line 1 tablet" />
      <Button title="Register device" disabled={busy || name.trim() === ""} onPress={() => onRegister(name.trim())} />
    </Card>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space[3] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: space[2] },
  grow: { flex: 1, minWidth: 0 },
  name: { fontFamily: fonts.medium },
  muted: { color: colors.muted },
  token: { fontFamily: fonts.extraBold, fontSize: 24, letterSpacing: 2 },
  buttonRow: { flexDirection: "row", justifyContent: "flex-end", gap: space[2] },
  skeleton: { marginBottom: space[2] },
});
