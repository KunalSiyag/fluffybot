import { requireOptionalNativeModule } from "expo";
import type { ComponentType, ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";

type GlassViewType = ComponentType<ViewProps & { glassEffectStyle?: "clear" | "regular"; colorScheme?: "dark"; isInteractive?: boolean; tintColor?: string }>;
type BlurViewType = ComponentType<ViewProps & { tint?: string; intensity?: number }>;

/**
 * Expo Go ships some native modules and not others, and expo-glass-effect resolves its native view as soon as it is
 * imported, so each is loaded only after the module is confirmed present. GlassView also crashes on iOS 26 betas that
 * lack the API (expo/expo#40911), hence the second flag.
 */
function loadGlassView(): GlassViewType | null {
  if (Platform.OS !== "ios") return null;
  const native = requireOptionalNativeModule<{ isLiquidGlassAvailable?: boolean; isGlassEffectAPIAvailable?: boolean }>("ExpoGlassEffect");
  if (!native?.isLiquidGlassAvailable || !native.isGlassEffectAPIAvailable) return null;
  return (require("expo-glass-effect") as { GlassView: GlassViewType }).GlassView;
}

function loadBlurView(): BlurViewType | null {
  if (Platform.OS !== "ios" || !requireOptionalNativeModule("ExpoBlur")) return null;
  return (require("expo-blur") as { BlurView: BlurViewType }).BlurView;
}

const GlassView = loadGlassView();
const BlurView = GlassView ? null : loadBlurView();

export const liquidGlass = GlassView !== null;

/** A parent with opacity below 1 breaks Liquid Glass rendering (expo-glass-effect 58), so fade siblings, never an ancestor. */
export function Glass({
  children,
  style,
  radius = 24,
  interactive = false,
  strong = false,
  pointerEvents,
}: {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  interactive?: boolean;
  strong?: boolean;
  pointerEvents?: ViewProps["pointerEvents"];
}) {
  if (GlassView) {
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme="dark"
        isInteractive={interactive}
        tintColor={strong ? "#0f1019cc" : undefined}
        pointerEvents={pointerEvents}
        style={[{ borderRadius: radius }, style]}
      >
        {children}
      </GlassView>
    );
  }
  return (
    <View pointerEvents={pointerEvents} style={[glassStyles.frame, { borderRadius: radius }, !BlurView && (strong ? glassStyles.solidStrong : glassStyles.solid), style]}>
      {BlurView && (
        <>
          <BlurView tint={strong ? "systemThickMaterialDark" : "systemChromeMaterialDark"} intensity={strong ? 90 : 70} style={StyleSheet.absoluteFill} />
          <View style={[StyleSheet.absoluteFill, glassStyles.sheen]} />
        </>
      )}
      {children}
    </View>
  );
}

const glassStyles = StyleSheet.create({
  frame: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff26" },
  sheen: { backgroundColor: "#ffffff0a" },
  solid: { backgroundColor: "#20232ff2" },
  solidStrong: { backgroundColor: "#171923fa" },
});
