/** The Dotbox mark: a box (the agent's computer) holding one dot (the agent), up and to the right as if it is looking
 * at its screen. `tile` is the indigo app tile with a white dot; `line` draws in currentColor for monochrome places. */
export const DOTBOX_INDIGO = "#5B6CFF";

export function DotboxMark({ size = 24, variant = "tile", label, className }: {
  size?: number;
  variant?: "tile" | "line";
  label?: string;
  className?: string;
}) {
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={className} data-dotbox-mark={variant} {...a11y}>
      {variant === "tile" ? (
        <>
          <rect x="2" y="2" width="20" height="20" rx="6" fill={DOTBOX_INDIGO} />
          <circle cx="14" cy="10" r="4" fill="#FFFFFF" />
        </>
      ) : (
        <>
          <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="14" cy="10" r="3" fill="currentColor" />
        </>
      )}
    </svg>
  );
}
