import type { ReactNode } from "react";
import Md3CircularProgress from "./Md3CircularProgress";

/** Keep the original footprint while loading; only the centered spinner is visible. */
export default function ButtonContent({ loading, children }: { loading: boolean; children: ReactNode }) {
  return <>
    <span className={`inline-flex min-w-0 items-center justify-center gap-2 ${loading ? "invisible" : ""}`} aria-hidden={loading || undefined}>{children}</span>
    {loading && <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <Md3CircularProgress size={16} className="animate-spin" />
    </span>}
  </>;
}
