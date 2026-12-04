import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { MAX_BRUSH_POINTS, type ImageEditBrushStroke } from "./imageEditorBrush";

export type BrushCanvasTool = ImageEditBrushStroke["mode"] | "eyedropper";

interface Props {
  width: number;
  height: number;
  brush: Omit<ImageEditBrushStroke, "points">;
  /** Active UI mode (supports eyedropper in addition to paint/erase/fill/blur). */
  toolMode?: BrushCanvasTool;
  /** Straight-line drawing toggle (Shift key also activates straight line). */
  straightLine?: boolean;
  onStroke: (stroke: ImageEditBrushStroke) => void;
  onPickColor?: (xNorm: number, yNorm: number) => void;
}

export default function ImageEditorBrushCanvas({
  width,
  height,
  brush,
  toolMode,
  straightLine = false,
  onStroke,
  onPickColor,
}: Props) {
  const effectiveTool: BrushCanvasTool = toolMode ?? brush.mode;
  const gesture = useRef<{
    pointerId: number;
    stroke: ImageEditBrushStroke;
    isLine: boolean;
  } | null>(null);
  const [trace, setTrace] = useState<ImageEditBrushStroke | null>(null);
  const [hoverPoint, setHoverPoint] = useState<[number, number] | null>(null);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && gesture.current) {
        gesture.current = null;
        setTrace(null);
      }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, []);

  const pointAt = (event: PointerEvent<SVGSVGElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    const normalize = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 65535) / 65535;
    return [
      normalize((event.clientX - rect.left) / Math.max(rect.width, 1)),
      normalize((event.clientY - rect.top) / Math.max(rect.height, 1)),
    ];
  };

  const addPoint = (event: PointerEvent<SVGSVGElement>, stroke: ImageEditBrushStroke, isLine: boolean) => {
    const point = pointAt(event);
    if (isLine) {
      stroke.points = [stroke.points[0], point];
      return;
    }
    const previous = stroke.points[stroke.points.length - 1];
    if (previous[0] === point[0] && previous[1] === point[1]) return;
    if (stroke.points.length === MAX_BRUSH_POINTS) {
      stroke.points = stroke.points.filter((_, index) => index % 2 === 0);
    }
    stroke.points.push(point);
  };

  const cursorDiameter = Math.max(2, brush.diameter * Math.min(width, height));
  const cursorStrokeW = Math.max(0.8, Math.min(width, height) * 0.0025);
  const showBrushRing =
    hoverPoint !== null &&
    (effectiveTool === "paint" || effectiveTool === "erase" || effectiveTool === "blur");

  return (
    <svg
      aria-hidden="true"
      data-testid="image-editor-brush-canvas"
      className="absolute inset-0 size-full touch-none cursor-crosshair"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      onPointerDown={event => {
        if (event.button !== 0 || gesture.current) return;
        event.stopPropagation();
        const pt = pointAt(event);
        if (effectiveTool === "eyedropper" || event.altKey) {
          onPickColor?.(pt[0], pt[1]);
          return;
        }
        if (effectiveTool === "fill") {
          onStroke({ ...brush, mode: "fill", points: [pt] });
          return;
        }
        const isLine = straightLine || event.shiftKey;
        const stroke: ImageEditBrushStroke = {
          ...brush,
          mode: effectiveTool,
          points: [pt],
        };
        gesture.current = { pointerId: event.pointerId, stroke, isLine };
        event.currentTarget.setPointerCapture(event.pointerId);
        setTrace(stroke);
      }}
      onPointerMove={event => {
        const pt = pointAt(event);
        setHoverPoint(pt);
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        addPoint(event, gesture.current.stroke, gesture.current.isLine);
        setTrace({ ...gesture.current.stroke, points: [...gesture.current.stroke.points] });
      }}
      onPointerLeave={() => {
        setHoverPoint(null);
      }}
      onPointerUp={event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const { stroke, isLine } = gesture.current;
        gesture.current = null;
        setTrace(null);
        addPoint(event, stroke, isLine);
        onStroke(stroke);
      }}
      onPointerCancel={() => {
        gesture.current = null;
        setTrace(null);
      }}
      onLostPointerCapture={() => {
        gesture.current = null;
        setTrace(null);
      }}
    >
      {trace && (() => {
        const points = trace.points.map(([x, y]) => `${x * width},${y * height}`);
        const diameter = Math.max(1.5, trace.diameter * Math.min(width, height));
        const cap = trace.shape === "square" ? "square" : "round";
        const previewOpacity =
          trace.mode === "paint"
            ? Math.max(0.2, (trace.opacity ?? 1) * 0.8)
            : trace.mode === "blur"
              ? 0.35
              : 0.4;
        const strokeColor =
          trace.mode === "paint"
            ? trace.color
            : trace.mode === "blur"
              ? "#99b2c9"
              : "var(--studio-text)";
        return (
          <polyline
            points={[...points, points[points.length - 1]].join(" ")}
            fill="none"
            stroke={strokeColor}
            strokeWidth={diameter}
            strokeLinecap={cap}
            strokeLinejoin={cap === "square" ? "miter" : "round"}
            opacity={previewOpacity}
            pointerEvents="none"
          />
        );
      })()}

      {showBrushRing && hoverPoint && (() => {
        const cx = hoverPoint[0] * width;
        const cy = hoverPoint[1] * height;
        const r = cursorDiameter / 2;
        if (brush.shape === "square") {
          return (
            <g pointerEvents="none">
              <rect
                x={cx - r}
                y={cy - r}
                width={cursorDiameter}
                height={cursorDiameter}
                fill="none"
                stroke="#000000"
                strokeWidth={cursorStrokeW * 2}
                opacity={0.55}
              />
              <rect
                x={cx - r}
                y={cy - r}
                width={cursorDiameter}
                height={cursorDiameter}
                fill="none"
                stroke="#ffffff"
                strokeWidth={cursorStrokeW}
                opacity={0.95}
              />
            </g>
          );
        }
        return (
          <g pointerEvents="none">
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke="#000000"
              strokeWidth={cursorStrokeW * 2}
              opacity={0.55}
            />
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke="#ffffff"
              strokeWidth={cursorStrokeW}
              opacity={0.95}
            />
          </g>
        );
      })()}
    </svg>
  );
}
