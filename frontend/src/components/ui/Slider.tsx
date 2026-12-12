import { useState, useEffect, useCallback, useMemo } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cx } from "./panelPrimitives";
import HelpDot from "./HelpDot";
import type { WikiDocPath } from "../../utils/wikiDocs";

interface SliderProps {
  className?: string;
  label: string;
  value: number;
  min: number;
  /** Optional data-testid forwarded to the underlying range input. */
  /** 可选的 data-testid，转发给底层 range 输入。 */
  "data-testid"?: string;
  max: number;
  /** Optional upper bound for precise text entry; defaults to the range max. */
  /** 可选的精确文本输入上限；未提供时沿用滑轨上限。 */
  inputMax?: number;
  step: number;
  /** Positive bounds only. Pointer distance is logarithmic; keys and text use actual values. */
  scale?: "linear" | "logarithmic";
  onChange: (value: number) => void;
  /** Optional normalizer for committed text input before display and onChange. */
  /** 可选的文本输入标准化函数，在显示和触发 onChange 前应用。 */
  normalizeTextValue?: (value: number) => number;
  disabled?: boolean;
  unit?: string;
  tooltip?: string;
  wikiPath?: WikiDocPath;
  displayDecimals?: number;
  minInputWidthCh?: number;
  /** Replace the resting numeric field and accessible value at the upper endpoint. */
  maxValueLabel?: string;
}

