import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, BackHandler, Keyboard, PanResponder, Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FluffyAnimated } from "../mascot/Fluffy";
import { tap } from "./Buttons";
import { Glass } from "./Glass";

const MASCOT = 66;

export interface MenuControls {
  close: (then?: () => void) => void;
}

export function SwipeUpMenu({
  dock,
  dockBottom,
  children,
  mascotColor,
  keyboardLift,
  onOpenChange,
}: {
  dock: ReactNode;
  dockBottom: number;
  children: (controls: MenuControls) => ReactNode;
  mascotColor?: string | null;
  keyboardLift?: Animated.Value;
  onOpenChange?: (open: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [height, setHeight] = useState(window.height * 0.7);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const hidden = height + MASCOT + 24;
  const offset = useRef(new Animated.Value(window.height)).current;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  useEffect(() => {
    if (!mounted) offset.setValue(hidden);
  }, [hidden, mounted, offset]);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);

  const settle = (toOpen: boolean, velocity = 0, then?: () => void) => {
    if (toOpen) {
      Keyboard.dismiss();
      setMounted(true);
      setOpen(true);
    }
    Animated.spring(offset, {
      toValue: toOpen ? 0 : hiddenRef.current,
      velocity,
      friction: toOpen ? 9 : 11,
      tension: 70,
      overshootClamping: !toOpen,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      if (!toOpen) {
        setOpen(false);
        setMounted(false);
      }
    });
    if (!toOpen) {
      setOpen(false);
      then?.();
    }
  };

  const settleRef = useRef(settle);
  settleRef.current = settle;

  useEffect(() => {
    if (!open) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => { settleRef.current(false); return true; });
    return () => back.remove();
  }, [open]);

  const vertical = (dx: number, dy: number) => Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.4;

  const pullUp = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => gesture.dy < 0 && vertical(gesture.dx, gesture.dy),
    onPanResponderGrant: () => {
      offset.stopAnimation();
      Keyboard.dismiss();
      setMounted(true);
      tap();
    },
    onPanResponderMove: (_event, gesture) => offset.setValue(Math.min(hiddenRef.current, Math.max(0, hiddenRef.current + gesture.dy))),
    onPanResponderRelease: (_event, gesture) => settleRef.current(gesture.vy < -0.25 || -gesture.dy > hiddenRef.current * 0.28, -gesture.vy),
    onPanResponderTerminate: () => settleRef.current(false),
  }), [offset]);

  const pullDown = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => gesture.dy > 0 && vertical(gesture.dx, gesture.dy),
    onPanResponderGrant: () => offset.stopAnimation(),
    onPanResponderMove: (_event, gesture) => offset.setValue(Math.min(hiddenRef.current, Math.max(0, gesture.dy))),
    onPanResponderRelease: (_event, gesture) => settleRef.current(!(gesture.vy > 0.25 || gesture.dy > hiddenRef.current * 0.22), -gesture.vy),
    onPanResponderTerminate: () => settleRef.current(true),
  }), [offset]);

  const shade = offset.interpolate({ inputRange: [0, hidden], outputRange: [0.55, 0], extrapolate: "clamp" });
  const sink = offset.interpolate({ inputRange: [0, hidden], outputRange: [0, 14], extrapolate: "clamp" });
  const dockShift = keyboardLift ? Animated.subtract(sink, keyboardLift) : sink;
  const controls: MenuControls = { close: (then) => settle(false, 0, then) };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View style={[menuStyles.dock, { bottom: dockBottom, transform: [{ translateY: dockShift }] }]} {...pullUp.panHandlers}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open menu"
          accessibilityHint="Or swipe up"
          hitSlop={{ top: 12, bottom: 6, left: 40, right: 40 }}
          onPress={() => { tap(); settle(true); }}
          style={menuStyles.grabberHit}
        >
          <View style={menuStyles.grabber} />
        </Pressable>
        {dock}
      </Animated.View>
      {mounted && (
        <>
          <Animated.View style={[StyleSheet.absoluteFill, menuStyles.shade, { opacity: shade }]} pointerEvents={open ? "auto" : "none"}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close menu" style={StyleSheet.absoluteFill} onPress={() => settle(false)} />
          </Animated.View>
          <Animated.View
            style={[menuStyles.sheetWrap, { maxHeight: window.height - insets.top - MASCOT, transform: [{ translateY: offset }] }]}
            onLayout={(event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height)}
            {...pullDown.panHandlers}
          >
            <View style={menuStyles.mascot}>
              <FluffyAnimated size={MASCOT} color={mascotColor} mood={open ? "happy" : "idle"} onPress={() => undefined} accessibilityLabel="Fluffy" />
            </View>
            <Glass radius={34} strong style={[menuStyles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
              <View style={menuStyles.grabber} />
              {children(controls)}
            </Glass>
          </Animated.View>
        </>
      )}
    </View>
  );
}

const menuStyles = StyleSheet.create({
  dock: { position: "absolute", left: 20, right: 20 },
  grabberHit: { alignSelf: "center", paddingVertical: 8, paddingHorizontal: 24, marginBottom: 2 },
  grabber: { alignSelf: "center", width: 40, height: 5, borderRadius: 3, backgroundColor: "#ffffff40" },
  shade: { backgroundColor: "#000000" },
  sheetWrap: { position: "absolute", left: 8, right: 8, bottom: 0 },
  mascot: { alignSelf: "center", marginBottom: -MASCOT * 0.2, zIndex: 2 },
  sheet: { paddingTop: 10, paddingHorizontal: 18, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
});
