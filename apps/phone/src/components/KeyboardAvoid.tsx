import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Keyboard, KeyboardAvoidingView, Platform, View, type HostInstance, type KeyboardEvent, type StyleProp, type ViewStyle } from "react-native";
import { dockLift, keyboardDuration, keyboardOverlap } from "./keyboardLift";

/**
 * React Native 0.88's KeyboardAvoidingView compares its parent-relative layout y with the keyboard's
 * screen y, so below a header and the safe area it stops short and the keyboard covers its bottom.
 */
export function KeyboardAvoid({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const frame = useRef<HostInstance>(null);
  const [top, setTop] = useState(0);
  return (
    <View ref={frame} style={[{ flex: 1 }, style]} onLayout={() => frame.current?.measureInWindow((_x, y) => setTop(y))}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={top}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

const KEYBOARD_EASING = Easing.bezier(0.2, 0.8, 0.2, 1);

/**
 * React Native 0.88 on Android reports the keyboard only once it is up (keyboardDidShow), and drawn edge to edge, as
 * Expo SDK 58 requires, the window may not shrink for it; on iOS keyboardWillShow arrives before it moves, with its duration.
 */
const SHOW_EVENT = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
const HIDE_EVENT = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

export function useKeyboardLift(dockBottom: number, focused: boolean) {
  const frame = useRef<HostInstance>(null);
  const lift = useRef(new Animated.Value(0)).current;
  const keyboardTop = useRef<number | null>(null);
  const dockBottomRef = useRef(dockBottom);
  dockBottomRef.current = dockBottom;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const [covered, setCovered] = useState(0);

  const follow = useCallback((duration: number) => {
    const move = (overlap: number) => {
      setCovered(overlap);
      Animated.timing(lift, { toValue: dockLift(overlap, dockBottomRef.current), duration, easing: KEYBOARD_EASING, useNativeDriver: true }).start();
    };
    const top = keyboardTop.current;
    const node = frame.current;
    if (top === null || !node) {
      move(0);
      return;
    }
    node.measureInWindow((_x, y, _width, height) => move(keyboardOverlap(y + height, top)));
  }, [lift]);

  useEffect(() => {
    const shown = Keyboard.addListener(SHOW_EVENT, (event: KeyboardEvent) => {
      if (!focusedRef.current) return;
      keyboardTop.current = event.endCoordinates.screenY;
      follow(keyboardDuration(event.duration));
    });
    const hidden = Keyboard.addListener(HIDE_EVENT, (event: KeyboardEvent) => {
      keyboardTop.current = null;
      follow(keyboardDuration(event.duration));
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [follow]);

  const onLayout = useCallback(() => {
    if (keyboardTop.current !== null) follow(120);
  }, [follow]);

  return { frame, lift, covered, onLayout };
}
