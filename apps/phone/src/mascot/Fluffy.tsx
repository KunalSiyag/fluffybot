import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, ClipPath, Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { tap } from "../components/Buttons";
import { useReduceMotion } from "../components/useReduceMotion";
import {
  FLUFFY_EYE_LINE, FLUFFY_FUR, FLUFFY_HEAD, FLUFFY_MOOD_LIGHT, FLUFFY_POSES, FLUFFY_TILE_RADIUS, FLUFFY_VIEW_BOX,
  fluffyCoat, fluffyLook, fluffyParts, fluffyTones, headTransform,
  type FluffyMood, type FluffyMouth, type FluffyPaint, type FluffyParts, type FluffyShape, type FluffyTones,
} from "./fluffy.generated";

export type { FluffyMood } from "./fluffy.generated";

/** Below this the face sits on its tile; from it up the whole puppy is drawn. */
export const FLUFFY_FIGURE_FROM = 72;

type Layout = "tile" | "figure";

interface FluffyProps {
  size: number;
  color?: string | null;
  faceColor?: string | null;
  /** The bot's `mascotBody`, which picks its ears and markings. */
  body?: string | null;
  layout?: Layout;
}

let gradientSeed = 0;
function useGradientId(): string {
  return useMemo(() => {
    gradientSeed += 1;
    return `fluffy${gradientSeed}`;
  }, []);
}

function paintOf(paint: FluffyPaint | undefined, tones: FluffyTones, id: string): string {
  if (!paint) return "none";
  if (paint === "fur" || paint === "bodyFur") return `url(#${id}-${paint})`;
  return tones[paint];
}

function Shapes({ shapes, tones, id }: { shapes: readonly FluffyShape[]; tones: FluffyTones; id: string }) {
  return (
    <>
      {shapes.map((shape, index) => {
        const paint = {
          fill: paintOf(shape.fill, tones, id),
          stroke: shape.stroke ? paintOf(shape.stroke, tones, id) : undefined,
          strokeWidth: shape.stroke ? shape.strokeWidth : undefined,
          strokeLinecap: shape.stroke ? ("round" as const) : undefined,
          strokeLinejoin: shape.stroke ? ("round" as const) : undefined,
          opacity: shape.opacity,
        };
        if ("path" in shape) return <Path key={index} d={shape.path} {...paint} />;
        if ("rect" in shape) {
          const [x, y, width, height, radius] = shape.rect;
          return <Rect key={index} x={x} y={y} width={width} height={height} rx={radius} {...paint} />;
        }
        const [cx, cy, rx, ry] = shape.ellipse;
        return <Ellipse key={index} cx={cx} cy={cy} rx={rx} ry={ry} rotation={shape.rotate} origin={`${cx}, ${cy}`} {...paint} />;
      })}
    </>
  );
}

function Fur({ id, name, tones }: { id: string; name: keyof typeof FLUFFY_FUR; tones: FluffyTones }) {
  const { cx, cy, r } = FLUFFY_FUR[name];
  return (
    <RadialGradient id={`${id}-${name}`} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r}>
      <Stop offset="0" stopColor={tones.furStops[0]} />
      <Stop offset="0.6" stopColor={tones.furStops[1]} />
      <Stop offset="1" stopColor={tones.furStops[2]} />
    </RadialGradient>
  );
}

