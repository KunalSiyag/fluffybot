import { memo } from "react";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { colors } from "../theme";
import { iconParts, type IconName } from "./icons";

export type { IconName } from "./icons";

const STROKE = 1.8;
const TINT = 0.22;

export const Icon = memo(function Icon({ name, size = 22, color = colors.text }: { name: IconName; size?: number; color?: string }) {
  const { parts, solid } = iconParts(name);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {parts.map((part, index) => {
        if ("dot" in part) return <Circle key={index} cx={part.dot[0]} cy={part.dot[1]} r={part.dot[2]} fill={color} />;
        const fill = solid && part.fill ? color : "none";
        const shared = { stroke: color, strokeWidth: STROKE, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill, fillOpacity: TINT };
        if ("circle" in part) return <Circle key={index} cx={part.circle[0]} cy={part.circle[1]} r={part.circle[2]} {...shared} />;
        if ("rect" in part) return <Rect key={index} x={part.rect[0]} y={part.rect[1]} width={part.rect[2]} height={part.rect[3]} rx={part.rect[4]} {...shared} />;
        return <Path key={index} d={part.d} {...shared} />;
      })}
    </Svg>
  );
});
