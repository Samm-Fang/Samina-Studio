import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { ImageEditSelectionMask } from "./imageEditorProcessor";
import {
  createEllipseSelectionMask,
  createLassoSelectionMask,
  createMagicWandSelectionMask,
  createRectSelectionMask,
  renderSelectionOverlayToCanvas,
  type SelectionDrawTool,
} from "./imageEditorSelection";

interface Props {
  width: number;
  height: number;
  activeSelection: ImageEditSelectionMask | null;
  drawTool: SelectionDrawTool;
  wandTolerance: number;
  wandContiguous: boolean;
  /** Preview/working RGBA used by Magic Wand picking. */
  rgbaData: Uint8ClampedArray | null;
  disabled?: boolean;
  onCommitMask: (incoming: ImageEditSelectionMask) => void;
}

type DragState =
  | { kind: "box"; pointerId: number; x0: number; y0: number; x1: number; y1: number }
  | { kind: "lasso"; pointerId: number; points: [number, number][] };

export default function ImageEditorSelectionCanvas({
  width,
  height,
  activeSelection,
  drawTool,
  wandTolerance,
  wandContiguous,
  rgbaData,
  disabled = false,
  onCommitMask,
}: Props) {
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragPreview, setDragPreview] = useState<DragState | null>(null);

  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    if (!activeSelection) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    renderSelectionOverlayToCanvas(canvas, activeSelection);
  }, [activeSelection]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dragRef.current) {
        dragRef.current = null;
        setDragPreview(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const interactive = !disabled && drawTool !== "none";

  const pointAt = (event: ReactPointerEvent<SVGSVGElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [
      clamp((event.clientX - rect.left) / Math.max(rect.width, 1)),
      clamp((event.clientY - rect.top) / Math.max(rect.height, 1)),
    ];
  };

  return (
    <>
      {activeSelection && (
        <canvas
          ref={overlayCanvasRef}
          aria-hidden="true"
          data-testid="image-editor-selection-overlay"
          className="pointer-events-none absolute inset-0 size-full"
        />
      )}
      {interactive && (
        <svg
          aria-hidden="true"
          data-testid="image-editor-selection-canvas"
          className="absolute inset-0 z-10 size-full touch-none cursor-crosshair"
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          onPointerDown={(event) => {
            if (event.button !== 0 || dragRef.current) return;
            event.stopPropagation();
            const [nx, ny] = pointAt(event);
            if (drawTool === "wand") {
              if (!rgbaData) return;
              const mask = createMagicWandSelectionMask(
                rgbaData,
                width,
                height,
                nx,
                ny,
                wandTolerance,
                wandContiguous,
              );
              if (mask) onCommitMask(mask);
              return;
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            if (drawTool === "lasso") {
              const state: DragState = { kind: "lasso", pointerId: event.pointerId, points: [[nx, ny]] };
              dragRef.current = state;
              setDragPreview(state);
            } else {
              const state: DragState = {
                kind: "box",
                pointerId: event.pointerId,
                x0: nx,
                y0: ny,
                x1: nx,
                y1: ny,
              };
              dragRef.current = state;
              setDragPreview(state);
            }
          }}
          onPointerMove={(event) => {
            const current = dragRef.current;
            if (!current || current.pointerId !== event.pointerId) return;
            event.stopPropagation();
            const [nx, ny] = pointAt(event);
            if (current.kind === "lasso") {
              const last = current.points[current.points.length - 1];
              if (Math.hypot((nx - last[0]) * width, (ny - last[1]) * height) < 1.5) return;
              const next: DragState = {
                ...current,
                points: [...current.points, [nx, ny]],
              };
              dragRef.current = next;
              setDragPreview(next);
            } else {
              const next: DragState = { ...current, x1: nx, y1: ny };
              dragRef.current = next;
              setDragPreview(next);
            }
          }}
          onPointerUp={(event) => {
            const current = dragRef.current;
            if (!current || current.pointerId !== event.pointerId) return;
            event.stopPropagation();
            const [nx, ny] = pointAt(event);
            dragRef.current = null;
            setDragPreview(null);

            let mask: ImageEditSelectionMask | null = null;
            if (current.kind === "lasso") {
              const pts = [...current.points, [nx, ny]] as [number, number][];
              mask = createLassoSelectionMask(width, height, pts);
            } else if (drawTool === "ellipse") {
              mask = createEllipseSelectionMask(width, height, current.x0, current.y0, nx, ny);
            } else {
              mask = createRectSelectionMask(width, height, current.x0, current.y0, nx, ny);
            }
            if (mask) onCommitMask(mask);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragPreview(null);
          }}
          onLostPointerCapture={() => {
            dragRef.current = null;
            setDragPreview(null);
          }}
        >
          {dragPreview?.kind === "box" && (() => {
            const x = Math.min(dragPreview.x0, dragPreview.x1) * width;
            const y = Math.min(dragPreview.y0, dragPreview.y1) * height;
            const w = Math.abs(dragPreview.x1 - dragPreview.x0) * width;
            const h = Math.abs(dragPreview.y1 - dragPreview.y0) * height;
            const sw = Math.max(1, Math.min(width, height) * 0.004);
            if (drawTool === "ellipse") {
              return (
                <ellipse
                  cx={x + w / 2}
                  cy={y + h / 2}
                  rx={w / 2}
                  ry={h / 2}
                  fill="rgba(230, 68, 44, 0.14)"
                  stroke="#ffffff"
                  strokeWidth={sw}
                  strokeDasharray={`${sw * 3} ${sw * 2}`}
                  pointerEvents="none"
                />
              );
            }
            return (
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                fill="rgba(230, 68, 44, 0.14)"
                stroke="#ffffff"
                strokeWidth={sw}
                strokeDasharray={`${sw * 3} ${sw * 2}`}
                pointerEvents="none"
              />
            );
          })()}
          {dragPreview?.kind === "lasso" && dragPreview.points.length >= 2 && (() => {
            const sw = Math.max(1, Math.min(width, height) * 0.004);
            const pts = dragPreview.points.map(([px, py]) => `${px * width},${py * height}`).join(" ");
            return (
              <polygon
                points={pts}
                fill="rgba(230, 68, 44, 0.14)"
                stroke="#ffffff"
                strokeWidth={sw}
                strokeDasharray={`${sw * 3} ${sw * 2}`}
                pointerEvents="none"
              />
            );
          })()}
        </svg>
      )}
    </>
  );
}
