import { useEffect, useState } from "react";

interface FileUrlEntry {
  url: string;
  refs: number;
  revokeTimer: number | null;
}

const REVOKE_GRACE_MS = 180;
const fileUrlPool = new WeakMap<File, FileUrlEntry>();

/**
 * Acquire a ref-counted `blob:` URL for a File.
 * Sharing one URL per File with a short grace-period revoke eliminates
 * React StrictMode remount races and `net::ERR_FILE_NOT_FOUND` console errors
 * when multiple views (object list thumbnails, layout SVG, edge sampler) read the same asset.
 */
export function acquireFileObjectUrl(file: File): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const existing = fileUrlPool.get(file);
  if (existing) {
    if (existing.revokeTimer !== null) {
      window.clearTimeout(existing.revokeTimer);
      existing.revokeTimer = null;
    }
    existing.refs += 1;
    return existing.url;
  }
  const url = URL.createObjectURL(file);
  fileUrlPool.set(file, { url, refs: 1, revokeTimer: null });
  return url;
}

export function releaseFileObjectUrl(file: File): void {
  const entry = fileUrlPool.get(file);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) return;
  if (entry.revokeTimer !== null) return;
  const doRevoke = () => {
    const current = fileUrlPool.get(file);
    if (!current || current !== entry || current.refs > 0) return;
    fileUrlPool.delete(file);
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(current.url);
    }
  };
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    entry.revokeTimer = window.setTimeout(doRevoke, REVOKE_GRACE_MS);
  } else {
    doRevoke();
  }
}

/** React hook returning a stable, ref-counted object URL for a File (or null). */
export function useFileObjectUrl(file: File | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const acquired = acquireFileObjectUrl(file);
    setUrl(acquired);
    return () => {
      releaseFileObjectUrl(file);
    };
  }, [file]);

  return file ? url : null;
}
