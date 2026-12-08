import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  createFallbackBedGeometry,
  createFallbackBedOutline2D,
  extractBedTopOutline2D,
  prepareNativeBedGeometry,
} from "../components/bedPlatformGeometry";
import {
  LAYOUT_TO_PREVIEW_CLEAR_MS,
  LAYOUT_TO_PREVIEW_TOTAL_MS,
  LAYOUT_TO_PREVIEW_WARP_MS,
  PREVIEW_TO_LAYOUT_BLUR_MS,
  useLayoutPreviewTransition,
} from "../studio/transitions";
import { act, renderHook } from "@testing-library/react";
import { useSettingsStore } from "../stores/settingsStore";
import {
  computeCanonicalBedQuadNormalized,
  computeQuadHomographyMatrix3d,
  isSaneFrontFacingQuad,
  type Quad2D,
} from "../studio/layoutPreviewProjection";

function applyCssMatrix3d(matrix3d: string, x: number, y: number): { x: number; y: number } {
  const nums = matrix3d
    .replace(/^matrix3d\(/, "")
    .replace(/\)$/, "")
    .split(",")
    .map(Number);
  // Column-major 4x4 CSS matrix3d
  const ox = nums[0] * x + nums[4] * y + nums[12];
  const oy = nums[1] * x + nums[5] * y + nums[13];
  const ow = nums[3] * x + nums[7] * y + nums[15];
  return { x: ox / ow, y: oy / ow };
}

describe("2D Layout real 3D bed outline & Layout <-> 3D projective warp", () => {
  it("extracts the exact top silhouette including rear tab from 3D bed geometry", () => {
    const geom = createFallbackBedGeometry(256, 256);
    const extracted = extractBedTopOutline2D(geom, 256, 256, "slicer-native");
    const fallback = createFallbackBedOutline2D(256, 256);
    geom.dispose();

    expect(extracted.source).toBe("slicer-native");
    expect(extracted.svgPath.startsWith("M ")).toBe(true);
    expect(extracted.svgPath.endsWith("Z")).toBe(true);
    // Rear locator tab extends beyond printable y = 0 into negative SVG Y
    expect(extracted.bounds.minY).toBeLessThan(-5);
    expect(fallback.bounds.minY).toBeLessThan(-5);
    expect(extracted.bounds.maxX).toBeGreaterThanOrEqual(255);
    expect(extracted.bounds.maxY).toBeGreaterThanOrEqual(255);
  });

  it("extracts asymmetric native STL notches/tabs accurately after prepareNativeBedGeometry", () => {
    const shape = new THREE.Shape();
    shape.moveTo(-128, -128);
    shape.lineTo(128, -128);
    shape.lineTo(128, 128);
    shape.lineTo(40, 128);
    shape.lineTo(40, 146); // Prominent rear ear
    shape.lineTo(-40, 146);
    shape.lineTo(-40, 128);
    shape.lineTo(-128, 128);
    shape.closePath();

    const raw = new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false });
    const prepared = prepareNativeBedGeometry(raw, 256, 256);
    const outline = extractBedTopOutline2D(prepared, 256, 256, "slicer-native");
    raw.dispose();
    prepared.dispose();

    expect(outline.bounds.minY).toBeLessThan(-12);
    expect(outline.bounds.minX).toBeCloseTo(0, 0);
    expect(outline.bounds.maxX).toBeCloseTo(256, 0);
  });

  it("solves an exact projective matrix3d homography from 2D plate quad to 3D camera quad", () => {
    const dstNorm = computeCanonicalBedQuadNormalized(256, 256, 1.5, 45);
    expect(dstNorm).not.toBeNull();
    expect(isSaneFrontFacingQuad(dstNorm!)).toBe(true);

    const src: Quad2D = [
      { x: 180, y: 60 },
      { x: 620, y: 60 },
      { x: 620, y: 500 },
      { x: 180, y: 500 },
    ];
    const dst: Quad2D = [
      { x: dstNorm![0].x * 900, y: dstNorm![0].y * 600 },
      { x: dstNorm![1].x * 900, y: dstNorm![1].y * 600 },
      { x: dstNorm![2].x * 900, y: dstNorm![2].y * 600 },
      { x: dstNorm![3].x * 900, y: dstNorm![3].y * 600 },
    ];

    const matrix3d = computeQuadHomographyMatrix3d(src, dst);
    expect(matrix3d).not.toBeNull();
    for (let i = 0; i < 4; i += 1) {
      const mapped = applyCssMatrix3d(matrix3d!, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(dst[i].x, 2);
      expect(mapped.y).toBeCloseTo(dst[i].y, 2);
    }
  });

  it("accelerates Layout -> 3D Preview by >= 30% and uses a 300ms blur fade-in for 3D -> Layout", () => {
    // Previously 640ms total / 450ms clear -> >= 30% faster means <= 448ms total
    expect(LAYOUT_TO_PREVIEW_TOTAL_MS).toBeLessThanOrEqual(448);
    expect(LAYOUT_TO_PREVIEW_WARP_MS).toBeLessThanOrEqual(200);
    expect(LAYOUT_TO_PREVIEW_CLEAR_MS).toBeLessThanOrEqual(350);
    expect(LAYOUT_TO_PREVIEW_CLEAR_MS).toBeLessThan(LAYOUT_TO_PREVIEW_TOTAL_MS);
    expect(PREVIEW_TO_LAYOUT_BLUR_MS).toBe(300);
  });

  it("skips view transition animations when disabled in settings and uses blur-only for preview -> layout", () => {
    const prevSetting = useSettingsStore.getState().enableViewTransitionAnimations;
    try {
      let currentView: "layout" | "preview" = "preview";
      const setView = (next: "layout" | "preview") => {
        currentView = next;
      };

      // 1. Enabled: preview -> layout enters blur-only to-layout transition
      useSettingsStore.setState({ enableViewTransitionAnimations: true });
      const { result, unmount } = renderHook(() =>
        useLayoutPreviewTransition(currentView, setView),
      );
      const boundary = document.createElement("div");
      (result.current.boundaryRef as { current: HTMLDivElement | null }).current = boundary;

      act(() => {
        result.current.switchView("layout");
      });
      expect(currentView).toBe("layout");
      expect(result.current.transition?.direction).toBe("to-layout");
      expect(result.current.isWarpingToPreview).toBe(false);
      expect(result.current.layoutWarpTransform).toBeUndefined();
      unmount();

      // 2. Disabled in settings: switches immediately without transition state
      currentView = "preview";
      useSettingsStore.setState({ enableViewTransitionAnimations: false });
      const disabledHook = renderHook(() =>
        useLayoutPreviewTransition(currentView, setView),
      );
      (disabledHook.result.current.boundaryRef as { current: HTMLDivElement | null }).current =
        boundary;
      act(() => {
        disabledHook.result.current.switchView("layout");
      });
      expect(currentView).toBe("layout");
      expect(disabledHook.result.current.transition).toBeNull();
      disabledHook.unmount();
    } finally {
      useSettingsStore.setState({ enableViewTransitionAnimations: prevSetting });
    }
  });
});
