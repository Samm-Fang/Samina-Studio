import { useCallback, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { normalizeCropRect, type ImageEditCropRect } from "./imageEditorProcessor";

export type CropGridMode = "thirds" | "center" | "none";

type DragHandle = "move" | "draw" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e";

export interface ImageEditorCropOverlayProps {
  crop: ImageEditCropRect | null;
  imageWidth: number;
  imageHeight: number;
  /** Locked pixel aspect ratio (width / height), or null for free crop. */
  aspectRatio: number | null;
  gridMode: CropGridMode;
  disabled?: boolean;
  onPreview: (crop: ImageEditCropRect | null) => void;
  onCommit: () => void;
  onDirectCommit: (crop: ImageEditCropRect | null) => void;
}

const MIN_NORM = 0.02;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function fitAspectFromAnchor(
  anchorX: number,
  anchorY: number,
  dirX: -1 | 1,
  dirY: -1 | 1,
  targetW: number,
  targetH: number,
  normRatio: number,
): ImageEditCropRect {
  const maxW = dirX === 1 ? 1 - anchorX : anchorX;
  const maxH = dirY === 1 ? 1 - anchorY : anchorY;

  let w = clamp(targetW, MIN_NORM, Math.max(MIN_NORM, maxW));
  let h = w / normRatio;

  if (h > maxH) {
    h = maxH;
    w = h * normRatio;
  }
  if (h < MIN_NORM) {
    h = Math.min(MIN_NORM, maxH);
    w = Math.min(h * normRatio, maxW);
  }
  if (w > maxW) {
    w = maxW;
    h = w / normRatio;
  }
  // Prefer targetH if it drove larger delta while still fitting
  const altH = clamp(targetH, MIN_NORM, Math.max(MIN_NORM, maxH));
  const altW = altH * normRatio;
  if (
    Math.abs(targetH - h) < Math.abs(targetW - w) &&
    altW <= maxW + 1e-6 &&
    altW >= MIN_NORM
  ) {
    w = altW;
    h = altH;
  }

  const x = dirX === 1 ? anchorX : anchorX - w;
  const y = dirY === 1 ? anchorY : anchorY - h;
  return {
    x: clamp(x, 0, 1 - w),
    y: clamp(y, 0, 1 - h),
    width: clamp(w, MIN_NORM, 1),
    height: clamp(h, MIN_NORM, 1),
  };
}

export default function ImageEditorCropOverlay({
  crop,
  imageWidth,
  imageHeight,
  aspectRatio,
  gridMode,
  disabled = false,
  onPreview,
  onCommit,
  onDirectCommit,
}: ImageEditorCropOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [activeHandle, setActiveHandle] = useState<DragHandle | null>(null);

  const dragStateRef = useRef<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startNormX: number;
    startNormY: number;
    rect: DOMRect;
    initialCrop: ImageEditCropRect;
  } | null>(null);

  const rect: ImageEditCropRect = useMemo(
    () => crop ?? { x: 0, y: 0, width: 1, height: 1 },
    [crop],
  );
  const normRatio =
    aspectRatio !== null && aspectRatio > 0 && imageWidth > 0 && imageHeight > 0
      ? aspectRatio * (imageHeight / imageWidth)
      : null;

  const beginDrag = useCallback(
    (handle: DragHandle, event: ReactPointerEvent<HTMLElement>) => {
      if (disabled) return;
      const container = overlayRef.current;
      if (!container) return;
      event.preventDefault();
      event.stopPropagation();

      const bounds = container.getBoundingClientRect();
      if (bounds.width < 2 || bounds.height < 2) return;

      const startNormX = clamp((event.clientX - bounds.left) / bounds.width, 0, 1);
      const startNormY = clamp((event.clientY - bounds.top) / bounds.height, 0, 1);

      dragStateRef.current = {
        handle,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startNormX,
        startNormY,
        rect: bounds,
        initialCrop: { ...rect },
      };
      setActiveHandle(handle);
      container.setPointerCapture(event.pointerId);
    },
    [disabled, rect],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      event.preventDefault();
      event.stopPropagation();

      const dx = (event.clientX - drag.startClientX) / drag.rect.width;
      const dy = (event.clientY - drag.startClientY) / drag.rect.height;
      const curX = clamp((event.clientX - drag.rect.left) / drag.rect.width, 0, 1);
      const curY = clamp((event.clientY - drag.rect.top) / drag.rect.height, 0, 1);
      const init = drag.initialCrop;

      let next: ImageEditCropRect;

      if (drag.handle === "move") {
        next = {
          x: clamp(init.x + dx, 0, 1 - init.width),
          y: clamp(init.y + dy, 0, 1 - init.height),
          width: init.width,
          height: init.height,
        };
      } else if (drag.handle === "draw") {
        const dirX: -1 | 1 = curX >= drag.startNormX ? 1 : -1;
        const dirY: -1 | 1 = curY >= drag.startNormY ? 1 : -1;
        const rawW = Math.max(MIN_NORM, Math.abs(curX - drag.startNormX));
        const rawH = Math.max(MIN_NORM, Math.abs(curY - drag.startNormY));
        if (normRatio !== null) {
          next = fitAspectFromAnchor(
            drag.startNormX,
            drag.startNormY,
            dirX,
            dirY,
            rawW,
            rawH,
            normRatio,
          );
        } else {
          const x0 = Math.min(drag.startNormX, curX);
          const y0 = Math.min(drag.startNormY, curY);
          next = {
            x: clamp(x0, 0, 1 - MIN_NORM),
            y: clamp(y0, 0, 1 - MIN_NORM),
            width: clamp(rawW, MIN_NORM, 1 - clamp(x0, 0, 1 - MIN_NORM)),
            height: clamp(rawH, MIN_NORM, 1 - clamp(y0, 0, 1 - MIN_NORM)),
          };
        }
      } else if (
        drag.handle === "nw" ||
        drag.handle === "ne" ||
        drag.handle === "sw" ||
        drag.handle === "se"
      ) {
        const left = init.x;
        const top = init.y;
        const right = init.x + init.width;
        const bottom = init.y + init.height;

        const anchorX = drag.handle === "nw" || drag.handle === "sw" ? right : left;
        const anchorY = drag.handle === "nw" || drag.handle === "ne" ? bottom : top;
        const dirX: -1 | 1 = drag.handle === "nw" || drag.handle === "sw" ? -1 : 1;
        const dirY: -1 | 1 = drag.handle === "nw" || drag.handle === "ne" ? -1 : 1;

        const newW = dirX === 1 ? clamp(curX - anchorX, MIN_NORM, 1 - anchorX) : clamp(anchorX - curX, MIN_NORM, anchorX);
        const newH = dirY === 1 ? clamp(curY - anchorY, MIN_NORM, 1 - anchorY) : clamp(anchorY - curY, MIN_NORM, anchorY);

        if (normRatio !== null) {
          next = fitAspectFromAnchor(anchorX, anchorY, dirX, dirY, newW, newH, normRatio);
        } else {
          next = {
            x: dirX === 1 ? anchorX : anchorX - newW,
            y: dirY === 1 ? anchorY : anchorY - newH,
            width: newW,
            height: newH,
          };
        }
      } else {
        // Edge handles: n, s, w, e
        const left = init.x;
        const top = init.y;
        const right = init.x + init.width;
        const bottom = init.y + init.height;
        const cx = left + init.width / 2;
        const cy = top + init.height / 2;

        if (drag.handle === "n" || drag.handle === "s") {
          const anchorY = drag.handle === "n" ? bottom : top;
          const newH =
            drag.handle === "n"
              ? clamp(anchorY - curY, MIN_NORM, anchorY)
              : clamp(curY - anchorY, MIN_NORM, 1 - anchorY);
          const newY = drag.handle === "n" ? anchorY - newH : anchorY;

          if (normRatio !== null) {
            let w = newH * normRatio;
            let h = newH;
            if (w > 1) {
              w = 1;
              h = w / normRatio;
            }
            const x = clamp(cx - w / 2, 0, 1 - w);
            const y = drag.handle === "n" ? anchorY - h : anchorY;
            next = { x, y: clamp(y, 0, 1 - h), width: w, height: h };
          } else {
            next = { x: left, y: newY, width: init.width, height: newH };
          }
        } else {
          const anchorX = drag.handle === "w" ? right : left;
          const newW =
            drag.handle === "w"
              ? clamp(anchorX - curX, MIN_NORM, anchorX)
              : clamp(curX - anchorX, MIN_NORM, 1 - anchorX);
          const newX = drag.handle === "w" ? anchorX - newW : anchorX;

          if (normRatio !== null) {
            let h = newW / normRatio;
            let w = newW;
            if (h > 1) {
              h = 1;
              w = h * normRatio;
            }
            const y = clamp(cy - h / 2, 0, 1 - h);
            const x = drag.handle === "w" ? anchorX - w : anchorX;
            next = { x: clamp(x, 0, 1 - w), y, width: w, height: h };
          } else {
            next = { x: newX, y: top, width: newW, height: init.height };
          }
        }
      }

      onPreview(normalizeCropRect(next));
    },
    [normRatio, onPreview],
  );

  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      setActiveHandle(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      onCommit();
    },
    [onCommit],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onDirectCommit(null);
        return;
      }
      const stepPx = event.shiftKey ? 10 : 1;
      const stepX = stepPx / Math.max(1, imageWidth);
      const stepY = stepPx / Math.max(1, imageHeight);
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onDirectCommit(
          normalizeCropRect({ ...rect, x: clamp(rect.x - stepX, 0, 1 - rect.width) }),
        );
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onDirectCommit(
          normalizeCropRect({ ...rect, x: clamp(rect.x + stepX, 0, 1 - rect.width) }),
        );
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        onDirectCommit(
          normalizeCropRect({ ...rect, y: clamp(rect.y - stepY, 0, 1 - rect.height) }),
        );
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        onDirectCommit(
          normalizeCropRect({ ...rect, y: clamp(rect.y + stepY, 0, 1 - rect.height) }),
        );
      }
    },
    [disabled, imageHeight, imageWidth, onDirectCommit, rect],
  );

  const leftPct = `${rect.x * 100}%`;
  const topPct = `${rect.y * 100}%`;
  const widthPct = `${rect.width * 100}%`;
  const heightPct = `${rect.height * 100}%`;
  const rightPct = `${(1 - rect.x - rect.width) * 100}%`;
  const bottomPct = `${(1 - rect.y - rect.height) * 100}%`;

  const cropPxW = Math.max(1, Math.round(rect.width * imageWidth));
  const cropPxH = Math.max(1, Math.round(rect.height * imageHeight));

  return (
    <div
      ref={overlayRef}
      data-testid="image-editor-crop-overlay"
      tabIndex={disabled ? -1 : 0}
      aria-label="Interactive crop frame"
      onPointerDown={(e) => beginDrag("draw", e)}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={handleKeyDown}
      className="absolute inset-0 z-10 select-none touch-none outline-none"
      style={{ cursor: activeHandle ? undefined : "crosshair" }}
    >
      {/* Dimmed exterior scrim (4 non-overlapping rects) */}
      <div
        className="pointer-events-none absolute left-0 right-0 top-0 bg-black/55"
        style={{ height: topPct }}
      />
      <div
        className="pointer-events-none absolute bottom-0 left-0 right-0 bg-black/55"
        style={{ height: bottomPct }}
      />
      <div
        className="pointer-events-none absolute left-0 bg-black/55"
        style={{ top: topPct, height: heightPct, width: leftPct }}
      />
      <div
        className="pointer-events-none absolute right-0 bg-black/55"
        style={{ top: topPct, height: heightPct, width: rightPct }}
      />

      {/* Interactive Crop Frame */}
      <div
        data-testid="image-editor-crop-box"
        onPointerDown={(e) => beginDrag("move", e)}
        className="absolute border-[1.5px] border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
        style={{
          left: leftPct,
          top: topPct,
          width: widthPct,
          height: heightPct,
          cursor: activeHandle === "move" ? "grabbing" : "grab",
        }}
      >
        {/* Guide Grid */}
        {gridMode === "thirds" && (
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute inset-y-0 left-1/3 w-px bg-white/45 shadow-[0_0_1px_rgba(0,0,0,0.5)]" />
            <div className="absolute inset-y-0 left-2/3 w-px bg-white/45 shadow-[0_0_1px_rgba(0,0,0,0.5)]" />
            <div className="absolute inset-x-0 top-1/3 h-px bg-white/45 shadow-[0_0_1px_rgba(0,0,0,0.5)]" />
            <div className="absolute inset-x-0 top-2/3 h-px bg-white/45 shadow-[0_0_1px_rgba(0,0,0,0.5)]" />
          </div>
        )}
        {gridMode === "center" && (
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute inset-y-0 left-1/2 w-px bg-white/55" />
            <div className="absolute inset-x-0 top-1/2 h-px bg-white/55" />
          </div>
        )}

        {/* Live pixel dimensions pill */}
        <div
          data-testid="image-editor-crop-size-badge"
          className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white shadow"
        >
          {`${cropPxW} × ${cropPxH} px`}
        </div>

        {/* 4 Edge Handles */}
        <div
          data-testid="crop-handle-n"
          onPointerDown={(e) => beginDrag("n", e)}
          className="absolute -top-2 left-3 right-3 flex h-4 cursor-ns-resize items-center justify-center"
        >
          <span className="h-1 w-8 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-s"
          onPointerDown={(e) => beginDrag("s", e)}
          className="absolute -bottom-2 left-3 right-3 flex h-4 cursor-ns-resize items-center justify-center"
        >
          <span className="h-1 w-8 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-w"
          onPointerDown={(e) => beginDrag("w", e)}
          className="absolute -left-2 bottom-3 top-3 flex w-4 cursor-ew-resize items-center justify-center"
        >
          <span className="h-8 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-e"
          onPointerDown={(e) => beginDrag("e", e)}
          className="absolute -right-2 bottom-3 top-3 flex w-4 cursor-ew-resize items-center justify-center"
        >
          <span className="h-8 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>

        {/* 4 Corner L-Handles */}
        <div
          data-testid="crop-handle-nw"
          onPointerDown={(e) => beginDrag("nw", e)}
          className="absolute -left-2 -top-2 size-5 cursor-nwse-resize"
        >
          <span className="absolute left-1.5 top-1.5 h-3.5 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
          <span className="absolute left-1.5 top-1.5 h-1 w-3.5 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-ne"
          onPointerDown={(e) => beginDrag("ne", e)}
          className="absolute -right-2 -top-2 size-5 cursor-nesw-resize"
        >
          <span className="absolute right-1.5 top-1.5 h-3.5 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
          <span className="absolute right-1.5 top-1.5 h-1 w-3.5 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-sw"
          onPointerDown={(e) => beginDrag("sw", e)}
          className="absolute -bottom-2 -left-2 size-5 cursor-nesw-resize"
        >
          <span className="absolute bottom-1.5 left-1.5 h-3.5 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
          <span className="absolute bottom-1.5 left-1.5 h-1 w-3.5 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
        <div
          data-testid="crop-handle-se"
          onPointerDown={(e) => beginDrag("se", e)}
          className="absolute -bottom-2 -right-2 size-5 cursor-nwse-resize"
        >
          <span className="absolute bottom-1.5 right-1.5 h-3.5 w-1 rounded-full bg-white shadow ring-1 ring-black/35" />
          <span className="absolute bottom-1.5 right-1.5 h-1 w-3.5 rounded-full bg-white shadow ring-1 ring-black/35" />
        </div>
      </div>
    </div>
  );
}
