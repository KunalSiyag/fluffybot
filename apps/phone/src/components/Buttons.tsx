import * as Haptics from "expo-haptics";
import { ActivityIndicator, Text, type StyleProp, type ViewStyle } from "react-native";
import { colors, styles } from "../theme";
import { Icon, type IconName } from "./Icon";
import { PressScale } from "./Motion";

export function tap() {
  void Haptics.selectionAsync().catch(() => undefined);
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({ label, onPress, primary, danger, disabled, loading, accessibilityLabel, style }: ButtonProps) {
  const unavailable = disabled || loading;
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: unavailable, busy: loading }}
      disabled={unavailable}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.primary : styles.secondary,
        pressed && { backgroundColor: primary ? colors.bubbleUser : colors.pressed },
        unavailable && styles.disabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={primary ? colors.accentText : colors.text} />
      ) : (
        <Text style={[primary ? styles.primaryText : styles.secondaryText, danger && { color: colors.danger }]}>{label}</Text>
      )}
    </PressScale>
  );
}

export function CircleButton({
  icon,
  onPress,
  accessibilityLabel,
  size = 50,
  iconSize = 24,
  disabled,
  style,
}: {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  size?: number;
  iconSize?: number;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <PressScale
      scaleTo={0.9}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={() => { tap(); onPress(); }}
      hitSlop={6}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: pressed ? colors.pressed : colors.raised,
          borderWidth: 1,
          borderColor: colors.edge,
          alignItems: "center",
          justifyContent: "center",
        },
        disabled && styles.disabled,
        style,
      ]}
    >
      <Icon name={icon} size={iconSize} />
    </PressScale>
  );
}
