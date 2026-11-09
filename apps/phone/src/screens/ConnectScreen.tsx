import { useEffect, useState } from "react";
import {
  ActivityIndicator,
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
import { CameraView, useCameraPermissions } from "expo-camera";
import { fetchEnvironment, normalizeServerInput, pairWithCode, pairWithGmiKey } from "../api";
import { Button } from "../components/Buttons";
import { colors, styles } from "../theme";
import type { Session } from "../types";

type SignInMethod = "gmi" | "code";

export function ConnectScreen({ onConnect }: { onConnect: (session: Session) => void }) {
  const [address, setAddress] = useState("");
  const [method, setMethod] = useState<SignInMethod>("gmi");
  const [credential, setCredential] = useState("");
  const [serverName, setServerName] = useState("");
  const [supportsGmi, setSupportsGmi] = useState(true);
  const [checking, setChecking] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    let origin: string;
    try {
      origin = normalizeServerInput(address).origin;
    } catch {
      setServerName("");
      return;
    }
    let cancelled = false;
    setChecking(true);
    const timer = setTimeout(() => {
      void fetchEnvironment(origin)
        .then((environment) => {
          if (cancelled) return;
          setServerName(environment.label);
          setSupportsGmi(environment.capabilities?.gmiSignIn !== false);
          if (environment.capabilities?.gmiSignIn === false) setMethod("code");
        })
        .catch(() => {
          if (!cancelled) setServerName("");
        })
        .finally(() => {
          if (!cancelled) setChecking(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [address]);

  const connect = async () => {
    setError("");
    setConnecting(true);
    try {
      const normalized = normalizeServerInput(address);
      const code = method === "code" ? normalized.code ?? credential : undefined;
      if (method === "gmi" && !credential.trim()) throw new Error("Enter your GMI key.");
      if (method === "code" && !code?.trim()) throw new Error("Enter a pairing code or paste its pairing link.");
      const result = method === "gmi"
        ? await pairWithGmiKey(normalized.origin, credential.trim())
        : await pairWithCode(normalized.origin, code as string);
      const session: Session = {
        origin: normalized.origin,
        token: result.token,
        serverName: result.environment.label || serverName || normalized.origin,
        sessionLabel: result.session.label,
      };
      onConnect(session);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setConnecting(false);
    }
  };

  const scan = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        setError("Camera permission is needed to scan a pairing QR code.");
        return;
      }
    }
    setError("");
    setScanning(true);
  };

  const scanned = (data: string) => {
    setScanning(false);
    setMethod("code");
    try {
      const parsed = normalizeServerInput(data);
      if (!parsed.code) throw new Error("That QR code does not contain a Dotbox pairing code.");
      setAddress(parsed.origin);
      setCredential(parsed.code);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={connectStyles.content} keyboardShouldPersistTaps="handled">
        <View style={connectStyles.logo}>
          <Text style={connectStyles.logoDot}>●</Text>
        </View>
        <Text style={connectStyles.brand}>Dotbox</Text>
        <Text style={connectStyles.tagline}>Your bots and their cloud computers, in your pocket.</Text>

        <View style={connectStyles.form}>
          <Text style={connectStyles.label}>Server address</Text>
          <TextInput
            style={styles.input}
            value={address}
            onChangeText={setAddress}
            placeholder="https://your-dotbox-server"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            textContentType="URL"
            editable={!connecting}
          />
          <View style={connectStyles.serverStatus}>
            {checking && <ActivityIndicator size="small" color={colors.muted} />}
            {!!serverName && <Text style={styles.muted}>Connected to {serverName}</Text>}
          </View>

          <View style={connectStyles.tabs}>
            {supportsGmi && (
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: method === "gmi" }}
                style={[connectStyles.tab, method === "gmi" && connectStyles.activeTab]}
                onPress={() => { setMethod("gmi"); setCredential(""); setError(""); }}
              >
                <Text style={method === "gmi" ? styles.primaryText : styles.secondaryText}>GMI key</Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: method === "code" }}
              style={[connectStyles.tab, method === "code" && connectStyles.activeTab]}
              onPress={() => { setMethod("code"); setCredential(""); setError(""); }}
            >
              <Text style={method === "code" ? styles.primaryText : styles.secondaryText}>Pairing code</Text>
            </Pressable>
          </View>

          <TextInput
            style={[styles.input, method === "code" && connectStyles.codeInput]}
            value={credential}
            onChangeText={(value) => { setCredential(value); setError(""); }}
            placeholder={method === "gmi" ? "GMI API key" : "XXXX-XXXX-XXXX or pairing link"}
            placeholderTextColor={colors.muted}
            autoCapitalize={method === "gmi" ? "none" : "characters"}
            autoCorrect={false}
            secureTextEntry={method === "gmi"}
            editable={!connecting}
          />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <Button
            label={method === "gmi" ? "Sign in with GMI key" : "Connect"}
            primary
            loading={connecting}
            onPress={() => void connect()}
          />
          <Button label="Scan QR" onPress={() => void scan()} disabled={connecting} />
          <Text style={connectStyles.help}>
            In the Dotbox desktop app, open Settings and show a pairing QR code. Your sign-in stays on this phone.
          </Text>
        </View>
      </ScrollView>

      <Modal visible={scanning} animationType="slide" onRequestClose={() => setScanning(false)}>
        <View style={connectStyles.scannerScreen}>
          <CameraView
            style={StyleSheet.absoluteFill}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => scanned(data)}
          />
          <View style={connectStyles.scannerTop}>
            <Text style={connectStyles.scannerTitle}>Scan pairing QR</Text>
            <Button label="Cancel" onPress={() => setScanning(false)} style={connectStyles.cancelScan} />
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const connectStyles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", padding: 24, paddingVertical: 48 },
  logo: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  logoDot: { color: colors.accentText, fontSize: 28 },
  brand: { color: colors.text, fontSize: 34, fontWeight: "800", textAlign: "center", marginTop: 16 },
  tagline: { color: colors.muted, fontSize: 16, lineHeight: 23, textAlign: "center", marginTop: 8, marginBottom: 32 },
  form: { gap: 14, width: "100%", maxWidth: 460, alignSelf: "center" },
  label: { color: colors.text, fontWeight: "600", fontSize: 14 },
  serverStatus: { minHeight: 20, flexDirection: "row", alignItems: "center", gap: 8 },
  tabs: { flexDirection: "row", padding: 4, borderRadius: 14, backgroundColor: colors.surface, gap: 4 },
  tab: { flex: 1, padding: 11, borderRadius: 10, alignItems: "center" },
  activeTab: { backgroundColor: colors.accent },
  codeInput: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
  help: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 4 },
  scannerScreen: { flex: 1, backgroundColor: "#000" },
  scannerTop: { paddingTop: 60, paddingHorizontal: 20, gap: 16 },
  scannerTitle: { color: "#fff", fontSize: 22, fontWeight: "700" },
  cancelScan: { alignSelf: "flex-start", backgroundColor: colors.surface },
});
