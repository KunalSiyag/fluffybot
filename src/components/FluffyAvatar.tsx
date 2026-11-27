import {
  forwardRef,
  memo,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react";
import {
  FLUFFY_EYE_LINE,
  FLUFFY_FUR,
  FLUFFY_LOOKS,
  FLUFFY_MOOD_LIGHT,
  FLUFFY_POSES,
  FLUFFY_TILE_RADIUS,
  FLUFFY_VIEW_BOX,
  fluffyParts,
  fluffyTones,
  headTransform,
  type FluffyCoat,
  type FluffyLook,
  type FluffyMood,
  type FluffyPaint,
  type FluffyShape,
  type FluffyTones,
} from "../../shared/fluffy";

/** Below this the face sits on its tile; from it up the whole puppy is drawn. */
export const FLUFFY_FIGURE_FROM = 72;

const MARKS_FROM = 28;
const BADGE_FROM = 20;
const MOTION_FROM = 20;
const POINTER_REACH = 1.6;

export interface FluffyAvatarHandle {
  blink: () => void;
  hop: () => void;
}

export interface FluffyAvatarProps {
  size?: number;
  color?: string | null;
  coat?: FluffyCoat;
  look?: Pick<FluffyLook, "ears" | "marking">;
  mood?: FluffyMood;
  layout?: "tile" | "figure";
  animated?: boolean;
  trackPointer?: boolean;
  /** An empty or null label hides the picture from assistive technology. */
  label?: string | null;
}

function paintOf(paint: FluffyPaint | undefined, tones: FluffyTones, id: string): string | undefined {
  if (!paint) return undefined;
  if (paint === "fur" || paint === "bodyFur") return `url(#${id}-${paint})`;
  return tones[paint];
}

function Shapes({ shapes, tones, id }: { shapes: readonly FluffyShape[]; tones: FluffyTones; id: string }) {
  return (
    <>
      {shapes.map((shape, index) => {
        const paint = {
          fill: paintOf(shape.fill, tones, id) ?? "none",
          stroke: paintOf(shape.stroke, tones, id),
          strokeWidth: shape.stroke ? shape.strokeWidth : undefined,
          strokeLinecap: shape.stroke ? ("round" as const) : undefined,
          strokeLinejoin: shape.stroke ? ("round" as const) : undefined,
          opacity: shape.opacity,
        };
        if ("path" in shape) return <path key={index} d={shape.path} {...paint} />;
        if ("rect" in shape) {
          const [x, y, width, height, radius] = shape.rect;
          return <rect key={index} x={x} y={y} width={width} height={height} rx={radius} {...paint} />;
        }
        const [cx, cy, rx, ry] = shape.ellipse;
        return <ellipse key={index} cx={cx} cy={cy} rx={rx} ry={ry} transform={shape.rotate ? `rotate(${shape.rotate} ${cx} ${cy})` : undefined} {...paint} />;
      })}
    </>
  );
}

function Fur({ id, name, tones }: { id: string; name: keyof typeof FLUFFY_FUR; tones: FluffyTones }) {
  const { cx, cy, r } = FLUFFY_FUR[name];
  return (
    <radialGradient id={`${id}-${name}`} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r}>
      <stop offset="0" stopColor={tones.furStops[0]} />
      <stop offset="0.6" stopColor={tones.furStops[1]} />
      <stop offset="1" stopColor={tones.furStops[2]} />
    </radialGradient>
  );
}

const origin = ([x, y]: readonly [number, number]): CSSProperties => ({ transformOrigin: `${x}px ${y}px` });

/** Starts each puppy's blink cycle at its own point, so a list of them never blinks as one. */
function blinkOffset(id: string): string {
  let sum = 0;
  for (const character of id) sum += character.charCodeAt(0);
  return `-${(sum % 50) / 10}s`;
}

