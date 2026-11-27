import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cn } from "@/lib/cn";
import { moodForState, type MascotHandle, type BotColor, type MascotMotion, type MascotState } from "@/lib/mascot";
import { FluffyAvatar, type FluffyAvatarHandle } from "./FluffyAvatar";
import { avatarCropRadius, botAvatarProfile, clampAvatarFocus, clampAvatarZoom, type BotAvatarCrop, type MascotFaceColor } from "../../shared/bot-avatar";
import { fluffyCoat, fluffyLook } from "../../shared/fluffy";
import { isHalloweenBody, type BotBodyId } from "../../shared/bot-body";
import { useHalloweenDressed, wornBody } from "@/lib/halloween-dress";
import { CarvedAvatar } from "./CarvedAvatar";

interface MotionBeats
  extends Partial<
    Record<Exclude<MascotMotion, "none">, { state?: MascotState; blink?: boolean; hop?: boolean }>
  > {}

const MOTION_BEAT: MotionBeats = {
  arrive: { state: "happy", hop: true },
  switch: { blink: true },
  customize: { state: "proud", blink: true },
  alert: { state: "alerting" },
  thinking: { state: "thinking" },
  working: { state: "working" },
  launch: { state: "loading" },
  success: { state: "happy", blink: true },
  celebrate: { state: "celebrate", hop: true },
  blink: { blink: true },
  surprise: { state: "surprised", blink: true },
  failure: { state: "sad" },
};

const MOTION_BEAT_MS = 1400;

export type MascotAvatarHandle = MascotHandle;

export type MascotAvatarProps = {
  color: BotColor;
  state?: MascotState;
  size?: number;
  label?: string;
  motion?: MascotMotion;
  motionKey?: number;
  trackPointer?: boolean;
  animated?: boolean;
  bodyId?: BotBodyId;
  faceColor?: MascotFaceColor | null;
};

function FluffyAvatarComponent(props: MascotAvatarProps, ref: React.Ref<MascotAvatarHandle>) {
  const { bodyId, color, size, state, motion, motionKey, trackPointer, animated, label } = props;
  if (isHalloweenBody(bodyId)) {
    return (
      <CarvedAvatar
        ref={ref}
        body={bodyId}
        color={color}
        faceColor={props.faceColor}
        size={size}
        state={state}
        motion={motion}
        motionKey={motionKey}
        trackPointer={trackPointer}
        animated={animated}
        label={label}
      />
    );
  }
  return <PuppyAvatar ref={ref} {...props} />;
}

function PuppyAvatarComponent(
  {
    color,
    state = "idle",
    size = 44,
    label,
    motion = "none",
    motionKey = 0,
    trackPointer = true,
    animated = true,
    bodyId,
    faceColor,
  }: MascotAvatarProps,
  ref: React.Ref<MascotAvatarHandle>,
) {
  const inner = useRef<FluffyAvatarHandle>(null);
  useImperativeHandle(ref, () => ({
    blink: () => inner.current?.blink(),
    spin: () => inner.current?.hop(),
    setExpression: () => undefined,
  }));

  const [beatState, setBeatState] = useState<MascotState | null>(null);
  useEffect(() => {
    if (motion === "none" || !animated) return;
    const beat = MOTION_BEAT[motion];
    if (!beat) return;
    if (beat.blink) inner.current?.blink();
    if (beat.hop) inner.current?.hop();
    if (!beat.state) return;
    setBeatState(beat.state);
    const timer = setTimeout(() => setBeatState(null), MOTION_BEAT_MS);
    return () => clearTimeout(timer);
  }, [motion, motionKey, animated]);

  return (
    <FluffyAvatar
      ref={inner}
      size={size}
      color={color}
      coat={fluffyCoat(faceColor)}
      look={fluffyLook(bodyId)}
      mood={moodForState(beatState ?? state)}
      animated={animated}
      trackPointer={trackPointer}
      label={label}
    />
  );
}

