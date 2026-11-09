import { CameraView, useCameraPermissions } from "expo-camera";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { normalizeServerInput } from "../api";
import { Mascot } from "../components/Avatar";
import { Button, CircleButton } from "../components/Buttons";
import { Screen } from "../components/Screen";
import type { ScreenProps } from "../navigation";
import { errorText, signInWithCode, signInWithGmiKey, useApp } from "../store";
import { colors, fonts, styles } from "../theme";

export function ConnectScreen(_props: ScreenProps<"Connect">) {
  const notice = useApp((state) => state.signInNotice);
  const [mode, setMode] = useState<"key" | "code">("key");
  const [key, setKey] = useState("");
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [askAddress, setAskAddress] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "key") {
        await signInWithGmiKey(key, askAddress ? address : undefined);
      } else {
        const parsed = normalizeServerInput(address);
        const pairing = parsed.code ?? code.trim();
        if (!pairing) throw new Error("Enter the pairing code shown in the Dotbox desktop app.");
        await signInWithCode(parsed.origin, pairing);
      }
    } catch (cause) {
      setError(errorText(cause));
      if (mode === "key") setAskAddress(true);
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        setError("Allow camera access to scan a pairing QR code.");
        return;
      }
    }
    setError("");
    setScanning(true);
  };

  const scanned = (data: string) => {
    setScanning(false);
    try {
      const parsed = normalizeServerInput(data);
      if (!parsed.code) throw new Error("That QR code is not a Dotbox pairing code.");
      setMode("code");
      setAddress(parsed.origin);
      setCode(parsed.code);
      setBusy(true);
      void signInWithCode(parsed.origin, parsed.code)
        .catch((cause: unknown) => setError(errorText(cause)))
        .finally(() => setBusy(false));
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  return (
    <Screen edges={["top", "bottom", "left", "right"]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={connectStyles.content} keyboardShouldPersistTaps="handled">
          <View style={connectStyles.hero}>
            <Mascot color="chrome" size={104} />
            <Text style={connectStyles.brand}>Dotbox</Text>
            <Text style={connectStyles.tagline}>Your bots and their computers, wherever you are.</Text>
          </View>

          {!!notice && <Text style={[styles.muted, connectStyles.notice]}>{notice}</Text>}

          {mode === "key" ? (
            <View style={connectStyles.form}>
              <TextInput
                style={styles.input}
                value={key}
                onChangeText={(value) => { setKey(value); setError(""); }}
                placeholder="GMI API key"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                returnKeyType="go"
                onSubmitEditing={() => void submit()}
              />
              {askAddress && (
                <TextInput
                  style={styles.input}
                  value={address}
                  onChangeText={(value) => { setAddress(value); setError(""); }}
                  placeholder="Server address, if Dotbox can't find it"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  editable={!busy}
                />
              )}
              {!!error && <Text style={styles.error}>{error}</Text>}
              <Button label="Continue" primary loading={busy} disabled={!key.trim()} onPress={() => void submit()} />
              <Text style={connectStyles.help}>
                Paste the key from your GMI Cloud console once. Dotbox finds your server and keeps this phone signed in.
              </Text>
            </View>
          ) : (
            <View style={connectStyles.form}>
              <TextInput
                style={styles.input}
                value={address}
                onChangeText={(value) => { setAddress(value); setError(""); }}
                placeholder="Server address or pairing link"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                editable={!busy}
              />
              <TextInput
                style={[styles.input, { fontFamily: fonts.mono, letterSpacing: 1 }]}
                value={code}
                onChangeText={(value) => { setCode(value); setError(""); }}
                placeholder="XXXX-XXXX-XXXX"
                placeholderTextColor={colors.muted}
                autoCapitalize="characters"
                autoCorrect={false}
                editable={!busy}
              />
              {!!error && <Text style={styles.error}>{error}</Text>}
              <Button label="Connect" primary loading={busy} disabled={!address.trim()} onPress={() => void submit()} />
              <Button label="Scan pairing QR" onPress={() => void scan()} disabled={busy} />
              <Text style={connectStyles.help}>
                In Dotbox on your computer, open Settings → Remote access and show a pairing code.
              </Text>
            </View>
          )}

          <Pressable
            accessibilityRole="button"
            onPress={() => { setMode(mode === "key" ? "code" : "key"); setError(""); }}
            style={connectStyles.switch}
          >
            <Text style={connectStyles.switchText}>
              {mode === "key" ? "Use a pairing code or QR instead" : "Sign in with a GMI key instead"}
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={scanning} animationType="slide" onRequestClose={() => setScanning(false)}>
        <View style={connectStyles.scanner}>
          <CameraView
            style={StyleSheet.absoluteFill}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => scanned(data)}
          />
          <View style={connectStyles.scannerTop}>
            <CircleButton icon="close" accessibilityLabel="Cancel scanning" onPress={() => setScanning(false)} />
            <Text style={connectStyles.scannerTitle}>Scan the pairing QR</Text>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const connectStyles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", padding: 24, gap: 22 },
  hero: { alignItems: "center", gap: 10, marginBottom: 12 },
  brand: { color: colors.text, fontSize: 34, fontWeight: "800", marginTop: 8 },
  tagline: { color: colors.muted, fontSize: 16, lineHeight: 22, textAlign: "center" },
  notice: { textAlign: "center" },
  form: { gap: 12, width: "100%", maxWidth: 460, alignSelf: "center" },
  help: { color: colors.muted, fontSize: 13.5, lineHeight: 19, textAlign: "center", marginTop: 4 },
  switch: { alignSelf: "center", padding: 10 },
  switchText: { color: colors.secondary, fontSize: 15, textDecorationLine: "underline" },
  scanner: { flex: 1, backgroundColor: "#000" },
  scannerTop: { paddingTop: 64, paddingHorizontal: 20, gap: 18 },
  scannerTitle: { color: "#fff", fontSize: 22, fontWeight: "700" },
});
