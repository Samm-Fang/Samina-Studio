import { createStore } from "zustand/vanilla";

import { buildApiResourceUrl } from "../api/client";
import { uploadImagePreview } from "../api/system";
import type { ProjectAssets } from "./importFiles";
import { isSourceColorSvg, scanSourceColorTiles } from "./sourceColorPixels";
import type { createProjectStore } from "./store";

const PREVIEW_FORMAT = /\.(heic|heif|dng|cr2|cr3|nef|arw|orf|rw2|raf|pef|srw|raw)$/i;
const DECODE_TIMEOUT_MS = 30_000;
const MAX_CACHED_ASSETS = 512;
const fileCounts = new WeakMap<File, Promise<number | null>>();
const previews = new WeakMap<File, ReturnType<typeof uploadImagePreview>>();

/** RAW/HEIC imports and their histogram share the one decoded preview. */
export function getSourceImagePreview(file: File): ReturnType<typeof uploadImagePreview> {
  const prior = previews.get(file);
  if (prior) return prior;
  const task = uploadImagePreview(file).catch(error => {
    previews.delete(file);
    throw error;
  });
  previews.set(file, task);
  return task;
}
let countQueue = Promise.resolve();
let worker: Worker | null = null;

function workerCount(file: File): Promise<number | null> {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let pendingWorker: Worker;
    try {
      pendingWorker = worker ??= new Worker(
        new URL("./sourceColorInventory.worker.ts", import.meta.url), { type: "module" },
      );
    } catch {
      resolve(null);
      return;
    }
    const finish = (result: number | null, broken: boolean) => {
      clearTimeout(timeout);
      pendingWorker.removeEventListener("message", answer);
      pendingWorker.removeEventListener("error", fail);
      pendingWorker.removeEventListener("messageerror", fail);
      if (broken) {
        pendingWorker.terminate();
        if (worker === pendingWorker) worker = null;
      }
      resolve(result);
    };
    const answer = (event: MessageEvent<number | null>) => finish(event.data, false);
    const fail = () => finish(null, true);
    const timeout = setTimeout(fail, DECODE_TIMEOUT_MS);
    pendingWorker.addEventListener("message", answer);
    pendingWorker.addEventListener("error", fail);
    pendingWorker.addEventListener("messageerror", fail);
    try { pendingWorker.postMessage({ file }); } catch { fail(); }
  });
}

async function canvasCount(url: string, svg: boolean): Promise<number | null> {
  if (typeof Image === "undefined" || typeof document === "undefined") return null;
  const image = new Image();
  image.crossOrigin = "anonymous";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    image.src = url;
    await Promise.race([
      image.decode(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("Image color probe timed out")), DECODE_TIMEOUT_MS);
      }),
    ]);
    if (!image.naturalWidth || !image.naturalHeight) return null;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    return await scanSourceColorTiles(
      context, image, image.naturalWidth, image.naturalHeight, svg,
      () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    );
  } catch {
    return null;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    image.src = "";
  }
}

async function decodeSourceCount(file: File): Promise<number | null> {
  const count = await workerCount(file);
  if (count !== null) return count;
  if (PREVIEW_FORMAT.test(file.name) || /^image\/hei[cf]$/i.test(file.type)) {
    const preview = await getSourceImagePreview(file);
    return canvasCount(buildApiResourceUrl(preview.preview_url), false);
  }
  const url = URL.createObjectURL(file);
  try {
    return await canvasCount(url, isSourceColorSvg(file));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Exact visible decoded raster RGB count; SVG colors come from a bounded render. */
export function countImageSourceColors(file: File): Promise<number | null> {
  const cached = fileCounts.get(file);
  if (cached) return cached;
  const task = countQueue.then(() => decodeSourceCount(file)).catch(() => null);
  countQueue = task.then(() => undefined);
  fileCounts.set(file, task);
  return task;
}

export interface SourceColorInventoryState {
  maxObjectColors: number | null;
  totalObjectColors: number | null;
  countsByAsset: ReadonlyMap<string, number>;
  pending: boolean;
  estimated: boolean;
}

type CountSource = (file: File) => Promise<number | null> | number | null;

export function createSourceColorInventory(
  project: Pick<ReturnType<typeof createProjectStore>, "getState" | "subscribe">,
  assets: Pick<ProjectAssets, "get">,
  count: CountSource = countImageSourceColors,
) {
  const store = createStore<SourceColorInventoryState>(() => ({
    maxObjectColors: null,
    totalObjectColors: null,
    countsByAsset: new Map(),
    pending: false,
    estimated: false,
  }));
  const results = new Map<string, { count: number | null; estimated: boolean }>();
  let wanted: string[] = [];
  let running = false;
  let disposed = false;

  const publish = () => {
    const countsByAsset = new Map<string, number>();
    let max: number | null = null;
    let total = 0;
    let missing = 0;
    let pending = false;
    let estimated = false;
    for (const id of wanted) {
      const result = results.get(id);
      if (result?.count == null) {
        pending ||= result === undefined;
        missing += 1;
      } else {
        countsByAsset.set(id, result.count);
        max = max === null ? result.count : Math.max(max, result.count);
        total += result.count;
        estimated ||= result.estimated;
      }
    }
    store.setState({
      maxObjectColors: max,
      totalObjectColors: missing || !wanted.length ? null : total,
      countsByAsset, pending, estimated,
    });
  };

  const drain = async () => {
    if (running || disposed) return;
    running = true;
    try {
      for (;;) {
        const id = wanted.find((assetId) => !results.has(assetId));
        if (id === undefined || disposed) break;
        let result: number | null = null;
        let estimated = false;
        try {
          const file = assets.get(id);
          estimated = isSourceColorSvg(file);
          const observed = await count(file);
          if (observed !== null && Number.isSafeInteger(observed) && observed >= 0) result = observed;
        } catch { /* Unsupported sources should not block the board. */ }
        if (disposed) break;
        results.set(id, { count: result, estimated });
        if (results.size > MAX_CACHED_ASSETS) {
          const active = new Set(wanted);
          for (const candidate of results.keys()) {
            if (!active.has(candidate)) results.delete(candidate);
            if (results.size <= MAX_CACHED_ASSETS) break;
          }
        }
        if (wanted.includes(id)) publish();
      }
    } finally {
      running = false;
    }
  };

  const refresh = () => {
    const next = project.getState().document.objects
      .filter((object) => object.placement === "plate")
      .map((object) => object.workingImage.assetId);
    if (next.length === wanted.length && next.every((id, index) => id === wanted[index])) return;
    wanted = next;
    publish();
    void drain();
  };
  const unsubscribe = project.subscribe((next, prev) => {
    if (next.document !== prev.document) refresh();
  });
  refresh();
  return {
    store,
    dispose() {
      disposed = true;
      unsubscribe();
      wanted = [];
      results.clear();
    },
  };
}
