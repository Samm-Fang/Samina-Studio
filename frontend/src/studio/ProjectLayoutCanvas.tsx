import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useStore } from "zustand";
import Button from "../components/ui/Button";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import { fitsPlate } from "../project/document";
import { inspectLayout } from "../project/layout";
import type { ObjectDocument, ObjectTransform } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";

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
    return () => URL.revokeObjectURL(next);
  }, [file]);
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

/** Only local pointer drafts live here; committed layout belongs to the project document. */
export default function ProjectLayoutCanvas() {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const document = useStore(workspace.project, state => state.document);
  const selected = useStore(workspace.project, state => state.selectedObjectId);
  const busy = useStore(workspace.ui, state => state.busy);
  const epoch = useStore(workspace.project, state => state.projectEpoch);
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
  const gridId = useId().replaceAll(":", "");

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
  const margin = Math.max(width, height) * .075;
  const baseX = -margin;
  const baseY = -margin;
  const baseW = width + margin * 2;
  const baseH = height + margin * 2;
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

  return <div className="studio-layout" data-testid="project-layout">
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
        label={lang === "en" ? "Reset View" : "复位视图"}
        leadingIcon={<ArrowPathIcon className="size-3.5" />}
        disabled={!isViewModified}
        onClick={resetView}
      />
    </div>
    <svg ref={svg} className="studio-layout-svg" style={isPanning ? { cursor: "grabbing" } : undefined}
      viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
      role="group" aria-label={t("layout_canvas")}
      onPointerDown={beginPan}
      onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}
      onPointerMove={move} onPointerUp={event => void finish(event)}
      onPointerCancel={event => void finish(event, true)}
      onLostPointerCapture={event => { if (gesture.current || panGesture.current) void finish(event, true); }}>
      <defs><pattern id={gridId} width="10" height="10" patternUnits="userSpaceOnUse"><path d="M 10 0 L 0 0 0 10" fill="none" className="studio-layout-grid" strokeWidth=".25" /></pattern></defs>
      <rect width={width} height={height} className="studio-layout-plate" onClick={() => { if (!busy) void workspace.deselect(); }} />
      <rect width={width} height={height} fill={`url(#${gridId})`} pointerEvents="none" />
      <path d={`M 0 ${height - 14} V ${height} H 14`} className="studio-layout-axis" fill="none" strokeWidth=".6" />
      <text x="-2" y={height + 6} textAnchor="end" className="studio-layout-axis-label">0</text>
      <text x="16" y={height + 6} className="studio-layout-axis-label">{t("layout_x_direction")}</text>
      <text x="-3" y={height - 16} textAnchor="end" className="studio-layout-axis-label">{t("layout_y_direction")}</text>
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
          {isSelected && <g className="studio-layout-handles">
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
    {(outOfBounds.length > 0 || overlapping.length > 0 || objects.length === 0) && (
      <div className="studio-layout-hint md3-reveal" role="status">
        {outOfBounds.length > 0 && <span className="studio-layout-warning">{t("layout_out_of_bounds")}: {outOfBounds.map(object => object.name).join(", ")}</span>}
        {overlapping.length > 0 && <span className="studio-layout-warning">{t("layout_overlapping_bounds")} ({overlapping.length})</span>}
        {outOfBounds.length === 0 && overlapping.length === 0 && objects.length === 0 && t("layout_empty")}
      </div>
    )}
  </div>;
}
