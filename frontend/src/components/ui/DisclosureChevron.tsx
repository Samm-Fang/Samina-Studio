import { ChevronRight } from "lucide-react";

/** Shared indicator for expandable content; dropdown selectors keep their own affordance. */
export default function DisclosureChevron({ expanded = false }: { expanded?: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      strokeWidth={2}
      className={`disclosure-chevron h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 dark:text-slate-400 ${expanded ? "rotate-90" : ""}`}
    />
  );
}
