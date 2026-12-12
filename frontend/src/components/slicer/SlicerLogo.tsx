import { useState } from "react";
import { Layers } from "lucide-react";

import {
  getSlicerLogoSource,
  resolveSlicerBrandingId,
} from "../../utils/slicerBranding";
import { cx } from "../ui/panelPrimitives";
import Md3CircularProgress from "../ui/Md3CircularProgress";

export interface SlicerLogoProps {
  slicerId: string;
  variant?: "surface" | "onBrand";
  loading?: boolean;
  className?: string;
}

export default function SlicerLogo({
  slicerId,
  variant = "surface",
  loading = false,
  className,
}: SlicerLogoProps) {
  const brandingId = resolveSlicerBrandingId(slicerId);
  const logoSource = getSlicerLogoSource(slicerId);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const showImage = Boolean(logoSource && failedSource !== logoSource);

  return (
    <span
      aria-hidden="true"
      data-testid={`slicer-logo-${brandingId || "unknown"}`}
      className={cx(
        "inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border",
        variant === "onBrand"
          ? "border-white/45 bg-white/90 shadow-sm"
          : "border-slate-200/80 bg-slate-50/95 shadow-sm dark:border-slate-600/80 dark:bg-slate-800/95",
        className,
      )}
    >
      {loading ? (
        <Md3CircularProgress
          data-testid="slicer-logo-spinner"
          size={16}
          className="animate-spin text-slate-600 dark:text-slate-300"
        />
      ) : showImage && logoSource ? (
        <img
          data-testid="slicer-logo-image"
          src={logoSource}
          alt=""
          role="presentation"
          className="h-5 w-5 object-contain"
          onError={() => setFailedSource(logoSource)}
        />
      ) : (
        <Layers
          data-testid="slicer-logo-fallback"
          aria-hidden="true"
          className={cx(
            "h-5 w-5",
            variant === "onBrand" ? "text-slate-700" : "text-slate-500 dark:text-slate-300",
          )}
          strokeWidth={1.8}
        />
      )}
    </span>
  );
}
