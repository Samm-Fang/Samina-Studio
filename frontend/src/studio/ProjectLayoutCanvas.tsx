import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { useStore } from "zustand";
import { getMachineBedModelUrl } from "../api/system";
import {
  bedOutlineCacheKey,
  createFallbackBedOutline2D,
  extractBedTopOutline2D,
  getCachedBedOutline2D,
  loadNativeBedGeometrySource,
  prepareNativeBedGeometry,
  setCachedBedOutline2D,
  type BedOutline2D,
} from "../components/bedPlatformGeometry";
import Button from "../components/ui/Button";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import { electronAPI } from "../integrations/electron";
import { fitsPlate } from "../project/document";
import { inspectLayout } from "../project/layout";
import type { ObjectDocument, ObjectTransform } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { useSettingsStore } from "../stores/settingsStore";
import {
  computeQuadHomographyMatrix3d,
  registerLayoutSnapshotCapturer,
  resolveBed3DQuadNormalized,
  type LayoutObjectEdgeRegion,
  type Quad2D,
  type RgbColor,
} from "./layoutPreviewProjection";
import {
  getCachedArtworkEdgeColors,
  parseCssColorToRgb,
  prefetchArtworkEdgeColors,
} from "./transitions";

const Artwork = memo(function Artwork({
  assetId,
  widthMm: width,
  heightMm: height,
}: {
  assetId: string;
  widthMm: number;
  heightMm: number;
}) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  let file: File | null = null;
  try { file = workspace.assets.get(assetId); } catch { /* Show the missing artwork in place. */ }
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const next = URL.createObjectURL(file);
    setUrl(next);
    setFailed(false);
    prefetchArtworkEdgeColors(assetId, next);
    return () => URL.revokeObjectURL(next);
  }, [assetId, file]);
  return <>
    <rect x={-width / 2} y={-height / 2} width={width} height={height} className="studio-artwork-background" />
    {url && !failed ? <image href={url} x={-width / 2} y={-height / 2} width={width} height={height}
      preserveAspectRatio="none" onError={() => setFailed(true)} pointerEvents="none" />
      : <text className="studio-artwork-unavailable" textAnchor="middle" dominantBaseline="middle" fontSize={Math.min(width / 9, height / 5, 5)}>{t("layout_image_unavailable")}</text>}
  </>;
});

type Gesture = {
  pointerId: number; objectId: string; projectId: string; epoch: number;
  start: { x: number; y: number }; original: ObjectTransform; current: ObjectTransform;
  mode: "move" | "resize" | "rotate"; handle?: [number, number]; activated: Promise<boolean>;
};
const RESIZE_HANDLES: Array<[number, number]> = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

type PanGesture = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startPanX: number;
  startPanY: number;
  mmPerPxX: number;
  mmPerPxY: number;
};

const MIN_LAYOUT_ZOOM = 0.5;
const MAX_LAYOUT_ZOOM = 8;

function buildRulerTicks(lengthMm: number): number[] {
  const step = lengthMm >= 200 ? 50 : lengthMm >= 100 ? 25 : 20;
  const ticks: number[] = [];
  for (let v = step; v < lengthMm - step * 0.35; v += step) {
    ticks.push(v);
  }
  return ticks;
}

/**
 * Load the real 2D build-plate silhouette directly from the active printer's native
 * 3D STL bed model (sharing the cache with `BedPlatform`), falling back to the exact
 * same dimensional `THREE.Shape` used by 3D preview when no native STL exists.
 */
