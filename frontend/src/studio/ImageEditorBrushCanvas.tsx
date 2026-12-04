import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { MAX_BRUSH_POINTS, type ImageEditBrushStroke } from "./imageEditorBrush";

interface Props {
  width: number;
  height: number;
  brush: Omit<ImageEditBrushStroke, "points">;
  onStroke: (stroke: ImageEditBrushStroke) => void;
}

export default function ImageEditorBrushCanvas({ width, height, brush, onStroke }: Props) {
  const gesture = useRef<{ pointerId: number; stroke: ImageEditBrushStroke } | null>(null);
  const [trace, setTrace] = useState<ImageEditBrushStroke | null>(null);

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
    return [normalize((event.clientX - rect.left) / Math.max(rect.width, 1)),
      normalize((event.clientY - rect.top) / Math.max(rect.height, 1))];
  };

  const addPoint = (event: PointerEvent<SVGSVGElement>, stroke: ImageEditBrushStroke) => {
    const point = pointAt(event);
    const previous = stroke.points[stroke.points.length - 1];
    if (previous[0] === point[0] && previous[1] === point[1]) return;
    if (stroke.points.length === MAX_BRUSH_POINTS) {
      stroke.points = stroke.points.filter((_, index) => index % 2 === 0);
    }
    stroke.points.push(point);
  };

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
        const stroke = { ...brush, points: [pointAt(event)] };
        gesture.current = { pointerId: event.pointerId, stroke };
        event.currentTarget.setPointerCapture(event.pointerId);
        setTrace(stroke);
      }}
      onPointerMove={event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        addPoint(event, gesture.current.stroke);
        setTrace({ ...gesture.current.stroke });
      }}
      onPointerUp={event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const { stroke } = gesture.current;
        gesture.current = null;
        setTrace(null);
        addPoint(event, stroke);
        onStroke(stroke);
      }}
      onPointerCancel={() => { gesture.current = null; setTrace(null); }}
      onLostPointerCapture={() => { gesture.current = null; setTrace(null); }}
    >
      {trace && (() => {
        const points = trace.points.map(([x, y]) => `${x * width},${y * height}`);
        const diameter = Math.max(1.5, trace.diameter * Math.min(width, height));
        return (
          <polyline
            points={[...points, points[points.length - 1]].join(" ")}
            fill="none"
            stroke={trace.mode === "paint" ? trace.color : "var(--studio-text)"}
            strokeWidth={diameter}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={trace.mode === "paint" ? 0.8 : 0.4}
            pointerEvents="none"
          />
        );
      })()}
    </svg>
  );
}
