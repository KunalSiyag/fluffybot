import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { useReduceMotion } from "./useReduceMotion";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * A Pressable that sinks a little under the finger and springs back. An Animated component reads only a style object,
 * not React Native's `({ pressed }) => style` form, so the pressed state is tracked here and the style resolved first.
 */
export function PressScale({ children, style, scaleTo = 0.96, onPressIn, onPressOut, ...rest }: Omit<PressableProps, "style" | "children"> & {
  children: ReactNode;
  style?: StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
  scaleTo?: number;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  const reduceMotion = useReduceMotion();
  const to = (value: number, fast: boolean) => {
    if (reduceMotion) return;
    Animated.spring(scale, { toValue: value, useNativeDriver: true, speed: fast ? 40 : 18, bounciness: fast ? 0 : 9 }).start();
  };
  const resolved = typeof style === "function" ? style({ pressed }) : style;
  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(event) => { setPressed(true); to(scaleTo, true); onPressIn?.(event); }}
      onPressOut={(event) => { setPressed(false); to(1, false); onPressOut?.(event); }}
      style={[resolved, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Slides content up into place as it first appears; `order` staggers siblings. */
export function Appear({ children, order = 0, style }: { children: ReactNode; order?: number; style?: StyleProp<ViewStyle> }) {
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 320,
      delay: Math.min(order, 8) * 35,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, order]);
  if (reduceMotion) return <Animated.View style={style}>{children}</Animated.View>;
  return (
    <Animated.View style={[style, { opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}
