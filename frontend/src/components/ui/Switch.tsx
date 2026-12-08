import { cx } from "./panelPrimitives";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  checkedLabel?: string;
  uncheckedLabel?: string;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
}

export function SwitchTrack({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "relative inline-flex h-6 w-11 shrink-0 rounded-full border transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)]",
        checked
          ? "border-transparent bg-[var(--md-primary)]"
          : "border-[var(--md-outline)] bg-[var(--md-surface-container-high)]"
      )}
    >
      <span
        className={cx(
          "absolute top-1/2 -translate-y-1/2 rounded-full transition-[left,width,height,background-color] duration-150 ease-[cubic-bezier(0.2,0,0,1)]",
          checked
            ? "left-[22px] h-4 w-4 bg-white"
            : "left-1 h-3.5 w-3.5 bg-[var(--md-on-surface-variant)]"
        )}
      />
    </span>
  );
}

export default function Switch({
  checked,
  onChange,
  checkedLabel,
  uncheckedLabel,
  disabled = false,
  ariaLabel,
  testId,
}: SwitchProps) {
  const hasStateLabel = Boolean(checkedLabel || uncheckedLabel);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "inline-flex shrink-0 items-center gap-2 rounded-full transition-[opacity,transform] duration-150 focus:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus-ring)]",
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:opacity-90 active:scale-[0.96]"
      )}
    >
      {hasStateLabel && (
        <span
          className={cx(
            "select-none text-[11px] font-medium transition-colors duration-150",
            checked ? "text-[var(--md-on-primary-container)]" : "text-slate-500 dark:text-slate-400"
          )}
        >
          {checked ? checkedLabel : uncheckedLabel}
        </span>
      )}
      <SwitchTrack checked={checked} />
    </button>
  );
}
