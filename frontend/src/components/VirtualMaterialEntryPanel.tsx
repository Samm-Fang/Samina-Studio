import { useId, useRef, useState, type FormEvent } from "react";
import { saveVirtualMaterials } from "../api/extractor";
import type { VirtualMaterialInput } from "../api/types";
import { useI18n } from "../i18n/context";
import Button from "./ui/Button";
import { StatusBanner, workstationFieldLabelClass, workstationInputClass } from "./ui/panelPrimitives";

type EntryRow = { id: number; name: string; hex: string; td: string };
type InvalidField = "hex" | "td";
const HEX_COLOR = /^#?[0-9a-f]{6}$/i;
const MAX_ROWS = 50;

function emptyRow(id: number): EntryRow {
  return { id, name: "", hex: "", td: "" };
}

function validationErrors(row: EntryRow) {
  const td = Number(row.td);
  return {
    hex: !HEX_COLOR.test(row.hex.trim()),
    td: !Number.isFinite(td) || td <= 0,
  };
}

export default function VirtualMaterialEntryPanel() {
  const { t } = useI18n();
  const prefix = useId();
  const nextRowId = useRef(1);
  const [rows, setRows] = useState([emptyRow(0)]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [savedCount, setSavedCount] = useState(0);

  function updateRow(id: number, key: "name" | "hex" | "td", value: string) {
    setRows((previous) => previous.map((row) => row.id === id ? { ...row, [key]: value } : row));
    setSaveError(false);
    setSavedCount(0);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setAttempted(true);
    setSavedCount(0);
    setSaveError(false);
    const payload: VirtualMaterialInput[] = [];
    for (const row of rows) {
      const errors = validationErrors(row);
      const field: InvalidField | null = errors.hex ? "hex" : errors.td ? "td" : null;
      if (field) {
        const input = event.currentTarget.elements.namedItem(`${prefix}-${row.id}-${field}`);
        if (input instanceof HTMLInputElement) input.focus();
        return;
      }
      payload.push({
        hex_color: row.hex.trim(),
        td_mm: Number(row.td),
        ...(row.name.trim() ? { material_name: row.name.trim() } : {}),
      });
    }
    setSaving(true);
    try {
      const response = await saveVirtualMaterials(payload);
      setSavedCount(response.materials.length);
      setRows([emptyRow(nextRowId.current++)]);
      setAttempted(false);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <form className="mx-auto max-w-4xl space-y-5" noValidate onSubmit={(event) => void submit(event)}>
        <StatusBanner tone="warning">{t("material_virtual_use_warning")}</StatusBanner>
        <fieldset className="min-w-0 space-y-3" disabled={saving}>
          <legend className="sr-only">{t("material_virtual_label")}</legend>
          {rows.map((row, index) => {
            const baseId = `${prefix}-${row.id}`;
            const errors = validationErrors(row);
            const preview = row.hex.trim().replace(/^#/, "");
            return (
              <div key={row.id} className="panel-divider grid items-start gap-3 border-b pb-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)_minmax(0,9rem)_auto]">
                <label className="min-w-0 space-y-1" htmlFor={`${baseId}-name`}>
                  <span className={workstationFieldLabelClass}>{t("material_virtual_name")}</span>
                  <input id={`${baseId}-name`} className={`${workstationInputClass} w-full`} maxLength={120}
                    value={row.name} onChange={(event) => updateRow(row.id, "name", event.target.value)} />
                </label>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`${baseId}-hex`} className={workstationFieldLabelClass}>{t("material_virtual_hex")}</label>
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className="panel-well size-7 shrink-0 rounded-md border border-black/15"
                      style={{ backgroundColor: errors.hex ? undefined : `#${preview}` }} />
                    <input id={`${baseId}-hex`} name={`${baseId}-hex`} required placeholder={t("material_virtual_hex_placeholder")} autoComplete="off"
                      aria-invalid={attempted && errors.hex}
                      aria-describedby={attempted && errors.hex ? `${baseId}-hex-error` : undefined}
                      className={`${workstationInputClass} min-w-0 w-full font-mono`} value={row.hex}
                      onChange={(event) => updateRow(row.id, "hex", event.target.value)} />
                  </div>
                  {attempted && errors.hex && <p id={`${baseId}-hex-error`} className="text-xs">{t("material_virtual_hex_error")}</p>}
                </div>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`${baseId}-td`} className={workstationFieldLabelClass}>{t("material_virtual_td")}</label>
                  <input id={`${baseId}-td`} name={`${baseId}-td`} required type="number" inputMode="decimal" step="any"
                    aria-invalid={attempted && errors.td}
                    aria-describedby={attempted && errors.td ? `${baseId}-td-error` : undefined}
                    className={`${workstationInputClass} w-full tabular-nums`} value={row.td}
                    onChange={(event) => updateRow(row.id, "td", event.target.value)} />
                  {attempted && errors.td && <p id={`${baseId}-td-error`} className="text-xs">{t("material_virtual_td_error")}</p>}
                </div>
                {rows.length > 1 && (
                  <button type="button"
                    aria-label={t("material_virtual_remove_row").replace("{index}", String(index + 1))}
                    className="ghost-control w-fit rounded-lg px-3 py-2 text-sm sm:mt-6"
                    onClick={() => setRows((previous) => previous.filter((item) => item.id !== row.id))}
                  >
                    {t("material_virtual_remove")}
                  </button>
                )}
              </div>
            );
          })}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button label={t("material_virtual_add_row")} disabled={saving || rows.length >= MAX_ROWS}
            onClick={() => setRows([...rows, emptyRow(nextRowId.current++)])} />
          <Button label={t("material_virtual_save")} type="submit" variant="primary" loading={saving} />
        </div>
        {saveError && <StatusBanner tone="error" role="alert">{t("material_virtual_save_error")}</StatusBanner>}
        {savedCount > 0 && (
          <StatusBanner tone="success" role="status">
            {t("material_virtual_saved").replace("{count}", String(savedCount))}
          </StatusBanner>
        )}
      </form>
    </div>
  );
}