export default function Slider(props: SliderProps) {
  const {
  className,
  label,
  value,
  min,
  max,
  inputMax,
  step,
  scale = "linear",
  onChange,
  normalizeTextValue,
  disabled = false,
  unit,
  tooltip,
  wikiPath,
  displayDecimals,
  minInputWidthCh,
  } = props;
  const testId = props["data-testid"];
  const displayValue = props.maxValueLabel ? Math.min(value, max) : value;
  const endpointLabel = displayValue >= max ? props.maxValueLabel : undefined;
  const preciseInputMax = inputMax ?? max;
  // 输入框的本地文本状态，编辑时不立即同步外部 value
  const [inputText, setInputText] = useState(() => formatValue(displayValue, step, displayDecimals));
  const [isFocused, setIsFocused] = useState(false);

  // 外部 value 变化时，如果输入框没有焦点，同步显示
  useEffect(() => {
    if (!isFocused) {
      setInputText(formatValue(displayValue, step, displayDecimals));
    }
  }, [displayValue, step, displayDecimals, isFocused]);

  const clampAndRound = useCallback(
    (num: number) => {
      // Clamp into [min, max] and round to the display precision. We do NOT
      // re-anchor the value to a step grid based at 0: the native
      // `<input type="range">` already anchors its step grid at `min`, which
      // yields values like 0.2, 0.28, 0.36... for min=0.2/step=0.08. Forcing
      // these onto a 0-anchored grid would bump every drag emission up by
      // half a step (e.g. 1.16 → 1.20, 1.24 → 1.28), making users feel the
      // slider "auto-adds 0.08" every time they release it.
      // 只做 [min, max] 夹紧并按显示精度取整。不再把值重新对齐到以 0 为锚点
      // 的 step 网格：原生 `<input type="range">` 自身以 `min` 为锚点（例如
      // min=0.2/step=0.08 会发出 0.2、0.28、0.36…）。若强制对齐到 0 锚点，
      // 每次拖动释放都会把值向上平移半格（1.16→1.20、1.24→1.28），用户会
      // 感觉"一放手就自动加 0.08"。
      const clamped = Math.min(max, Math.max(min, num));
      const decimals = getStepDecimals(step);
      return parseFloat(clamped.toFixed(decimals));
    },
    [min, max, step],
  );

  const commitValue = useCallback(
    (text: string) => {
      // Focusing or confirming the displayed value must not round the stored
      // value when the field shows fewer decimal places than the source.
      if (text === formatValue(displayValue, step, displayDecimals) && displayValue === value) return;
      const num = parseFloat(text);
      if (!Number.isFinite(num)) {
        // 无效输入，恢复为当前值
        setInputText(formatValue(displayValue, step, displayDecimals));
        return;
      }
      // Text input is the precise-entry path: clamp to [min, inputMax] and round
      // to the display precision. Same treatment as range drag — see
      // `clampAndRound` above.
      // 文本框同样只做 [min, inputMax] 夹紧与显示精度圆整，路径与滑条拖动一致。
      const clamped = Math.min(preciseInputMax, Math.max(min, num));
      const decimals = getDisplayDecimals(step, displayDecimals);
      const final = parseFloat(clamped.toFixed(decimals));
      const normalized = normalizeTextValue?.(final) ?? final;
      onChange(normalized);
      setInputText(formatValue(normalized, step, displayDecimals));
    },
    [displayValue, value, step, min, preciseInputMax, onChange, normalizeTextValue, displayDecimals],
  );

  const stepValue = useCallback(
    (delta: 1 | -1) => {
      if (disabled) return;
      const decimals = getDisplayDecimals(step, displayDecimals);
      const next = Math.min(
        preciseInputMax,
        Math.max(min, parseFloat((displayValue + delta * step).toFixed(decimals))),
      );
      const normalized = normalizeTextValue?.(next) ?? next;
      if (normalized !== value) {
        onChange(normalized);
      }
      setInputText(formatValue(normalized, step, displayDecimals));
    },
    [disabled, displayValue, step, displayDecimals, preciseInputMax, min, normalizeTextValue, value, onChange],
  );

  const handleBlur = () => {
    setIsFocused(false);
    commitValue(inputText);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commitValue(inputText);
      (e.target as HTMLInputElement).blur();
    } else if (e.key === "Escape") {
      setInputText(formatValue(displayValue, step, displayDecimals));
      (e.target as HTMLInputElement).blur();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      stepValue(1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      stepValue(-1);
    }
  };

  // 计算输入框宽度：根据 max 值的字符数 + unit
  const formattedCurrentValue = useMemo(
    () => formatValue(displayValue, step, displayDecimals),
    [displayValue, step, displayDecimals],
  );

  const inputChars = Math.max(
    formatValue(max, step, displayDecimals).length,
    formatValue(min, step, displayDecimals).length,
    formattedCurrentValue.length,
    inputText.length,
    (endpointLabel?.length ?? 0) * 2,
    minInputWidthCh ?? 6,
  );
  const inputWidth = `${inputChars + 1}ch`;

  // When a manually entered value is above the everyday drag range, keep the
  // thumb at the range edge while preserving the exact value in the text box.
  // 手动输入值超过日常拖动范围时，滑块停在边缘，文本框仍保留精确值。
  const rangeValue = Math.min(max, Math.max(min, value));
  const logarithmic = scale === "logarithmic" && min > 0 && max > min;
  const pointerResolution = 1000;
  const logRatio = logarithmic ? Math.log(max / min) : 0;
  const pointerValue = logarithmic
    ? Math.round(Math.log(rangeValue / min) / logRatio * pointerResolution)
    : rangeValue;
  const handleRangeChange = (pointer: number) => {
    if (!logarithmic) {
      onChange(clampAndRound(pointer));
      return;
    }
    const actual = min * Math.exp(pointer / pointerResolution * logRatio);
    const snapped = clampAndRound(min + Math.round((actual - min) / step) * step);
    const next = pointer <= 0 ? min : pointer >= pointerResolution ? max : snapped;
    if (next !== value) onChange(next);
  };

  const handleRangeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!logarithmic || e.altKey || e.ctrlKey || e.metaKey) return;
    let next: number;
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowDown": next = rangeValue - step; break;
      case "ArrowRight":
      case "ArrowUp": next = rangeValue + step; break;
      case "PageDown": next = rangeValue - step * 10; break;
      case "PageUp": next = rangeValue + step * 10; break;
      case "Home": next = min; break;
      case "End": next = max; break;
      default: return;
    }
    e.preventDefault();
    const exact = clampAndRound(next);
    if (exact !== value) onChange(exact);
  };

  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <div className="flex min-w-0 items-center justify-between gap-3">
        {label && (
          <label className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
            <span className="truncate">{label}</span>
            {tooltip && <HelpDot title={label} description={tooltip} wikiPath={wikiPath} ariaLabel={tooltip} />}
          </label>
        )}
        <div
          className={cx(
            "slider-value-field flex shrink-0 items-center gap-1 rounded-[8px] border border-transparent bg-[var(--surface-well)] pr-1 transition-[border-color,box-shadow] duration-150 hover:border-[color:var(--md-outline)] focus-within:border-[var(--md-primary)] focus-within:ring-2 focus-within:ring-[var(--focus-ring)]",
            disabled && "cursor-not-allowed opacity-45",
          )}
        >
          <input
            type="text"
            inputMode="decimal"
            value={isFocused ? inputText : (endpointLabel ?? formattedCurrentValue)}
            disabled={disabled}
            onChange={(e) => setInputText(e.target.value)}
            onFocus={() => { if (props.maxValueLabel) setInputText(formattedCurrentValue); setIsFocused(true); }}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
            style={{ width: inputWidth }}
            className="min-w-0 bg-transparent px-1.5 py-1 text-center text-sm tabular-nums text-slate-700 outline-none disabled:cursor-not-allowed dark:text-slate-100"
            aria-label={`${label} value`}
          />
          {unit && (
            <span className="shrink-0 pr-0.5 text-[11px] font-medium text-slate-400 dark:text-slate-500">
              {unit}
            </span>
          )}
          <div className="flex shrink-0 flex-col border-l border-[color:var(--surface-divider)] pl-0.5">
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled || displayValue >= preciseInputMax}
              aria-label={`Increase ${label}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => stepValue(1)}
              className="flex h-3.5 w-4 items-center justify-center rounded-t-[4px] text-slate-500 transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-30 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <ChevronUp className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled || displayValue <= min}
              aria-label={`Decrease ${label}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => stepValue(-1)}
              className="flex h-3.5 w-4 items-center justify-center rounded-b-[4px] text-slate-500 transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-30 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <ChevronDown className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      <div className="flex items-center py-1.5">
        <input
          type="range"
          min={logarithmic ? 0 : min}
          max={logarithmic ? pointerResolution : max}
          step={logarithmic ? 1 : step}
          value={pointerValue}
          disabled={disabled}
          aria-label={label}
          aria-valuemin={logarithmic ? min : undefined}
          aria-valuemax={logarithmic ? max : undefined}
          aria-valuenow={logarithmic ? rangeValue : undefined}
          aria-valuetext={endpointLabel ?? (logarithmic ? formattedCurrentValue + (unit ? ` ${unit}` : "") : undefined)}
          data-testid={testId}
          onKeyDown={handleRangeKeyDown}
          onChange={(e) => handleRangeChange(Number(e.target.value))}
          className={cx(
            "slider-track w-full min-w-0 appearance-none cursor-pointer rounded-full accent-[var(--md-primary)] transition-colors duration-150",
            "h-1 bg-[var(--md-surface-container-high)]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
          )}
        />
      </div>
    </div>
  );
}

/** 根据显示精度格式化数值 */
function formatValue(val: number, step: number, displayDecimals?: number): string {
  const decimals = getDisplayDecimals(step, displayDecimals);
  return val.toFixed(decimals);
}

/** 获取 step 的小数位数 */
function getStepDecimals(step: number): number {
  const s = step.toString();
  const dot = s.indexOf(".");
  return dot === -1 ? 0 : s.length - dot - 1;
}

/** 获取输入框显示所需的小数位数 */
function getDisplayDecimals(step: number, displayDecimals?: number): number {
  return displayDecimals ?? getStepDecimals(step);
}