function useRealBedOutline2D(
  deviceProfileId: string,
  printableWidthMm: number,
  printableHeightMm: number,
): BedOutline2D {
  const cacheKey = bedOutlineCacheKey(deviceProfileId, printableWidthMm, printableHeightMm);
  const fallback = useMemo(
    () => createFallbackBedOutline2D(printableWidthMm, printableHeightMm),
    [printableHeightMm, printableWidthMm],
  );
  const [loaded, setLoaded] = useState<{ key: string; outline: BedOutline2D } | null>(() => {
    const cached = getCachedBedOutline2D(cacheKey);
    return cached ? { key: cacheKey, outline: cached } : null;
  });

  useEffect(() => {
    const cached = getCachedBedOutline2D(cacheKey);
    if (cached) {
      setLoaded({ key: cacheKey, outline: cached });
      return;
    }
    let modelUrl = "";
    try {
      modelUrl = typeof getMachineBedModelUrl === "function" ? getMachineBedModelUrl(deviceProfileId) : "";
    } catch {
      modelUrl = "";
    }
    if (!modelUrl) return;

    let active = true;
    const loader = new STLLoader();
    void loadNativeBedGeometrySource({
      desktopModelReader: electronAPI?.getNativeBedModel,
      deviceProfileId,
      loader,
      modelUrl,
    })
      .then((sourceGeometry) => {
        if (!sourceGeometry) return;
        const prepared = prepareNativeBedGeometry(
          sourceGeometry,
          printableWidthMm,
          printableHeightMm,
        );
        sourceGeometry.dispose();
        const extracted = extractBedTopOutline2D(
          prepared,
          printableWidthMm,
          printableHeightMm,
          "slicer-native",
        );
        prepared.dispose();
        setCachedBedOutline2D(cacheKey, extracted);
        if (active) {
          setLoaded({ key: cacheKey, outline: extracted });
        }
      })
      .catch(() => {
        /* Fallback outline already matches 3D BedPlatform's fallback shape. */
      });

    return () => {
      active = false;
    };
  }, [cacheKey, deviceProfileId, printableHeightMm, printableWidthMm]);

  if (loaded?.key === cacheKey) return loaded.outline;
  return getCachedBedOutline2D(cacheKey) ?? fallback;
}

export interface ProjectLayoutCanvasProps {
  /** Optional inline CSS transform applied to the SVG layer during Layout <-> 3D transitions. */
  warpTransform?: string;
  /** True while the Layout <-> 3D perspective transition is active. */
  transitioning?: boolean;
}