function Tile({ id, tones }: { id: string; tones: FluffyTones }) {
  return (
    <>
      <Defs>
        <LinearGradient id={`${id}-tile`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={tones.tile[0]} />
          <Stop offset="1" stopColor={tones.tile[1]} />
        </LinearGradient>
        <RadialGradient id={`${id}-glow`} cx="0.5" cy="0.56" r="0.5">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0.26" />
          <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Rect width={100} height={100} rx={FLUFFY_TILE_RADIUS} fill={`url(#${id}-tile)`} />
      <Circle cx={50} cy={56} r={44} fill={`url(#${id}-glow)`} />
    </>
  );
}

const HEAD_PIVOT = [50, 74] as const;

/** A point of the head's own square, where the figure or the tile puts it. */
function placed(layout: Layout, [x, y]: readonly [number, number]): readonly [number, number] {
  const head = FLUFFY_HEAD[layout === "figure" ? "figure" : "face"];
  return [head.x + head.scale * (x - 50), head.y + head.scale * (y - 50)];
}

const percent = ([x, y]: readonly [number, number]) => `${x}% ${y}%`;

function resolveLayout(size: number, layout: Layout | undefined): Layout {
  return layout ?? (size >= FLUFFY_FIGURE_FROM ? "figure" : "tile");
}

export const FluffyStill = memo(function FluffyStill({ size, color, faceColor, body, layout, mood = "idle" }: FluffyProps & { mood?: FluffyMood }) {
  const id = useGradientId();
  const kind = resolveLayout(size, layout);
  const tones = useMemo(() => fluffyTones(color, fluffyCoat(faceColor)), [color, faceColor]);
  const parts = useMemo(() => fluffyParts(fluffyLook(body)), [body]);
  const pose = FLUFFY_POSES[mood];
  const figure = kind === "figure";
  return (
    <Svg width={size} height={size} viewBox={FLUFFY_VIEW_BOX} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Defs>
        <Fur id={id} name="fur" tones={tones} />
        {figure && <Fur id={id} name="bodyFur" tones={tones} />}
        {!figure && (
          <ClipPath id={`${id}-clip`}>
            <Rect width={100} height={100} rx={FLUFFY_TILE_RADIUS} />
          </ClipPath>
        )}
      </Defs>
      {figure ? (
        <>
          <Shapes shapes={parts.shadow} tones={tones} id={id} />
          <G rotation={-pose.tail} origin={`${parts.tailRoot[0]}, ${parts.tailRoot[1]}`}>
            <Shapes shapes={parts.tail} tones={tones} id={id} />
          </G>
          <Shapes shapes={parts.body} tones={tones} id={id} />
          <Shapes shapes={parts.collar} tones={tones} id={id} />
          <Shapes shapes={parts.tag} tones={tones} id={id} />
        </>
      ) : (
        <Tile id={id} tones={tones} />
      )}
      <G clipPath={figure ? undefined : `url(#${id}-clip)`}>
        <G transform={headTransform(figure ? "figure" : "face")}>
          <G rotation={pose.tilt} origin={`${HEAD_PIVOT[0]}, ${HEAD_PIVOT[1]}`}>
            {parts.ears.map((ear, index) => (
              <G key={index} rotation={index === 0 ? pose.ears : -pose.ears} origin={`${ear.root[0]}, ${ear.root[1]}`}>
                <Shapes shapes={ear.shapes} tones={tones} id={id} />
              </G>
            ))}
            <Shapes shapes={parts.head} tones={tones} id={id} />
            <G x={pose.look[0]} y={pose.look[1]}>
              <Shapes shapes={parts.eyes[pose.eyes]} tones={tones} id={id} />
            </G>
            <Shapes shapes={parts.mouth[pose.mouth]} tones={tones} id={id} />
          </G>
        </G>
      </G>
    </Svg>
  );
});

const ease = Easing.inOut(Easing.sin);
const timing = (value: Animated.Value, toValue: number, duration: number, easing = ease) =>
  Animated.timing(value, { toValue, duration, easing, useNativeDriver: true });
const spring = (value: Animated.Value, toValue: number, friction = 5, tension = 140) =>
  Animated.spring(value, { toValue, friction, tension, useNativeDriver: true });

function Layer({ children }: { children: ReactNode }) {
  return <Svg style={StyleSheet.absoluteFill} viewBox={FLUFFY_VIEW_BOX}>{children}</Svg>;
}

function HeadLayer({ layout, children }: { layout: Layout; children: ReactNode }) {
  return (
    <Layer>
      <G transform={headTransform(layout === "figure" ? "figure" : "face")}>{children}</G>
    </Layer>
  );
}

const LIFT: Record<FluffyMood, number> = { idle: 0, listening: 0, thinking: -1, working: 0, happy: 0, alert: -2, sad: 1.5, sleeping: 2.5 };

export function FluffyAnimated({
  size,
  color,
  faceColor,
  body,
  layout,
  mood = "idle",
  onPress,
  accessibilityLabel = "Fluffy",
}: FluffyProps & { mood?: FluffyMood; onPress?: () => void; accessibilityLabel?: string }) {
  const id = useGradientId();
  const kind = resolveLayout(size, layout);
  const figure = kind === "figure";
  const tones = useMemo(() => fluffyTones(color, fluffyCoat(faceColor)), [color, faceColor]);
  const parts: FluffyParts = useMemo(() => fluffyParts(fluffyLook(body)), [body]);
  const reduceMotion = useReduceMotion();
  const unit = size / 100;
  const pose = FLUFFY_POSES[mood];

  const lift = useRef(new Animated.Value(LIFT[mood])).current;
  const squash = useRef(new Animated.Value(1)).current;
  const tilt = useRef(new Animated.Value(pose.tilt)).current;
  const ears = useRef(new Animated.Value(pose.ears)).current;
  const perk = useRef(new Animated.Value(0)).current;
  const tail = useRef(new Animated.Value(pose.tail)).current;
  const lookX = useRef(new Animated.Value(pose.look[0])).current;
  const lookY = useRef(new Animated.Value(pose.look[1])).current;
  const open = useRef(new Animated.Value(1)).current;
  const cheer = useRef(new Animated.Value(pose.eyes === "happy" ? 1 : 0)).current;
  const glow = useRef(new Animated.Value(0.6)).current;
  const extra = useRef(new Animated.Value(0)).current;
  const [hops, setHops] = useState(0);

  useEffect(() => {
    const next = FLUFFY_POSES[mood];
    const rest = LIFT[mood];
    const settle = Animated.parallel([
      spring(lift, rest, 7, 90),
      spring(lookX, next.look[0], 7, 90),
      spring(lookY, next.look[1], 7, 90),
      spring(tilt, next.tilt, 6, 80),
      spring(ears, next.ears, 5, 90),
      spring(tail, next.tail, 6, 90),
      timing(perk, 0, 160),
      timing(open, 1, 160),
      timing(cheer, next.eyes === "happy" ? 1 : 0, 220),
      timing(squash, 1, 200),
      timing(glow, mood === "sleeping" ? 0.25 : 0.6, 300),
    ]);
    if (reduceMotion) {
      settle.start();
      return () => settle.stop();
    }

    const loops: Animated.CompositeAnimation[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (delay: number, run: () => void) => timers.push(setTimeout(run, delay));
    const loop = (...steps: Animated.CompositeAnimation[]) => loops.push(Animated.loop(Animated.sequence(steps)));
    const wag = (from: number, to: number, ms: number) => loop(timing(tail, to, ms), timing(tail, from, ms));
    const breathe = (depth: number, period: number) => loop(timing(squash, 1 + depth, period), timing(squash, 1, period));
    const blink = () => later(2000 + Math.random() * 3000, () => {
      const twice = Math.random() < 0.25;
      Animated.sequence([
        timing(open, 0.08, 70), timing(open, 1, 110),
        ...(twice ? [Animated.delay(90), timing(open, 0.08, 70), timing(open, 1, 110)] : []),
      ]).start(({ finished }) => { if (finished) blink(); });
    });

    const play = () => {
      if (mood === "idle") {
        breathe(0.022, 1500);
        loop(timing(glow, 0.95, 1600), timing(glow, 0.5, 1600));
        const fidget = () => later(2600 + Math.random() * 3200, () => {
          const roll = Math.random();
          const side = Math.random() < 0.5 ? -2 : 2;
          const move = roll < 0.4
            ? Animated.sequence([timing(tail, 16, 140), timing(tail, -6, 140), timing(tail, 16, 140), timing(tail, -6, 140), timing(tail, 0, 200)])
            : roll < 0.7
              ? Animated.sequence([
                Animated.parallel([timing(lookX, side, 220), timing(tilt, side * 2.4, 320)]),
                Animated.delay(800),
                Animated.parallel([timing(lookX, 0, 260), timing(tilt, 0, 320)]),
              ])
              : Animated.sequence([timing(perk, 13, 120), timing(perk, -3, 160), timing(perk, 0, 200)]);
          move.start(({ finished }) => { if (finished) fidget(); });
        });
        fidget();
        blink();
      } else if (mood === "listening") {
        breathe(0.02, 1300);
        loop(timing(perk, 12, 160), timing(perk, 0, 240), Animated.delay(1500));
        wag(next.tail - 8, next.tail + 12, 300);
        loop(timing(glow, 1, 700), timing(glow, 0.4, 700));
        blink();
      } else if (mood === "thinking") {
        breathe(0.018, 1100);
        loop(timing(tilt, next.tilt + 3, 1300), timing(tilt, next.tilt - 2, 1300));
        loop(timing(glow, 1, 500), timing(glow, 0.35, 500));
        loop(timing(extra, 1, 1300, Easing.linear), timing(extra, 0, 0));
        blink();
      } else if (mood === "working") {
        loop(
          Animated.parallel([timing(lift, rest - 2.4, 170, Easing.out(Easing.quad)), timing(squash, 1.03, 170)]),
          Animated.parallel([timing(lift, rest, 170, Easing.in(Easing.quad)), timing(squash, 1, 170)]),
          timing(squash, 0.96, 70),
          timing(squash, 1, 110),
        );
        wag(-14, 22, 150);
        loop(timing(perk, 8, 170), timing(perk, -3, 170));
        loop(timing(glow, 1, 220), timing(glow, 0.3, 220));
        loop(timing(lookX, -1.4, 420), Animated.delay(200), timing(lookX, 1.4, 420), Animated.delay(200));
        blink();
      } else if (mood === "happy") {
        loop(timing(lift, rest - 2, 230, Easing.out(Easing.quad)), timing(lift, rest, 230, Easing.in(Easing.quad)));
        wag(-20, 26, 110);
        loop(timing(perk, 9, 190), timing(perk, -3, 190));
        loop(timing(glow, 1, 300), timing(glow, 0.6, 300));
        loop(timing(extra, 1, 1600, Easing.linear), timing(extra, 0, 0));
      } else if (mood === "alert") {
        loop(timing(tilt, next.tilt - 5, 280), timing(tilt, next.tilt + 6, 420), timing(tilt, next.tilt, 280), Animated.delay(900));
        wag(-4, 18, 260);
        loop(timing(glow, 1, 420), timing(glow, 0.4, 420));
        loop(timing(extra, 1, 520), timing(extra, 0, 520));
        blink();
      } else if (mood === "sad") {
        breathe(0.016, 2200);
        blink();
      } else {
        breathe(0.04, 1800);
        loop(timing(extra, 1, 2600, Easing.linear), timing(extra, 0, 0));
      }
      loops.forEach((animation) => animation.start());
    };

    settle.start(({ finished }) => { if (finished) play(); });
    return () => {
      settle.stop();
      loops.forEach((animation) => animation.stop());
      timers.forEach(clearTimeout);
    };
  }, [mood, reduceMotion, lift, lookX, lookY, open, cheer, tilt, ears, perk, tail, squash, glow, extra]);

  useEffect(() => {
    if (hops === 0 || reduceMotion) return;
    const next = FLUFFY_POSES[mood];
    const rest = LIFT[mood];
    const hop = Animated.sequence([
      Animated.parallel([timing(squash, 0.86, 90), timing(cheer, 1, 90)]),
      Animated.parallel([
        timing(squash, 1.08, 200), timing(lift, rest - (figure ? 14 : 5), 240, Easing.out(Easing.quad)), timing(perk, 16, 200),
        Animated.sequence([timing(tail, 26, 90), timing(tail, -18, 90), timing(tail, 26, 90)]),
      ]),
      Animated.parallel([timing(squash, 1, 160), timing(lift, rest, 240, Easing.in(Easing.quad)), timing(perk, -6, 240), timing(tail, next.tail, 240)]),
      timing(squash, 0.9, 70),
      Animated.parallel([spring(squash, 1, 4, 220), spring(perk, 0, 5, 90)]),
      Animated.delay(350),
      timing(cheer, next.eyes === "happy" ? 1 : 0, 220),
    ]);
    hop.start();
    return () => hop.stop();
  }, [hops, mood, figure, reduceMotion, lift, squash, cheer, perk, tail]);

  const scaleX = squash.interpolate({ inputRange: [0.8, 1.2], outputRange: [1.18, 0.82] });
  const degrees = (value: Animated.Value) => value.interpolate({ inputRange: [-360, 360], outputRange: ["-360deg", "360deg"] });
  const counter = (value: Animated.Value) => value.interpolate({ inputRange: [-360, 360], outputRange: ["360deg", "-360deg"] });
  const calm = cheer.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const closed = pose.eyes === "closed";
  const restEyes = pose.eyes === "happy" ? "open" : pose.eyes;
  const restMouth: FluffyMouth = pose.mouth === "grin" ? "smile" : pose.mouth;
  const light = FLUFFY_MOOD_LIGHT[mood];
  const [tagX, tagY] = parts.tagCentre;
  const halo = 11 * unit;
  const eyeLine = placed(kind, [50, FLUFFY_EYE_LINE]);

  const head = (
    <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: percent(placed(kind, HEAD_PIVOT)), transform: [{ rotate: degrees(tilt) }] }]}>
      {parts.ears.map((ear, index) => {
        const swing = { transformOrigin: percent(placed(kind, ear.root)) };
        return (
          <Animated.View key={index} style={[StyleSheet.absoluteFill, swing, { transform: [{ rotate: index === 0 ? degrees(ears) : counter(ears) }] }]}>
            <Animated.View style={[StyleSheet.absoluteFill, swing, { transform: [{ rotate: index === 0 ? degrees(perk) : "0deg" }] }]}>
              <HeadLayer layout={kind}><Shapes shapes={ear.shapes} tones={tones} id={id} /></HeadLayer>
            </Animated.View>
          </Animated.View>
        );
      })}
      <HeadLayer layout={kind}>
        <Defs><Fur id={id} name="fur" tones={tones} /></Defs>
        <Shapes shapes={parts.head} tones={tones} id={id} />
      </HeadLayer>
      {closed ? (
        <HeadLayer layout={kind}><Shapes shapes={parts.eyes.closed} tones={tones} id={id} /></HeadLayer>
      ) : (
        <>
          <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: Animated.multiply(lookX, unit) }, { translateY: Animated.multiply(lookY, unit) }] }]}>
            <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: percent(eyeLine), transform: [{ scaleY: Animated.multiply(open, calm) }] }]}>
              <HeadLayer layout={kind}><Shapes shapes={parts.eyes[restEyes]} tones={tones} id={id} /></HeadLayer>
            </Animated.View>
          </Animated.View>
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: cheer }]}>
            <HeadLayer layout={kind}><Shapes shapes={parts.eyes.happy} tones={tones} id={id} /></HeadLayer>
          </Animated.View>
        </>
      )}
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: calm }]}>
        <HeadLayer layout={kind}><Shapes shapes={parts.mouth[restMouth]} tones={tones} id={id} /></HeadLayer>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: cheer }]}>
        <HeadLayer layout={kind}><Shapes shapes={parts.mouth.grin} tones={tones} id={id} /></HeadLayer>
      </Animated.View>
    </Animated.View>
  );

  const bounce = { transform: [{ translateY: Animated.multiply(lift, unit) }, { scaleX }, { scaleY: squash }] };

  const picture = figure ? (
    <View style={{ width: size, height: size }}>
      <Layer><Shapes shapes={parts.shadow} tones={tones} id={id} /></Layer>
      <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: "50% 94%" }, bounce]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: percent(parts.tailRoot), transform: [{ rotate: counter(tail) }] }]}>
          <Layer><Shapes shapes={parts.tail} tones={tones} id={id} /></Layer>
        </Animated.View>
        <Layer>
          <Defs><Fur id={id} name="bodyFur" tones={tones} /></Defs>
          <Shapes shapes={parts.body} tones={tones} id={id} />
          <Shapes shapes={parts.collar} tones={tones} id={id} />
        </Layer>
        <Animated.View
          style={[styles.abs, {
            left: tagX * unit - halo / 2,
            top: tagY * unit - halo / 2,
            width: halo,
            height: halo,
            borderRadius: halo / 2,
            backgroundColor: light,
            opacity: Animated.multiply(glow, 0.5),
          }]}
        />
        <Layer><Shapes shapes={parts.tag} tones={mood === "idle" ? tones : { ...tones, tag: light }} id={id} /></Layer>
        {head}
      </Animated.View>
      <Marks mood={mood} figure progress={extra} unit={unit} size={size} still={reduceMotion} />
    </View>
  ) : (
    <View style={{ width: size, height: size }}>
      <Layer><Tile id={id} tones={tones} /></Layer>
      <View style={[StyleSheet.absoluteFill, { borderRadius: (size * FLUFFY_TILE_RADIUS) / 100, overflow: "hidden" }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: "50% 84%" }, bounce]}>{head}</Animated.View>
      </View>
      <Marks mood={mood} figure={false} progress={extra} unit={unit} size={size} still={reduceMotion} />
    </View>
  );

  if (!onPress) {
    return <View accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{picture}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        tap();
        setHops((count) => count + 1);
        onPress();
      }}
      hitSlop={8}
    >
      {picture}
    </Pressable>
  );
}

