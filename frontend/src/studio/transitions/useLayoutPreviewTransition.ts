import { useCallback, useEffect, useRef, useState } from "react";
import { useSettingsStore } from "../../stores/settingsStore";
import {
  captureLayoutTransitionSnapshot,
  type LayoutObjectEdgeRegion,
  type Quad2D,
  type RgbColor,
} from "../layoutPreviewProjection";
import {
  LAYOUT_TO_PREVIEW_TOTAL_MS,
  PREVIEW_TO_LAYOUT_BLUR_MS,
} from "./constants";
import "./layoutPreviewTransition.css";

export type ViewportViewMode = "layout" | "preview";

export interface ToPreviewTransitionState {
  id: number;
  direction: "to-preview";
  phase: "start" | "active";
  warpMatrix: string;
  containerWidth: number;
  containerHeight: number;
  srcQuad: Quad2D;
  dstQuad: Quad2D;
  plateEdgeColor: RgbColor;
  objectEdges: readonly LayoutObjectEdgeRegion[];
}

export interface ToLayoutTransitionState {
  id: number;
  direction: "to-layout";
  phase: "start" | "active";
}

export type LayoutPreviewTransitionState =
  | ToPreviewTransitionState
  | ToLayoutTransitionState
  | null;

const IDENTITY_MATRIX_3D = "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)";

function offsetQuad(quad: Quad2D, ox: number, oy: number): Quad2D {
  return [
    { x: quad[0].x + ox, y: quad[0].y + oy },
    { x: quad[1].x + ox, y: quad[1].y + oy },
    { x: quad[2].x + ox, y: quad[2].y + oy },
    { x: quad[3].x + ox, y: quad[3].y + oy },
  ];
}

/**
 * Self-contained transition state machine for switching between 2D Layout and 3D Preview:
 * - Layout -> 3D Preview: 420ms GPU matrix3d perspective warp + synchronous t=0 3D glitch/streak VFX.
 * - 3D Preview -> Layout: clean 300ms (0.3s) blur fade-in only.
 * - Respects both the user setting (`enableViewTransitionAnimations`) and OS `prefers-reduced-motion`.
 */
export function useLayoutPreviewTransition(
  currentView: ViewportViewMode,
  setView: (mode: ViewportViewMode) => void,
) {
  const enableViewTransitionAnimations = useSettingsStore(
    (s) => s.enableViewTransitionAnimations,
  );
  const boundaryRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const [transition, setTransition] = useState<LayoutPreviewTransitionState>(null);

  const clearTransition = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setTransition(null);
  }, []);

  useEffect(() => clearTransition, [clearTransition]);

  const switchView = useCallback(
    (nextMode: ViewportViewMode) => {
      if (nextMode === currentView) return;
      clearTransition();

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const boundary = boundaryRef.current;
      if (!enableViewTransitionAnimations || prefersReducedMotion || !boundary) {
        setView(nextMode);
        return;
      }

      if (nextMode === "preview") {
        // Capture live 2D plate quad & 3D camera homography while Layout SVG is mounted
        const containerRect = boundary.getBoundingClientRect();
        const snap = captureLayoutTransitionSnapshot(containerRect);
        setView("preview");
        if (!snap) return;

        const srcQuad = offsetQuad(snap.srcQuad, snap.svgOffsetX, snap.svgOffsetY);
        const dstQuad = offsetQuad(snap.dstQuad, snap.svgOffsetX, snap.svgOffsetY);
        const id = Date.now();
        setTransition({
          id,
          direction: "to-preview",
          phase: "start",
          warpMatrix: snap.matrix3d,
          containerWidth: snap.containerWidth,
          containerHeight: snap.containerHeight,
          srcQuad,
          dstQuad,
          plateEdgeColor: snap.plateEdgeColor,
          objectEdges: snap.objectEdges,
        });
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = window.requestAnimationFrame(() => {
            rafRef.current = null;
            setTransition((prev) =>
              prev && prev.id === id ? { ...prev, phase: "active" } : prev,
            );
          });
        });
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setTransition((prev) => (prev && prev.id === id ? null : prev));
        }, LAYOUT_TO_PREVIEW_TOTAL_MS);
      } else {
        // 3D Preview -> Layout: clean 300ms blur fade-in
        setView("layout");
        const id = Date.now();
        setTransition({
          id,
          direction: "to-layout",
          phase: "start",
        });
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = window.requestAnimationFrame(() => {
            rafRef.current = null;
            setTransition((prev) =>
              prev && prev.id === id ? { ...prev, phase: "active" } : prev,
            );
          });
        });
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setTransition((prev) => (prev && prev.id === id ? null : prev));
        }, PREVIEW_TO_LAYOUT_BLUR_MS + 24);
      }
    },
    [clearTransition, currentView, enableViewTransitionAnimations, setView],
  );

  const isWarpingToPreview = transition?.direction === "to-preview";
  const layoutWarpTransform = isWarpingToPreview
    ? transition.phase === "active"
      ? transition.warpMatrix
      : IDENTITY_MATRIX_3D
    : undefined;

  return {
    boundaryRef,
    transition,
    switchView,
    isWarpingToPreview,
    layoutWarpTransform,
  };
}