const PuppyAvatar = forwardRef(PuppyAvatarComponent);

export const MascotAvatar = memo(forwardRef(FluffyAvatarComponent));

export type BotAvatarProps = Omit<MascotAvatarProps, "color"> & {
  bot: {
    name?: string;
    color: BotColor;
    avatarUrl?: string | null;
    avatarCrop?: BotAvatarCrop;
    avatarZoom?: number;
    avatarFocusX?: number;
    avatarFocusY?: number;
    mascotBody?: BotBodyId | null;
    mascotFaceColor?: MascotFaceColor | null;
  };
};

export type BotAvatarOutcome = "flatImage" | "gradientMascot";

export function resolveBotAvatarOutcome(params: {
  avatarCrop: BotAvatarCrop;
  hasUrl: boolean;
  imageFailed: boolean;
}): BotAvatarOutcome {
  const { avatarCrop, hasUrl, imageFailed } = params;
  if (!hasUrl) return "gradientMascot";
  if (avatarCrop === "mascot") return "gradientMascot";
  if (imageFailed) return "gradientMascot";
  return "flatImage";
}

export function BotAvatar({ bot, size = 44, label, ...mascotProps }: BotAvatarProps) {
  const profile = botAvatarProfile(bot);
  const dressed = useHalloweenDressed();
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => setImageFailed(false), [profile.avatarUrl]);

  const outcome = resolveBotAvatarOutcome({
    avatarCrop: profile.avatarCrop,
    hasUrl: Boolean(profile.avatarUrl),
    imageFailed,
  });

  if (outcome !== "flatImage") {
    return (
      <MascotAvatar
        bodyId={wornBody(bot.mascotBody, bot.color, dressed)}
        {...mascotProps}
        color={bot.color}
        faceColor={bot.mascotFaceColor}
        size={size}
        label={label ?? bot.name}
      />
    );
  }

  const radius = avatarCropRadius(profile.avatarCrop);
  const zoom = clampAvatarZoom(bot.avatarZoom ?? 1);
  const focusX = clampAvatarFocus(bot.avatarFocusX ?? 0.5);
  const focusY = clampAvatarFocus(bot.avatarFocusY ?? 0.5);
  const origin = `${focusX * 100}% ${focusY * 100}%`;
  return (
    <span
      className="relative block shrink-0 overflow-hidden bg-raised"
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <img
        src={profile.avatarUrl}
        alt={label ?? (bot.name ? `${bot.name} avatar` : "Bot avatar")}
        width={size}
        height={size}
        draggable={false}
        onError={() => setImageFailed(true)}
        className="block size-full max-w-none object-cover"
        style={{
          width: size,
          height: size,
          objectPosition: origin,
          transform: zoom === 1 ? undefined : `scale(${zoom})`,
          transformOrigin: origin,
        }}
      />
    </span>
  );
}

export function InitialsAvatar({
  initials,
  avatarUrl,
  size = 32,
  fallback,
  fontSize,
  className,
}: {
  initials: string;
  avatarUrl?: string;
  size?: number;
  className?: string;
  /** drawn instead of the initials, for a person with no name or email to take them from */
  fallback?: ReactNode;
  fontSize?: number;
}) {
  // A picture that is gone (a restored backup carries the address, not the file) falls back to the initials.
  const [failed, setFailed] = useState<string | null>(null);
  if (avatarUrl && failed !== avatarUrl) {
    return <img src={avatarUrl} alt="" onError={() => setFailed(avatarUrl)} className={cn("shrink-0 rounded-full object-cover", className)} style={{ width: size, height: size }} />;
  }
  return (
    <div
      className={cn("flex shrink-0 items-center justify-center rounded-full bg-raised text-ink-secondary font-medium", className)}
      style={{ width: size, height: size, fontSize: fontSize ?? size * 0.38 }}
    >
      {fallback ?? initials}
    </div>
  );
}