function Marks({ mood, figure, progress, unit, size, still }: { mood: FluffyMood; figure: boolean; progress: Animated.Value; unit: number; size: number; still: boolean }) {
  if (size < 28) return null;
  if (mood === "thinking") {
    const dot = (index: number) => {
      const start = index * 0.22;
      const rise = progress.interpolate({ inputRange: [0, start, start + 0.25, start + 0.5, 1], outputRange: [0, 0, -4, 0, 0], extrapolate: "clamp" });
      const fade = still ? 0.8 : progress.interpolate({ inputRange: [0, start, start + 0.25, 1], outputRange: [0.4, 0.4, 1, 0.4], extrapolate: "clamp" });
      const r = 2.9 * unit;
      return (
        <Animated.View
          key={index}
          style={[styles.abs, {
            left: ((figure ? 78 : 68) + index * 8.4) * unit - r,
            top: (figure ? 9 : 15) * unit - r,
            width: r * 2,
            height: r * 2,
            borderRadius: r,
            backgroundColor: figure ? FLUFFY_MOOD_LIGHT.thinking : "#ffffff",
            opacity: fade,
            transform: [{ translateY: Animated.multiply(rise, unit) }],
          }]}
        />
      );
    };
    return <>{[0, 1, 2].map(dot)}</>;
  }
  if (mood === "alert") {
    const bob = progress.interpolate({ inputRange: [0, 1], outputRange: [0, -3 * unit] });
    const badge = (figure ? 20 : 26) * unit;
    const [x, y] = figure ? [15, 15] : [80, 20];
    return (
      <Animated.View
        style={[styles.abs, styles.center, {
          left: x * unit - badge / 2,
          top: y * unit - badge / 2,
          width: badge,
          height: badge,
          borderRadius: badge / 2,
          backgroundColor: FLUFFY_MOOD_LIGHT.alert,
          transform: [{ translateY: bob }],
        }]}
      >
        <Text style={{ color: "#3A2400", fontWeight: "900", fontSize: badge * 0.72, lineHeight: badge * 0.9 }} allowFontScaling={false}>!</Text>
      </Animated.View>
    );
  }
  if (mood === "sleeping") {
    const z = (index: number) => {
      const shifted = Animated.modulo(Animated.add(progress, index * 0.5), 1);
      const rise = shifted.interpolate({ inputRange: [0, 1], outputRange: [0, -14 * unit] });
      const drift = shifted.interpolate({ inputRange: [0, 1], outputRange: [0, 6 * unit] });
      const fade = still ? (index === 0 ? 0.8 : 0) : shifted.interpolate({ inputRange: [0, 0.2, 0.75, 1], outputRange: [0, 0.9, 0.6, 0] });
      return (
        <Animated.Text
          key={index}
          allowFontScaling={false}
          style={[styles.abs, {
            left: (figure ? 78 : 70) * unit,
            top: (figure ? 12 : 10) * unit,
            color: figure ? "#C9D0FF" : "#ffffff",
            fontWeight: "800",
            fontSize: (10 + index * 3) * unit,
            opacity: fade,
            transform: [{ translateY: rise }, { translateX: drift }],
          }]}
        >
          z
        </Animated.Text>
      );
    };
    return <>{[0, 1].map(z)}</>;
  }
  if (mood === "happy" && figure) {
    const spark = (index: number, left: number, top: number) => {
      const shifted = Animated.modulo(Animated.add(progress, index * 0.33), 1);
      const scale = shifted.interpolate({ inputRange: [0, 0.3, 0.6, 1], outputRange: [0.2, 1, 0.3, 0.2] });
      const fade = still ? 0.8 : shifted.interpolate({ inputRange: [0, 0.3, 0.6, 1], outputRange: [0, 1, 0, 0] });
      const s = 10 * unit;
      return (
        <Animated.View key={index} style={[styles.abs, { left, top, width: s, height: s, opacity: fade, transform: [{ scale }] }]}>
          <Svg width={s} height={s} viewBox="0 0 10 10">
            <Path d="M5 0 Q5.7 4.3 10 5 Q5.7 5.7 5 10 Q4.3 5.7 0 5 Q4.3 4.3 5 0 Z" fill={index === 1 ? FLUFFY_MOOD_LIGHT.happy : "#FFE08A"} />
          </Svg>
        </Animated.View>
      );
    };
    return <>{spark(0, size * 0.04, size * 0.2)}{spark(1, size * 0.88, size * 0.08)}{spark(2, size * 0.9, size * 0.44)}</>;
  }
  return null;
}

const styles = StyleSheet.create({
  abs: { position: "absolute" },
  center: { alignItems: "center", justifyContent: "center" },
});