function Marks({ mood, figure, light }: { mood: FluffyMood; figure: boolean; light: string }) {
  if (mood === "thinking") {
    return (
      <g className="fluffy-dots" fill={figure ? light : "#ffffff"}>
        {[0, 1, 2].map((index) => (
          <circle key={index} cx={(figure ? 78 : 68) + index * 8.4} cy={figure ? 9 : 15} r={2.9} style={{ animationDelay: `${index * 160}ms` }} />
        ))}
      </g>
    );
  }
  if (mood === "sleeping") {
    return (
      <g className="fluffy-zzz" stroke={figure ? "#C9D0FF" : "#ffffff"} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none">
        <path d={figure ? "M78 18 H85 L78 26 H85" : "M70 16 H77 L70 24 H77"} />
        <path d={figure ? "M88 6 H93 L88 12 H93" : "M81 7 H86 L81 13 H86"} style={{ animationDelay: "1.2s" }} />
      </g>
    );
  }
  if (mood === "happy" && figure) {
    const star = "M0 -5 Q0.7 -0.7 5 0 Q0.7 0.7 0 5 Q-0.7 0.7 -5 0 Q-0.7 -0.7 0 -5 Z";
    return (
      <g className="fluffy-sparks">
        {([[10, 24, "#FFE08A", 0], [92, 14, light, 420], [95, 50, "#FFE08A", 840]] as const).map(([x, y, fill, delay]) => (
          <g key={delay} transform={`translate(${x} ${y})`}>
            <path d={star} fill={fill} style={{ animationDelay: `${delay}ms` }} />
          </g>
        ))}
      </g>
    );
  }
  return null;
}

function Badge({ figure }: { figure: boolean }) {
  const [x, y, r] = figure ? [15, 15, 10] : [80, 20, 13];
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="fluffy-badge">
        <circle r={r} fill={FLUFFY_MOOD_LIGHT.alert} />
        <path d={`M0 ${-r * 0.52} L0 ${r * 0.14}`} stroke="#3A2400" strokeWidth={r * 0.3} strokeLinecap="round" />
        <circle cy={r * 0.52} r={r * 0.17} fill="#3A2400" />
      </g>
    </g>
  );
}

