import { CameraView, useCameraPermissions } from "expo-camera";
import { useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { normalizeServerInput } from "../api";
import { Backdrop } from "../components/Backdrop";
import { Button, CircleButton, tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { Appear } from "../components/Motion";
import { FluffyAnimated, type FluffyMood } from "../mascot/Fluffy";
import { Screen } from "../components/Screen";
import { KeyboardAvoid } from "../components/KeyboardAvoid";
import type { ScreenProps } from "../navigation";
import type { FluffyBotStep } from "../gmi-fluffybot.generated";
import { errorText, signInWithCode, signInWithGmiKey, signInWithSavedKey, useApp } from "../store";
import { colors, fonts, radius, styles } from "../theme";

const STEP_TEXT: Record<FluffyBotStep, string> = {
  key: "Checking your key with GMI…",
  find: "Looking for your FluffyBot…",
  create: "Setting up your FluffyBot in your GMI account…",
  build: "GMI is preparing the FluffyBot image. This takes a few minutes the first time…",
  start: "Starting your FluffyBot…",
  boot: "Almost there. Your FluffyBot is waking up…",
};

export function ConnectScreen(_props: ScreenProps<"Connect">) {
  const notice = useApp((state) => state.signInNotice);
  const hasSavedKey = useApp((state) => state.hasSavedKey);
  const [step, setStep] = useState<FluffyBotStep | null>(null);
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
        if (key.trim()) await signInWithGmiKey(key, askAddress ? address : undefined, setStep);
        else await signInWithSavedKey(setStep);
      } else {
        const parsed = normalizeServerInput(address);
        const pairing = parsed.code ?? code.trim();
        if (!pairing) throw new Error("Enter the pairing code shown in the FluffyBot desktop app.");
        await signInWithCode(parsed.origin, pairing);
      }
    } catch (cause) {
      setError(errorText(cause));
      if (mode === "key") setAskAddress(true);
    } finally {
      setBusy(false);
      setStep(null);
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
      if (!parsed.code) throw new Error("That QR code is not a FluffyBot pairing code.");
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

  const mood: FluffyMood = busy ? "working" : error ? "sad" : "idle";

  return (
    <Screen edges={["top", "bottom", "left", "right"]}>
      <Backdrop />
      <KeyboardAvoid>
        <ScrollView contentContainerStyle={connectStyles.content} keyboardShouldPersistTaps="handled">
          <Appear style={connectStyles.hero}>
            <FluffyAnimated size={156} color="chrome" mood={mood} onPress={() => undefined} accessibilityLabel="Fluffy the puppy" />
            <Text style={connectStyles.brand}>FluffyBot</Text>
            <Text style={connectStyles.tagline}>Your agent, with its own computer.</Text>
          </Appear>

          {!!notice && <Text style={[styles.muted, connectStyles.notice]}>{notice}</Text>}

          <Appear order={2} style={connectStyles.card}>
            <View style={connectStyles.tabs} accessibilityRole="tablist">
              {(["key", "code"] as const).map((option) => (
                <Pressable
                  key={option}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: mode === option }}
                  onPress={() => { tap(); setMode(option); setError(""); }}
                  style={[connectStyles.tab, mode === option && connectStyles.tabActive]}
                >
                  <Icon name={option === "key" ? "key" : "qr-code"} size={17} color={mode === option ? colors.text : colors.muted} />
                  <Text style={[connectStyles.tabText, mode === option && connectStyles.tabTextActive]}>{option === "key" ? "GMI key" : "Pairing code"}</Text>
                </Pressable>
              ))}
            </View>

            {mode === "key" ? (
              <View style={connectStyles.form}>
                <TextInput
                  style={styles.input}
                  value={key}
                  onChangeText={(value) => { setKey(value); setError(""); }}
                  placeholder={hasSavedKey ? "GMI API key (saved)" : "GMI API key"}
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
                    placeholder="Server address, if FluffyBot can't find it"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    editable={!busy}
                  />
                )}
                {!!error && <Text style={connectStyles.error}>{error}</Text>}
                {busy && step && (
                  <View style={connectStyles.step}>
                    <View style={connectStyles.stepDot} />
                    <Text style={connectStyles.stepText}>{STEP_TEXT[step]}</Text>
                  </View>
                )}
                <Button
                  label={hasSavedKey && !key.trim() ? "Start my FluffyBot" : "Continue"}
                  primary
                  loading={busy}
                  disabled={!key.trim() && !hasSavedKey}
                  onPress={() => void submit()}
                />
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
                {!!error && <Text style={connectStyles.error}>{error}</Text>}
                <Button label="Connect" primary loading={busy} disabled={!address.trim()} onPress={() => void submit()} />
                <Button label="Scan pairing QR" onPress={() => void scan()} disabled={busy} />
              </View>
            )}
          </Appear>

          <Appear order={3}>
            <Text style={connectStyles.help}>
              {mode === "code"
                ? "In FluffyBot on your computer, open Settings → Remote access and show a pairing code."
                : hasSavedKey
                  ? "Your GMI key is saved on this phone. Paste a key only to use a different one. GMI bills your account while your FluffyBot runs."
                  : "Paste the key from your GMI Cloud console once. FluffyBot finds your FluffyBot, or starts one in your GMI account, and keeps this phone signed in. GMI bills your account while your FluffyBot runs."}
            </Text>
          </Appear>
        </ScrollView>
      </KeyboardAvoid>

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
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 28, gap: 22 },
  hero: { alignItems: "center", gap: 6 },
  brand: { color: colors.text, fontSize: 38, fontWeight: "800", letterSpacing: -1.1, marginTop: 6 },
  tagline: { color: colors.secondary, fontSize: 16.5, lineHeight: 23, textAlign: "center" },
  notice: { textAlign: "center" },
  card: {
    width: "100%",
    maxWidth: 460,
    alignSelf: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.sheet,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
    padding: 14,
    gap: 14,
  },
  tabs: { flexDirection: "row", backgroundColor: colors.background, borderRadius: radius.control, padding: 4, gap: 4 },
  tab: { flex: 1, minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, borderRadius: radius.small },
  tabActive: { backgroundColor: colors.raised },
  tabText: { color: colors.muted, fontSize: 15, fontWeight: "600" },
  tabTextActive: { color: colors.text },
  form: { gap: 12 },
  error: { color: colors.danger, fontSize: 14.5, lineHeight: 20, paddingHorizontal: 4 },
  step: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.accentSoft, borderRadius: radius.small, paddingHorizontal: 12, paddingVertical: 10 },
  stepDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  stepText: { flex: 1, color: colors.secondary, fontSize: 14, lineHeight: 19 },
  help: { color: colors.muted, fontSize: 13.5, lineHeight: 19.5, textAlign: "center", maxWidth: 420, alignSelf: "center" },
  scanner: { flex: 1, backgroundColor: "#000" },
  scannerTop: { paddingTop: 64, paddingHorizontal: 20, gap: 18 },
  scannerTitle: { color: "#fff", fontSize: 22, fontWeight: "700" },
});
