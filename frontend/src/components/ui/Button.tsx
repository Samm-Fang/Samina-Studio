import ButtonContent from "./ButtonContent";
import type { ReactNode } from "react";
import { cx } from "./panelPrimitives";

export type ButtonVariant = "primary" | "tonal" | "secondary" | "ghost";

export type ButtonTone = "default" | "danger";

interface ButtonProps {
  label: string;
  onClick?: () => void;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  loading?: boolean;
  variant?: ButtonVariant;
  size?: "sm" | "md" | "icon";
  /** Red text for destructive actions. */
  tone?: ButtonTone;
  /** Ghost only: toggled-on state (fill tint, no boundary). */
  active?: boolean;
  className?: string;
  title?: string;
  icon?: ReactNode;
  /** Icon rendered before the label. 标签前的图标。 */
  leadingIcon?: ReactNode;
  "data-testid"?: string;
}

export default function Button({
  label,
  onClick,
  type = "button",
  disabled = false,
  loading = false,
  variant = "secondary",
  size = "md",
  tone = "default",
  active = false,
  className,
  title,
  icon,
  leadingIcon,
  "data-testid": dataTestId,
}: ButtonProps) {
  const isDisabled = disabled || loading;
  const isGhost = variant === "ghost";
  const isPrimary = variant === "primary" && tone !== "danger";
  const isTonal = variant === "tonal" && tone !== "danger";

  const variantClasses =
    isPrimary
      ? "action-control action-control-primary"
      : isTonal
        ? "action-control action-control-tonal"
        : variant === "ghost"
          ? "ghost-control"
          : "action-control";

  const sizeClasses =
    size === "sm"
      ? "min-h-8 rounded-full px-3 py-1 text-xs"
      : size === "icon"
        ? "h-8 w-8 shrink-0 rounded-full p-0 text-sm"
        : isPrimary || isTonal
          ? "min-h-9 rounded-full px-4 py-1.5 text-sm"
          : "min-h-8 rounded-full px-3.5 py-1.5 text-sm";

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={isDisabled}
      title={title ?? (icon ? label : undefined)}
      aria-label={icon || loading ? label : undefined}
      aria-busy={loading || undefined}
      aria-pressed={isGhost ? active : undefined}
      data-active={isGhost && active ? "true" : undefined}
      data-tone={tone}
      data-testid={dataTestId}
      className={cx(
        "relative inline-flex min-w-0 items-center justify-center font-medium transition-colors duration-150 disabled:cursor-not-allowed",
        sizeClasses,
        variantClasses,
        className
      )}
    >
      <ButtonContent loading={loading}>
      {icon ? (
        <span className="inline-flex items-center justify-center" aria-hidden="true">
          {icon}
        </span>
      ) : (
        <span className="inline-flex min-w-0 items-center justify-center gap-1.5">
          {leadingIcon && (
            <span className="inline-flex shrink-0 items-center" aria-hidden="true">
              {leadingIcon}
            </span>
          )}
          <span className="min-w-0 truncate whitespace-nowrap leading-none" translate="no">{label}</span>
        </span>
      )}
      </ButtonContent>
    </button>
  );
}