function FluffyAvatarComponent(
  {
    size = 44,
    color,
    coat = "snow",
    look = FLUFFY_LOOKS.cursor,
    mood = "idle",
    layout = size >= FLUFFY_FIGURE_FROM ? "figure" : "tile",
    animated = true,
    trackPointer = false,
    label,
  }: FluffyAvatarProps,
  ref: Ref<FluffyAvatarHandle>,
) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const root = useRef<SVGSVGElement>(null);
  const [blinks, setBlinks] = useState(0);
  const [hops, setHops] = useState(0);
  useImperativeHandle(ref, () => ({
    blink: () => setBlinks((count) => count + 1),
    hop: () => setHops((count) => count + 1),
  }));

  const tones = useMemo(() => fluffyTones(color, coat), [color, coat]);
  const parts = useMemo(() => fluffyParts({ ears: look.ears, marking: look.marking }), [look.ears, look.marking]);
  const pose = FLUFFY_POSES[mood];
  const figure = layout === "figure";
  const live = animated && size >= MOTION_FROM;
  const follows = live && trackPointer;

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const reach = (at: number, start: number, length: number) => Math.max(-1, Math.min(1, ((at - start) / length) * 2 - 1)) * POINTER_REACH;
    root.current?.style.setProperty("--px", String(reach(event.clientX, box.left, box.width)));
    root.current?.style.setProperty("--py", String(reach(event.clientY, box.top, box.height)));
  };
  const onPointerLeave = () => {
    root.current?.style.setProperty("--px", "0");
    root.current?.style.setProperty("--py", "0");
  };

  const style = {
    "--tilt": pose.tilt,
    "--ears": pose.ears,
    "--tail": pose.tail,
    "--look-x": pose.look[0],
    "--look-y": pose.look[1],
  } as CSSProperties;

  const blinking = pose.eyes === "open" || pose.eyes === "wide";
  const head = (
    <g transform={headTransform(figure ? "figure" : "face")}>
      <g className="fluffy-head-pose" style={origin([50, 74])}>
        <g className="fluffy-head-sway" style={origin([50, 74])}>
          {parts.ears.map((ear, index) => (
            <g key={index} className="fluffy-ear-pose" data-side={index === 0 ? "l" : "r"} style={origin(ear.root)}>
              <g className="fluffy-ear-twitch" style={origin(ear.root)}>
                <Shapes shapes={ear.shapes} tones={tones} id={id} />
              </g>
            </g>
          ))}
          <Shapes shapes={parts.head} tones={tones} id={id} />
          <g className="fluffy-look">
            <g key={blinks} className={blinks > 0 && blinking ? "fluffy-blink-now" : undefined} style={origin([50, FLUFFY_EYE_LINE])}>
              <g className={blinking ? "fluffy-blink" : undefined} style={{ ...origin([50, FLUFFY_EYE_LINE]), animationDelay: blinkOffset(id) }}>
                <Shapes shapes={parts.eyes[pose.eyes]} tones={tones} id={id} />
              </g>
            </g>
          </g>
          <Shapes shapes={parts.mouth[pose.mouth]} tones={tones} id={id} />
        </g>
      </g>
    </g>
  );

  return (
    <svg
      ref={root}
      className="fluffy"
      width={size}
      height={size}
      viewBox={FLUFFY_VIEW_BOX}
      data-mood={mood}
      data-layout={layout}
      data-live={live ? "" : undefined}
      style={style}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      onPointerMove={follows ? onPointerMove : undefined}
      onPointerLeave={follows ? onPointerLeave : undefined}
    >
      <defs>
        <Fur id={id} name="fur" tones={tones} />
        {figure ? <Fur id={id} name="bodyFur" tones={tones} /> : (
          <>
            <linearGradient id={`${id}-tile`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor={tones.tile[0]} />
              <stop offset="1" stopColor={tones.tile[1]} />
            </linearGradient>
            <radialGradient id={`${id}-glow`} cx="0.5" cy="0.56" r="0.5">
              <stop offset="0" stopColor="#ffffff" stopOpacity="0.26" />
              <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
            <clipPath id={`${id}-clip`}>
              <rect width="100" height="100" rx={FLUFFY_TILE_RADIUS} />
            </clipPath>
          </>
        )}
      </defs>
      {figure ? (
        <>
          <Shapes shapes={parts.shadow} tones={tones} id={id} />
          <g key={hops} className={hops > 0 ? "fluffy-hop-now" : undefined} style={origin([50, 94])}>
            <g className="fluffy-bounce" style={origin([50, 94])}>
              <g className="fluffy-tail-pose" style={origin(parts.tailRoot)}>
                <g className="fluffy-tail-wag" style={origin(parts.tailRoot)}>
                  <Shapes shapes={parts.tail} tones={tones} id={id} />
                </g>
              </g>
              <Shapes shapes={parts.body} tones={tones} id={id} />
              <Shapes shapes={parts.collar} tones={tones} id={id} />
              <Shapes shapes={parts.tag} tones={mood === "idle" ? tones : { ...tones, tag: FLUFFY_MOOD_LIGHT[mood] }} id={id} />
              {head}
            </g>
          </g>
        </>
      ) : (
        <>
          <rect width="100" height="100" rx={FLUFFY_TILE_RADIUS} fill={`url(#${id}-tile)`} />
          <circle cx="50" cy="56" r="44" fill={`url(#${id}-glow)`} />
          <g clipPath={`url(#${id}-clip)`}>
            <g key={hops} className={hops > 0 ? "fluffy-hop-now" : undefined} style={origin([50, 84])}>
              <g className="fluffy-bounce" style={origin([50, 84])}>{head}</g>
            </g>
          </g>
        </>
      )}
      {live && size >= MARKS_FROM && <Marks mood={mood} figure={figure} light={FLUFFY_MOOD_LIGHT[mood]} />}
      {live && mood === "alert" && size >= BADGE_FROM && <Badge figure={figure} />}
    </svg>
  );
}

export const FluffyAvatar = memo(forwardRef(FluffyAvatarComponent));
