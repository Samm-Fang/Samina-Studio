import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { useI18n } from "../i18n/context";
import { IMAGE_EDIT_CURVE_MAX_POINTS, normalizeImageEditCurve, type ImageEditCurveChannel, type ImageEditCurvePoint, type ImageEditCurves } from "./imageEditorProcessor";

interface Props {
  curves?: ImageEditCurves;
  disabled: boolean;
  onPreview: (curves: ImageEditCurves) => void;
  onCommit: () => void;
  onChange: (curves: ImageEditCurves) => void;
}

const CHANNELS: ImageEditCurveChannel[] = ["rgb", "red", "green", "blue"];
const COLORS = { rgb: "var(--studio-text)", red: "#da5c60", green: "#34885f", blue: "#4e84c8" };
const buttonClass = "rounded-md border border-[var(--studio-line)] px-2 py-1.5 text-xs text-[var(--studio-text)] disabled:opacity-45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]";

export default function ImageEditorCurvePanel({ curves, disabled, onPreview, onCommit, onChange }: Props) {
  const { t } = useI18n();
  const title = t("image_editor_curve_title");
  const [channel, setChannel] = useState<ImageEditCurveChannel>("rgb");
  const [selected, setSelected] = useState(0);
  const points = normalizeImageEditCurve(curves?.[channel]);
  const index = Math.min(selected, points.length - 1);
  const point = points[index];
  const [inputText, setInputText] = useState(String(point.x));
  const [outputText, setOutputText] = useState(String(point.y));
  const dragging = useRef<{ index: number; pointerId: number } | null>(null);
  useEffect(() => { setInputText(String(point.x)); setOutputText(String(point.y)); }, [point.x, point.y, index, channel]);
  const interior = index > 0 && index < points.length - 1;
  const update = (next: ImageEditCurvePoint[], preview = false) => {
    if (disabled) return;
    (preview ? onPreview : onChange)({ ...curves, [channel]: next });
  };
  const moved = (at: number, x: number, y: number) => points.map((p, i) => i === at ? {
    x: at === 0 || at === points.length - 1 ? p.x : Math.max(points[at - 1].x + 1, Math.min(points[at + 1].x - 1, Math.round(x))),
    y: Math.max(0, Math.min(255, Math.round(y))),
  } : p);
  const coordinates = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(255, Math.round((event.clientX - box.left) * 255 / box.width))), y: Math.max(0, Math.min(255, Math.round(255 - (event.clientY - box.top) * 255 / box.height))) };
  };
  const endDrag = () => { if (dragging.current) { dragging.current = null; onCommit(); } };
  const endPointerDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (dragging.current?.pointerId === event.pointerId) endDrag();
  };
  const remove = () => { if (interior) { update(points.filter((_, i) => i !== index)); setSelected(index - 1); } };
  const add = () => {
    if (points.length >= IMAGE_EDIT_CURVE_MAX_POINTS) return;
    let gap = 0;
    for (let i = 1; i < points.length - 1; i++) if (points[i + 1].x - points[i].x > points[gap + 1].x - points[gap].x) gap = i;
    if (points[gap + 1].x - points[gap].x <= 1) return;
    const next = [...points];
    next.splice(gap + 1, 0, { x: Math.round((points[gap].x + points[gap + 1].x) / 2), y: Math.round((points[gap].y + points[gap + 1].y) / 2) });
    update(next); setSelected(gap + 1);
  };
  const precise = (axis: "x" | "y", text: string) => {
    const n = Number(text);
    if (text.trim() && Number.isFinite(n)) update(moved(index, axis === "x" ? n : point.x, axis === "y" ? n : point.y));
    setInputText(String(point.x)); setOutputText(String(point.y));
  };
  return <section className="space-y-3.5" aria-label={title}>
    <h3 className="text-xs font-semibold text-[var(--studio-text)]">{title}</h3>
    <p className="text-[11px] leading-relaxed text-[var(--studio-muted)]">{t("image_editor_curve_hint")}</p>
    <div className="grid grid-cols-4 gap-1" role="group" aria-label={title}>
      {CHANNELS.map(c => <button key={c} type="button" className={buttonClass} aria-pressed={channel === c}
        style={{ background: channel === c ? "var(--studio-selected)" : undefined }}
        onClick={() => { endDrag(); setChannel(c); setSelected(0); }}>{t(`image_editor_curve_${c}`)}</button>)}
    </div>
    <svg data-testid="curve-graph" viewBox="0 0 255 255" role="group" aria-label={t("image_editor_curve_graph")} aria-disabled={disabled}
      className="aspect-square w-full touch-none rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)]"
      onPointerDown={event => {
        if (disabled || dragging.current || event.button !== 0 || event.target !== event.currentTarget || points.length >= IMAGE_EDIT_CURVE_MAX_POINTS) return;
        const p = coordinates(event);
        if (p.x === 0 || p.x === 255 || points.some(existing => existing.x === p.x)) return;
        const next = [...points, p].sort((a, b) => a.x - b.x);
        const at = next.indexOf(p); setSelected(at); dragging.current = { index: at, pointerId: event.pointerId };
        event.currentTarget.setPointerCapture?.(event.pointerId); update(next, true);
      }}
      onPointerMove={event => { const drag = dragging.current; if (!drag || drag.pointerId !== event.pointerId || disabled) return; const p = coordinates(event); update(moved(drag.index, p.x, p.y), true); }}
      onPointerUp={endPointerDrag} onPointerCancel={endPointerDrag} onLostPointerCapture={endPointerDrag}>
      {[64, 128, 192].map(n => <path key={n} d={`M${n} 0V255 M0 ${n}H255`} stroke="var(--studio-line)" pointerEvents="none" />)}
      <path d="M0 255L255 0" stroke="var(--studio-line)" strokeDasharray="4 4" pointerEvents="none" />
      <polyline points={points.map(p => `${p.x},${255 - p.y}`).join(" ")} fill="none" stroke={COLORS[channel]} strokeWidth="2" pointerEvents="none" />
      {points.map((p, i) => <circle key={i} data-testid={`curve-point-${i}`} cx={p.x} cy={255 - p.y} r={selected === i ? 5 : 4}
        role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={`${t("image_editor_curve_point")} ${i + 1} (${p.x}, ${p.y})`} aria-pressed={index === i}
        fill={index === i ? "var(--button-primary)" : "var(--studio-panel)"} stroke={COLORS[channel]} strokeWidth="2"
        onClick={() => setSelected(i)} onFocus={() => setSelected(i)}
        onPointerDown={event => { event.stopPropagation(); if (disabled || dragging.current || event.button !== 0) return; setSelected(i); dragging.current = { index: i, pointerId: event.pointerId }; event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId); }}
        onKeyDown={event => {
          if (disabled) return;
          if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); if (i > 0 && i < points.length - 1) { update(points.filter((_, at) => at !== i)); setSelected(i - 1); } }
          if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); update(moved(i, p.x + (event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0), p.y + (event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0))); }
        }} />)}
    </svg>
    <div className="grid grid-cols-2 gap-2">
      {(["x", "y"] as const).map(axis => <label key={axis} className="space-y-1 text-xs text-[var(--studio-muted)]">
        <span>{axis === "x" ? t("image_editor_curve_input") : t("image_editor_curve_output")}</span>
        <input type="number" className="w-full rounded-md border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2 text-[var(--studio-text)] disabled:opacity-45"
          min={axis === "x" && interior ? points[index - 1].x + 1 : 0} max={axis === "x" && interior ? points[index + 1].x - 1 : 255} step={1}
          disabled={disabled || (axis === "x" && !interior)} value={axis === "x" ? inputText : outputText}
          onChange={event => (axis === "x" ? setInputText : setOutputText)(event.target.value)}
          onBlur={event => precise(axis, event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </label>)}
    </div>
    <div className="flex flex-wrap gap-1.5">
      <button type="button" className={buttonClass} disabled={disabled || points.length >= IMAGE_EDIT_CURVE_MAX_POINTS} onClick={add}>{t("image_editor_curve_add")}</button>
      <button type="button" className={buttonClass} disabled={disabled || !interior} onClick={remove}>{t("image_editor_curve_remove")}</button>
      <button type="button" className={buttonClass} disabled={disabled} onClick={() => { update(normalizeImageEditCurve()); setSelected(0); }}>{t("image_editor_curve_reset")}</button>
    </div>
    <p className="text-[11px] text-[var(--studio-muted)]">{t("image_editor_curve_limit").replace("{count}", String(IMAGE_EDIT_CURVE_MAX_POINTS))}</p>
  </section>;
}
