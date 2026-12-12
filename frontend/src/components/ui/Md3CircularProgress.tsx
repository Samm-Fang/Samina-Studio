import type { CSSProperties } from "react";

export interface Md3CircularProgressProps {
  /** Pixel diameter of the indicator (default 24). */
  size?: number;
  /** Stroke thickness in the 48×48 viewBox (default 4.2, thicker for tiny spinners). */
  strokeWidth?: number;
  /** Render the subtle MD3 circular track behind the active arc. */
  showTrack?: boolean;
  /** Extra classes (e.g. text color, margins, test selectors). */
  className?: string;
  style?: CSSProperties;
  "data-testid"?: string;
}

/**
 * Classic Material Design 3 indeterminate circular progress indicator.
 * Outer SVG rotates continuously while the active rounded arc expands and
 * contracts with Material cubic-bezier easing.
 */
export default function Md3CircularProgress({
  size = 24,
  strokeWidth,
  showTrack = false,
  className = "",
  style,
  "data-testid": testId,
}: Md3CircularProgressProps) {
  const resolvedStroke = strokeWidth ?? (size <= 16 ? 5.2 : size <= 24 ? 4.4 : 4);
  return (
    <svg
      data-testid={testId}
      aria-hidden="true"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="none"
      className={`md3-circular-progress-svg shrink-0 ${className}`.trim()}
      style={style}
    >
      {showTrack && (
        <circle
          cx="24"
          cy="24"
          r="18"
          stroke="currentColor"
          strokeWidth={resolvedStroke}
          strokeOpacity="0.16"
        />
      )}
      <circle
        cx="24"
        cy="24"
        r="18"
        stroke="currentColor"
        strokeWidth={resolvedStroke}
        strokeLinecap="round"
        className="md3-circular-progress-arc"
      />
    </svg>
  );
}
