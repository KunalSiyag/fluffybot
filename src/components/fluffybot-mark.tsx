import { FluffyAvatar } from "./FluffyAvatar";

/** The FluffyBot mark: Fluffy's face on the indigo tile, the same picture as the app icon. */
export function FluffyBotMark({ size = 24, label }: { size?: number; label?: string }) {
  return <FluffyAvatar size={size} color="chrome" layout="tile" animated={false} label={label} />;
}
