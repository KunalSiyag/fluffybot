import { StyleSheet } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { colors } from "../theme";

/** A soft light behind a screen's hero, in `color`, fading into the page. */
export function Backdrop({ color = colors.accentFill, height = 420, strength = 0.34 }: { color?: string; height?: number; strength?: number }) {
  return (
    <Svg pointerEvents="none" style={[StyleSheet.absoluteFill, { height }]} width="100%" height={height} preserveAspectRatio="none" viewBox="0 0 100 100">
      <Defs>
        <RadialGradient id="backdrop" cx="50" cy="18" rx="78" ry="70" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor={color} stopOpacity={strength} />
          <Stop offset="0.55" stopColor={color} stopOpacity={strength * 0.28} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="100" height="100" fill="url(#backdrop)" />
    </Svg>
  );
}