/** Only local pointer drafts live here; committed layout belongs to the project document. */
export default function ProjectLayoutCanvas({
  warpTransform,
  transitioning = false,
}: ProjectLayoutCanvasProps = {}) {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const document = useStore(workspace.project, state => state.document);
  const selected = useStore(workspace.project, state => state.selectedObjectId);
  const busy = useStore(workspace.ui, state => state.busy);
  const epoch = useStore(workspace.project, state => state.projectEpoch);
  const deviceProfileId = useSettingsStore((s) => s.deviceProfileId);
  const [draft, setDraft] = useState<{ objectId: string; transform: ObjectTransform } | null>(null);
  const [gapMm, setGapMm] = useState("2");
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const panGesture = useRef<PanGesture | null>(null);
  const draftRafRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{ objectId: string; transform: ObjectTransform } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const pendingPanRef = useRef<{ panX: number; panY: number } | null>(null);
  const uid = useId().replaceAll(":", "");
  const minorGridId = `${uid}-grid-minor`;
  const majorGridId = `${uid}-grid-major`;
  const plateHaloGradId = `${uid}-plate-halo`;
  const plateSurfaceGradId = `${uid}-plate-surface`;

  useEffect(() => {
    return () => {
      if (draftRafRef.current !== null) {
        window.cancelAnimationFrame(draftRafRef.current);
        draftRafRef.current = null;
      }
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
    };
  }, []);

  const scheduleDraft = useCallback((nextDraft: { objectId: string; transform: ObjectTransform }) => {
    pendingDraftRef.current = nextDraft;
    if (draftRafRef.current !== null) return;
    draftRafRef.current = window.requestAnimationFrame(() => {
      draftRafRef.current = null;
      const latest = pendingDraftRef.current;
      pendingDraftRef.current = null;
      if (latest) setDraft(latest);
    });
  }, []);

  const cancelPendingDraftRaf = useCallback(() => {
    if (draftRafRef.current !== null) {
      window.cancelAnimationFrame(draftRafRef.current);
      draftRafRef.current = null;
    }
    pendingDraftRef.current = null;
  }, []);

  const schedulePan = useCallback((panX: number, panY: number) => {
    pendingPanRef.current = { panX, panY };
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      const latest = pendingPanRef.current;
      pendingPanRef.current = null;
      if (latest) {
        setView(prev => ({ ...prev, panX: latest.panX, panY: latest.panY }));
      }
    });
  }, []);

  const flushPendingPanRaf = useCallback(() => {
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    const latest = pendingPanRef.current;
    pendingPanRef.current = null;
    if (latest) {
      setView(prev => ({ ...prev, panX: latest.panX, panY: latest.panY }));
    }
  }, []);

  const { widthMm: width, heightMm: height } = document.plate;
  const bedOutline = useRealBedOutline2D(deviceProfileId, width, height);
  const xTicks = useMemo(() => buildRulerTicks(width), [width]);
  const yTicks = useMemo(() => buildRulerTicks(height), [height]);

  // Frame the full physical build-plate contour (including rear/front tabs) cleanly at zoom = 1
  const padMargin = Math.max(width, height) * 0.085;
  const baseX = Math.min(0, bedOutline.bounds.minX) - padMargin;
  const baseY = Math.min(0, bedOutline.bounds.minY) - padMargin;
  const baseMaxX = Math.max(width, bedOutline.bounds.maxX) + padMargin;
  const baseMaxY = Math.max(height, bedOutline.bounds.maxY) + padMargin;
  const baseW = baseMaxX - baseX;
  const baseH = baseMaxY - baseY;
  const vbW = baseW / view.zoom;
  const vbH = baseH / view.zoom;
  const vbX = baseX + (baseW - vbW) / 2 + view.panX;
  const vbY = baseY + (baseH - vbH) / 2 + view.panY;
  const isViewModified =
    Math.abs(view.zoom - 1) > 1e-3 ||
    Math.abs(view.panX) > 1e-3 ||
    Math.abs(view.panY) > 1e-3;
  const resetView = useCallback(() => {
    setView({ zoom: 1, panX: 0, panY: 0 });
  }, []);
  const handleSize = Math.max(width, height) / (100 * view.zoom);
  const objects = useMemo(
    () =>
      document.objects
        .filter(object => object.placement === "plate")
        .map(object => (draft?.objectId === object.id ? { ...object, transform: draft.transform } : object)),
    [document.objects, draft],
  );
  const visualSelection = draft?.objectId ?? selected;
  const paintedObjects = useMemo(() => {
    const selectedObject = objects.find(object => object.id === visualSelection);
    return selectedObject
      ? [...objects.filter(object => object.id !== visualSelection), selectedObject]
      : objects;
  }, [objects, visualSelection]);
  const measurements = useMemo(
    () => new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }),
    [lang],
  );
  const outOfBounds = useMemo(
    () => objects.filter(object => !fitsPlate(object, document.plate)),
    [objects, document.plate],
  );
  const overlapping = useMemo(
    () => inspectLayout({ ...document, objects }).overlappingBounds,
    [document, objects],
  );

  // Register live quad capture so StudioWorkspacePage can warp Layout <-> 3D Preview
  useEffect(() => {
    return registerLayoutSnapshotCapturer((containerRect) => {
      const el = svg.current;
      if (!el || containerRect.width <= 0 || containerRect.height <= 0) return null;
      const svgRect = el.getBoundingClientRect();
      if (svgRect.width <= 0 || svgRect.height <= 0) return null;

      // Compute uniform preserveAspectRatio="xMidYMid meet" mapping from SVG user space -> SVG-local px
      const scale = Math.min(svgRect.width / vbW, svgRect.height / vbH);
      const offsetX = (svgRect.width - vbW * scale) * 0.5;
      const offsetY = (svgRect.height - vbH * scale) * 0.5;
      const toSvgPx = (ux: number, uy: number) => ({
        x: offsetX + (ux - vbX) * scale,
        y: offsetY + (uy - vbY) * scale,
      });

      const srcQuad: Quad2D = [
        toSvgPx(0, 0),
        toSvgPx(width, 0),
        toSvgPx(width, height),
        toSvgPx(0, height),
      ];

      const dstNorm = resolveBed3DQuadNormalized(
        width,
        height,
        containerRect.width,
        containerRect.height,
      );
      if (!dstNorm) return null;

      const svgOffsetX = svgRect.left - containerRect.left;
      const svgOffsetY = svgRect.top - containerRect.top;
      const dstQuad: Quad2D = [
        { x: dstNorm[0].x * containerRect.width - svgOffsetX, y: dstNorm[0].y * containerRect.height - svgOffsetY },
        { x: dstNorm[1].x * containerRect.width - svgOffsetX, y: dstNorm[1].y * containerRect.height - svgOffsetY },
        { x: dstNorm[2].x * containerRect.width - svgOffsetX, y: dstNorm[2].y * containerRect.height - svgOffsetY },
        { x: dstNorm[3].x * containerRect.width - svgOffsetX, y: dstNorm[3].y * containerRect.height - svgOffsetY },
      ];

      const matrix3d = computeQuadHomographyMatrix3d(srcQuad, dstQuad);
      if (!matrix3d) return null;

      // Resolve actual build-plate edge RGB color from the rendered SVG plate outline
      const isDark =
        typeof window !== "undefined" &&
        window.document.documentElement.classList.contains("dark");
      const defaultPlateRgb: RgbColor = isDark ? [140, 134, 130] : [148, 140, 134];
      const outlineEl = el.querySelector<SVGElement>(".studio-layout-plate-outline");
      const computedStroke =
        outlineEl && typeof window !== "undefined"
          ? window.getComputedStyle(outlineEl).stroke
          : null;
      const plateEdgeColor = parseCssColorToRgb(computedStroke, defaultPlateRgb);

      // Map each placed object's 4 corners (with rotation) into plate UV [0..1]^2 + real sampled edge colors
      const objectEdges: LayoutObjectEdgeRegion[] = paintedObjects.map((obj) => {
        const { xMm, yMm, widthMm: ow, heightMm: oh, rotationDeg } = obj.transform;
        const rad = (-rotationDeg * Math.PI) / 180;
        const cosR = Math.cos(rad);
        const sinR = Math.sin(rad);
        const cySvg = height - yMm;
        const hw = ow * 0.5;
        const hh = oh * 0.5;
        const localCorners: readonly [number, number][] = [
          [-hw, -hh],
          [hw, -hh],
          [hw, hh],
          [-hw, hh],
        ];
        const uvCorners = localCorners.map(([lx, ly]) => {
          const sx = xMm + lx * cosR - ly * sinR;
          const sy = cySvg + lx * sinR + ly * cosR;
          return { x: sx / width, y: sy / height };
        }) as unknown as Quad2D;
        const sampled = getCachedArtworkEdgeColors(obj.workingImage.assetId);
        const fallbackSide: readonly RgbColor[] = [plateEdgeColor];
        return {
          cornersUV: uvCorners,
          sideColors: sampled ?? [fallbackSide, fallbackSide, fallbackSide, fallbackSide],
        };
      });

      return {
        svgDataUrl: "",
        containerWidth: containerRect.width,
        containerHeight: containerRect.height,
        svgOffsetX,
        svgOffsetY,
        svgWidth: svgRect.width,
        svgHeight: svgRect.height,
        srcQuad,
        dstQuad,
        matrix3d,
        plateEdgeColor,
        objectEdges,
      };
    });
  }, [height, paintedObjects, vbH, vbW, vbX, vbY, width]);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const matrix = el.getScreenCTM();
      const cursorSvg = matrix
        ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
        : null;
      setView(prev => {
        const nextZoom = Math.min(
          MAX_LAYOUT_ZOOM,
          Math.max(MIN_LAYOUT_ZOOM, Number((prev.zoom * factor).toFixed(4))),
        );
        if (nextZoom === prev.zoom) return prev;
        if (!cursorSvg) {
          return { ...prev, zoom: nextZoom };
        }
        const prevVbW = baseW / prev.zoom;
        const prevVbH = baseH / prev.zoom;
        const prevVbX = baseX + (baseW - prevVbW) / 2 + prev.panX;
        const prevVbY = baseY + (baseH - prevVbH) / 2 + prev.panY;
        const relX = (cursorSvg.x - prevVbX) / prevVbW;
        const relY = (cursorSvg.y - prevVbY) / prevVbH;
        const nextVbW = baseW / nextZoom;
        const nextVbH = baseH / nextZoom;
        const nextVbX = cursorSvg.x - relX * nextVbW;
        const nextVbY = cursorSvg.y - relY * nextVbH;
        return {
          zoom: nextZoom,
          panX: nextVbX - (baseX + (baseW - nextVbW) / 2),
          panY: nextVbY - (baseY + (baseH - nextVbH) / 2),
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [baseX, baseY, baseW, baseH]);

  useEffect(() => {
    if (gesture.current && (gesture.current.projectId !== document.id || gesture.current.epoch !== epoch ||
      !document.objects.some(object => object.id === gesture.current?.objectId && object.placement === "plate"))) {
      gesture.current = null;
      setDraft(null);
    }
  }, [document, epoch]);

  const point = (event: ReactPointerEvent) => {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return null;
    const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: local.x, y: height - local.y };
  };
  const begin = (event: ReactPointerEvent, object: ObjectDocument, mode: Gesture["mode"], handle?: [number, number]) => {
    if (busy || event.button !== 0 || gesture.current) return;
    const start = point(event);
    if (!start) return;
    event.preventDefault();
    event.stopPropagation();
    svg.current?.setPointerCapture(event.pointerId);
    const activated = selected === object.id ? Promise.resolve(true) : workspace.activate(object.id);
    gesture.current = { pointerId: event.pointerId, objectId: object.id, projectId: document.id, epoch,
      start, original: object.transform, current: object.transform, mode, handle, activated };
    setDraft({ objectId: object.id, transform: object.transform });
  };
  const beginPan = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 1 || panGesture.current || gesture.current) return;
    const el = svg.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    // Compute uniform scale matching SVG preserveAspectRatio="xMidYMid meet"
    const scale = Math.max(vbW / rect.width, vbH / rect.height);
    el.setPointerCapture(event.pointerId);
    panGesture.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPanX: view.panX,
      startPanY: view.panY,
      mmPerPxX: scale,
      mmPerPxY: scale,
    };
    setIsPanning(true);
  };

  const move = (event: ReactPointerEvent) => {
    const pan = panGesture.current;
    if (pan && pan.pointerId === event.pointerId) {
      event.preventDefault();
      const dxPx = event.clientX - pan.startClientX;
      const dyPx = event.clientY - pan.startClientY;
      schedulePan(
        pan.startPanX - dxPx * pan.mmPerPxX,
        pan.startPanY - dyPx * pan.mmPerPxY,
      );
      return;
    }
    const active = gesture.current;
    const cursor = point(event);
    if (!active || active.pointerId !== event.pointerId || !cursor) return;
    const original = active.original;
    let next = { ...original };
    if (active.mode === "move") {
      next.xMm += cursor.x - active.start.x;
      next.yMm += cursor.y - active.start.y;
    } else if (active.mode === "rotate") {
      const startAngle = Math.atan2(active.start.y - original.yMm, active.start.x - original.xMm);
      const nextAngle = Math.atan2(cursor.y - original.yMm, cursor.x - original.xMm);
      next.rotationDeg += (nextAngle - startAngle) * 180 / Math.PI;
      if (event.shiftKey) next.rotationDeg = Math.round(next.rotationDeg / 15) * 15;
    } else if (active.handle) {
      const angle = original.rotationDeg * Math.PI / 180;
      const dx = cursor.x - original.xMm;
      const dy = cursor.y - original.yMm;
      const localX = dx * Math.cos(angle) + dy * Math.sin(angle);
      const localY = -dx * Math.sin(angle) + dy * Math.cos(angle);
      const [hx, hy] = active.handle;
      // SVG handle Y points down; model coordinates point up.
      const w = hx ? Math.max(.1, localX * hx * 2) : original.widthMm;
      const h = hy ? Math.max(.1, -localY * hy * 2) : original.heightMm;
      if (original.lockAspectRatio) {
        const scale = !hx ? h / original.heightMm : !hy ? w / original.widthMm :
          Math.abs(w / original.widthMm - 1) >= Math.abs(h / original.heightMm - 1) ? w / original.widthMm : h / original.heightMm;
        next = { ...next, widthMm: original.widthMm * scale, heightMm: original.heightMm * scale };
      } else next = { ...next, widthMm: w, heightMm: h };
    }
    active.current = next;
    scheduleDraft({ objectId: active.objectId, transform: next });
  };
  const finish = async (event: ReactPointerEvent, cancel = false) => {
    const pan = panGesture.current;
    if (pan && pan.pointerId === event.pointerId) {
      panGesture.current = null;
      flushPendingPanRaf();
      setIsPanning(false);
      if (svg.current?.hasPointerCapture(event.pointerId)) {
        svg.current.releasePointerCapture(event.pointerId);
      }
      return;
    }
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    gesture.current = null;
    cancelPendingDraftRaf();
    if (svg.current?.hasPointerCapture(event.pointerId)) svg.current.releasePointerCapture(event.pointerId);
    if (!cancel && await active.activated) {
      const state = workspace.project.getState();
      if (state.document.id === active.projectId && state.projectEpoch === active.epoch && active.current !== active.original) {
        await workspace.transformObject(active.objectId, active.current, active.original);
      }
    }
    setDraft(null);
  };

  const extrusionOffsetY = Math.max(1.8, Math.min(3.2, Math.min(width, height) * 0.011));
  const stampY = Math.max(height + 4.8, bedOutline.bounds.maxY - 2.2);

  return <div className="studio-layout" data-testid="project-layout" data-transitioning={transitioning || undefined}>
    <div className="studio-layout-toolbar">
      <span className="studio-muted">{t("layout_working_image")} · {width} × {height} {t("layout_mm")}</span>
      <label className="studio-layout-gap">{t("layout_gap")}<input className={workstationInputClass} type="number" min="0" step="0.5"
        value={gapMm} disabled={busy} onChange={event => setGapMm(event.target.value)} /> <span>{t("layout_mm")}</span></label>
      <Button size="sm" label={t("layout_arrange")} disabled={busy || objects.length === 0 || gapMm.trim() === "" || !Number.isFinite(Number(gapMm)) || Number(gapMm) < 0}
        onClick={() => void workspace.arrange({ gapMm: Number(gapMm) })} />
      <span className="studio-muted ml-auto tabular-nums text-[11px]" data-testid="layout-zoom-readout">
        {Math.round(view.zoom * 100)}%
      </span>
      <Button
        size="sm"
        variant="ghost"
        data-testid="layout-reset-view-btn"
        label={t("layout_reset_view")}
        leadingIcon={<ArrowPathIcon className="size-3.5" />}
        disabled={!isViewModified}
        onClick={resetView}
      />
    </div>
    {/* Stationary center-locked radial depth backdrop: immune to SVG pan & zoom */}
    <div
      className="studio-layout-stage"
      data-testid="layout-depth-stage"
      data-transitioning={transitioning || undefined}
    >
      <svg
        ref={svg}
        className="studio-layout-svg"
        style={{
          ...(isPanning ? { cursor: "grabbing" } : undefined),
          ...(warpTransform ? { transform: warpTransform, transformOrigin: "0 0" } : undefined),
        }}
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        role="group"
        aria-label={t("layout_canvas")}
        onPointerDown={beginPan}
        onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}
        onPointerMove={move}
        onPointerUp={event => void finish(event)}
        onPointerCancel={event => void finish(event, true)}
        onLostPointerCapture={event => { if (gesture.current || panGesture.current) void finish(event, true); }}
      >
        <defs>
          {/* Soft ambient grounding halo directly beneath the build plate */}
          <radialGradient id={plateHaloGradId} cx="50%" cy="50%" r="52%">
            <stop offset="0%" className="studio-layout-halo-stop-inner" />
            <stop offset="68%" className="studio-layout-halo-stop-mid" />
            <stop offset="100%" className="studio-layout-halo-stop-outer" />
          </radialGradient>
          {/* Subtle pseudo-3D plate top sheen radiating from center */}
          <radialGradient id={plateSurfaceGradId} cx="50%" cy="46%" r="68%" fx="50%" fy="42%">
            <stop offset="0%" className="studio-layout-plate-stop-center" />
            <stop offset="65%" className="studio-layout-plate-stop-mid" />
            <stop offset="100%" className="studio-layout-plate-stop-edge" />
          </radialGradient>
          {/* 10mm minor & 50mm major CAD grid */}
          <pattern id={minorGridId} width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M 10 0 L 0 0 0 10" fill="none" className="studio-layout-grid" strokeWidth=".24" />
          </pattern>
          <pattern id={majorGridId} width="50" height="50" patternUnits="userSpaceOnUse">
            <path d="M 50 0 L 0 0 0 50" fill="none" className="studio-layout-grid-major" strokeWidth=".42" />
          </pattern>
        </defs>

        {/* Grounding ambient halo directly beneath the build plate */}
        <ellipse
          cx={width / 2}
          cy={height / 2 + extrusionOffsetY * 1.4}
          rx={width * 0.62}
          ry={height * 0.6}
          fill={`url(#${plateHaloGradId})`}
          pointerEvents="none"
        />

        {/* Real 3D Build Plate Contour (extracted from native STL or matching 3D fallback shape) */}
        <g
          data-testid="layout-build-plate-contour"
          data-bed-outline-source={bedOutline.source}
        >
          <path
            d={bedOutline.svgPath}
            fillRule="evenodd"
            transform={`translate(0 ${extrusionOffsetY})`}
            className="studio-layout-plate-extrusion"
            pointerEvents="none"
          />
          <path
            d={bedOutline.svgPath}
            fillRule="evenodd"
            fill={`url(#${plateSurfaceGradId})`}
            className="studio-layout-plate-outline"
            onClick={() => { if (!busy) void workspace.deselect(); }}
          />
        </g>

        {/* Printable area boundary, dual-tier grid, and center alignment crosshair */}
        <rect
          width={width}
          height={height}
          rx="1.5"
          ry="1.5"
          className="studio-layout-plate"
          onClick={() => { if (!busy) void workspace.deselect(); }}
        />
        <rect width={width} height={height} fill={`url(#${minorGridId})`} pointerEvents="none" />
        <rect width={width} height={height} fill={`url(#${majorGridId})`} pointerEvents="none" />
        <g className="studio-layout-crosshair" pointerEvents="none">
          <line x1={width / 2 - 6} y1={height / 2} x2={width / 2 + 6} y2={height / 2} strokeWidth=".45" />
          <line x1={width / 2} y1={height / 2 - 6} x2={width / 2} y2={height / 2 + 6} strokeWidth=".45" />
          <circle cx={width / 2} cy={height / 2} r="1.4" fill="none" strokeWidth=".38" />
        </g>

        {/* Ruler ticks & dimension markings */}
        <g className="studio-layout-rulers" pointerEvents="none">
          {xTicks.map((tick) => (
            <g key={`x-${tick}`}>
              <line x1={tick} y1={height} x2={tick} y2={height + 2.2} className="studio-layout-axis" strokeWidth=".38" />
              <text x={tick} y={height + 5.2} textAnchor="middle" className="studio-layout-tick-label">{tick}</text>
            </g>
          ))}
          {yTicks.map((tick) => (
            <g key={`y-${tick}`}>
              <line x1={0} y1={height - tick} x2={-2.2} y2={height - tick} className="studio-layout-axis" strokeWidth=".38" />
              <text x={-3.2} y={height - tick + 1.1} textAnchor="end" className="studio-layout-tick-label">{tick}</text>
            </g>
          ))}
        </g>

        {/* Origin axes & front plate stamp */}
        <path d={`M 0 ${height - 14} V ${height} H 14`} className="studio-layout-axis" fill="none" strokeWidth=".65" pointerEvents="none" />
        <circle cx="0" cy={height} r="1.15" className="studio-layout-origin-dot" pointerEvents="none" />
        <text x="-2.4" y={height + 5.6} textAnchor="end" className="studio-layout-axis-label">0</text>
        <text x="16" y={height + 5.6} className="studio-layout-axis-label">{t("layout_x_direction")}</text>
        <text x="-3.4" y={height - 16} textAnchor="end" className="studio-layout-axis-label">{t("layout_y_direction")}</text>
        <text
          x={width - 2}
          y={stampY}
          textAnchor="end"
          className="studio-layout-plate-stamp"
          pointerEvents="none"
        >
          {`${width} × ${height} ${t("layout_mm")}`}
        </text>

        {paintedObjects.map(object => {
          const transform = object.transform;
          const isSelected = visualSelection === object.id;
          const outside = !fitsPlate(object, document.plate);
          const angle = transform.rotationDeg * Math.PI / 180;
          const frameBottom = (Math.abs(Math.sin(angle)) * transform.widthMm +
            Math.abs(Math.cos(angle)) * transform.heightMm) / 2;
          return <g key={object.id} transform={`translate(${transform.xMm} ${height - transform.yMm}) rotate(${-transform.rotationDeg})`}
            className="studio-layout-object" data-object-id={object.id} data-selected={isSelected} data-outside={outside} data-transforming={draft?.objectId === object.id}
            role="button" tabIndex={busy ? -1 : 0} aria-label={object.name} aria-pressed={isSelected} aria-disabled={busy}
            onPointerDown={event => begin(event, object, "move")} onKeyDown={event => {
              if (!busy && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void workspace.activate(object.id); }
            }}>
            <title>{object.name}{outside ? ` · ${t("layout_out_of_bounds")}` : ""}</title>
            <Artwork assetId={object.workingImage.assetId} widthMm={transform.widthMm} heightMm={transform.heightMm} />
            <rect x={-transform.widthMm / 2} y={-transform.heightMm / 2} width={transform.widthMm} height={transform.heightMm}
              fill="transparent" className="studio-layout-object-border" strokeWidth={isSelected ? .8 : .35} vectorEffect="non-scaling-stroke" />
            {isSelected && !transitioning && <g className="studio-layout-handles">
              <path d={`M 0 ${-transform.heightMm / 2} v ${-handleSize * 4.5}`} className="studio-layout-rotate-stem" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              <rect x={-transform.widthMm / 2} y={-transform.heightMm / 2} width={transform.widthMm} height={transform.heightMm}
                className="studio-layout-selection-track" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              <rect x={-transform.widthMm / 2} y={-transform.heightMm / 2} width={transform.widthMm} height={transform.heightMm}
                className="studio-layout-selection-dash" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              <rect x={-transform.widthMm / 2} y={-transform.heightMm / 2} width={transform.widthMm} height={transform.heightMm}
                className="studio-layout-selection-target" vectorEffect="non-scaling-stroke" pointerEvents="stroke" />
              <circle cx="0" cy={-transform.heightMm / 2 - handleSize * 4.5} r={handleSize} className="studio-layout-rotate"
                vectorEffect="non-scaling-stroke" onPointerDown={event => begin(event, object, "rotate")} />
              {RESIZE_HANDLES.map(([x, y]) => <circle key={`${x},${y}`} cx={x * transform.widthMm / 2} cy={y * transform.heightMm / 2}
                r={handleSize * .85} className="studio-layout-resize" data-handle={`${x},${y}`}
                vectorEffect="non-scaling-stroke" onPointerDown={event => begin(event, object, "resize", [x, y])} />)}
              <text className="studio-layout-measurement" textAnchor="middle" fontSize={handleSize * 2.4}
                y={frameBottom + handleSize * 4} transform={`rotate(${transform.rotationDeg})`}
                data-testid="layout-selection-measurement" pointerEvents="none">
                {measurements.format(transform.widthMm)} × {measurements.format(transform.heightMm)} {t("layout_mm")} · {measurements.format(transform.rotationDeg)}°
              </text>
            </g>}
          </g>;
        })}
      </svg>
    </div>
    {(outOfBounds.length > 0 || overlapping.length > 0 || objects.length === 0) && (
      <div className="studio-layout-hint md3-reveal" role="status">
        {outOfBounds.length > 0 && <span className="studio-layout-warning">{t("layout_out_of_bounds")}: {outOfBounds.map(object => object.name).join(", ")}</span>}
        {overlapping.length > 0 && <span className="studio-layout-warning">{t("layout_overlapping_bounds")} ({overlapping.length})</span>}
        {outOfBounds.length === 0 && overlapping.length === 0 && objects.length === 0 && t("layout_empty")}
      </div>
    )}
  </div>;
}
