import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, BackHandler, Keyboard, PanResponder, Pressable, StyleSheet, useWindowDimensions, View, type PanResponderGestureState } from "react-native";
import { clamp, closesFrom, EDGE_STRIP_WIDTH, gestureStart, opensFromAnywhere, opensFromEdge, settlesClosed, settlesOpen } from "../map/gestures";
import { colors } from "../theme";
import { tap } from "./Buttons";
import { useReduceMotion } from "./useReduceMotion";

export interface LeftDrawerState {
  offset: Animated.Value;
  width: number;
  mounted: boolean;
  open: boolean;
  show: () => void;
  hide: () => void;
  swipeAnywhere: ReturnType<typeof PanResponder.create>["panHandlers"];
  swipeFromEdge: ReturnType<typeof PanResponder.create>["panHandlers"];
  swipeBack: ReturnType<typeof PanResponder.create>["panHandlers"];
}

export function useLeftDrawer({ canOpen, headerBottom, focused }: { canOpen: () => boolean; headerBottom: number; focused: boolean }): LeftDrawerState {
  const { width } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const offset = useRef(new Animated.Value(-width)).current;
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const live = useRef({ width, reduceMotion, headerBottom, canOpen, open: false, dragging: false });
  Object.assign(live.current, { width, reduceMotion, headerBottom, canOpen });

  useEffect(() => {
    if (!live.current.open && !live.current.dragging) offset.setValue(-width);
    else if (live.current.open) offset.setValue(0);
  }, [offset, width]);

  const settleRef = useRef((toOpen: boolean, velocity = 0) => {
    const current = live.current;
    current.open = toOpen;
    current.dragging = false;
    setOpen(toOpen);
    if (toOpen) setMounted(true);
    const finish = () => {
      if (!live.current.open) setMounted(false);
    };
    if (current.reduceMotion) {
      offset.setValue(toOpen ? 0 : -current.width);
      finish();
      return;
    }
    Animated.spring(offset, {
      toValue: toOpen ? 0 : -current.width,
      velocity,
      friction: 12,
      tension: 70,
      overshootClamping: true,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) finish();
    });
  });

  useEffect(() => {
    if (!open || !focused) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      settleRef.current(false);
      return true;
    });
    return () => back.remove();
  }, [open, focused]);

  const handlers = useMemo(() => {
    const begin = () => {
      offset.stopAnimation();
      live.current.dragging = true;
      Keyboard.dismiss();
      setMounted(true);
      tap();
    };
    const follow = (_event: unknown, gesture: PanResponderGestureState) => offset.setValue(clamp(-live.current.width + gesture.dx, -live.current.width, 0));
    const release = (_event: unknown, gesture: PanResponderGestureState) => settleRef.current(settlesOpen(gesture.dx, gesture.vx, live.current.width), gesture.vx);
    const cancel = () => settleRef.current(false);
    const closed = () => !live.current.open && live.current.canOpen();

    const anywhere = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) => gestureStart(gesture).x > EDGE_STRIP_WIDTH && closed() && opensFromAnywhere(gesture.dx, gesture.dy),
      onPanResponderGrant: begin,
      onPanResponderMove: follow,
      onPanResponderRelease: release,
      onPanResponderTerminate: cancel,
    });
    const edge = PanResponder.create({
      onStartShouldSetPanResponder: closed,
      onMoveShouldSetPanResponder: (_event, gesture) => closed() && opensFromEdge(gesture.dx, gesture.dy),
      onPanResponderTerminationRequest: () => !live.current.dragging,
      onPanResponderMove: (event, gesture) => {
        if (!live.current.dragging) {
          if (!opensFromEdge(gesture.dx, gesture.dy)) return;
          begin();
        }
        follow(event, gesture);
      },
      onPanResponderRelease: (event, gesture) => {
        if (live.current.dragging) release(event, gesture);
      },
      onPanResponderTerminate: () => {
        if (live.current.dragging) cancel();
      },
    });
    const back = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) =>
        live.current.open && closesFrom(gestureStart(gesture), gesture.dx, gesture.dy, live.current.width, live.current.headerBottom),
      onPanResponderGrant: () => {
        offset.stopAnimation();
        live.current.dragging = true;
      },
      onPanResponderMove: (_event, gesture) => offset.setValue(clamp(gesture.dx, -live.current.width, 0)),
      onPanResponderRelease: (_event, gesture) => settleRef.current(!settlesClosed(gesture.dx, gesture.vx, live.current.width), gesture.vx),
      onPanResponderTerminate: () => settleRef.current(true),
    });
    return { anywhere: anywhere.panHandlers, edge: edge.panHandlers, back: back.panHandlers };
  }, [offset]);

  return {
    offset,
    width,
    mounted,
    open,
    show: () => {
      Keyboard.dismiss();
      settleRef.current(true);
    },
    hide: () => settleRef.current(false),
    swipeAnywhere: handlers.anywhere,
    swipeFromEdge: handlers.edge,
    swipeBack: handlers.back,
  };
}

export function LeftDrawer({ drawer, label, children }: { drawer: LeftDrawerState; label: string; children: ReactNode }) {
  if (!drawer.mounted) return null;
  const shade = drawer.offset.interpolate({ inputRange: [-drawer.width, 0], outputRange: [0, 0.6], extrapolate: "clamp" });
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View style={[StyleSheet.absoluteFill, drawerStyles.shade, { opacity: shade }]} pointerEvents={drawer.open ? "auto" : "none"}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Close ${label}`} style={StyleSheet.absoluteFill} onPress={drawer.hide} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[StyleSheet.absoluteFill, drawerStyles.panel, { transform: [{ translateX: drawer.offset }] }]}
        {...drawer.swipeBack}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const drawerStyles = StyleSheet.create({
  shade: { backgroundColor: "#000000" },
  panel: { backgroundColor: colors.background, shadowColor: "#000000", shadowOpacity: 0.45, shadowRadius: 24, shadowOffset: { width: 6, height: 0 }, elevation: 24 },
});
