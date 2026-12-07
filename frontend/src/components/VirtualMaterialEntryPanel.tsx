import { useEffect, useMemo, useState } from "react";
import { listGradientCardMaterials, saveVirtualMaterials } from "../api/extractor";
import type { SavedMaterialLibraryItem, VirtualMaterialInput } from "../api/types";
import { useI18n } from "../i18n/context";
import { parseHexColor, previewVirtualFilamentLayers } from "../utils/virtualMaterialOptics";
import Button from "./ui/Button";
import { StatusBanner } from "./ui/panelPrimitives";

interface VirtualRow {
  id: number;
  materialName: string;
  brand: string;
  materialType: string;
  hexColor: string;
  tdMm: string;
  layerHeightMm: number;
  notes: string;
}

const MATERIAL_TYPE_SUGGESTIONS = ["PLA", "PLA Basic", "PLA Matte", "PETG", "ABS", "TPU"];
const QUICK_TD_VALUES = [0.6, 2.0, 3.5, 4.0, 5.0, 6.0];
const LAYER_HEIGHT_OPTIONS = [0.04, 0.08, 0.1];

function emptyRow(id: number, defaults?: { brand?: string; materialType?: string; layerHeightMm?: number }): VirtualRow {
  return {
    id,
    materialName: "",
    brand: defaults?.brand ?? "",
    materialType: defaults?.materialType ?? "",
    hexColor: "#C96F78",
    tdMm: "4.0",
    layerHeightMm: defaults?.layerHeightMm ?? 0.08,
    notes: "",
  };
}

function parseBatchLines(
  raw: string,
  startId: number,
  defaults: { brand: string; materialType: string; layerHeightMm: number },
): VirtualRow[] {
  const rows: VirtualRow[] = [];
  let nextId = startId;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("# ")) continue;
    const parts = line.split(/[,;\t]+/).map((p) => p.trim()).filter((p) => p.length > 0);
    if (parts.length < 2) continue;
    // Detect which token is Hex and which is numeric TD
    const hexIdx = parts.findIndex((p) => /^#?[0-9a-fA-F]{6}$/.test(p));
    if (hexIdx === -1) continue;
    const hexNorm = `#${parts[hexIdx].replace(/^#/, "").toUpperCase()}`;
    const tdIdx = parts.findIndex((p, idx) => idx !== hexIdx && /^\d+(\.\d+)?$/.test(p));
    if (tdIdx === -1) continue;
    const tdStr = parts[tdIdx];
    const remaining = parts.filter((_, idx) => idx !== hexIdx && idx !== tdIdx);
    rows.push({
      id: nextId++,
      materialName: remaining[0] ?? "",
      brand: remaining[1] ?? defaults.brand,
      materialType: remaining[2] ?? defaults.materialType,
      hexColor: hexNorm,
      tdMm: tdStr,
      layerHeightMm: defaults.layerHeightMm,
      notes: remaining[3] ?? "",
    });
  }
  return rows;
}

export interface VirtualMaterialEntryPanelProps {
  /** Optional list of existing library brands for autocomplete. */
  existingBrands?: string[];
  /** Callback invoked when virtual materials are saved so parent can refresh caches. */
  onSaved?: (created: SavedMaterialLibraryItem[]) => void;
  /** Render embedded inside GradientCardExtractPanel without outer full-page chrome. */
  embedded?: boolean;
}

export default function VirtualMaterialEntryPanel({
  existingBrands,
  onSaved,
  embedded = false,
}: VirtualMaterialEntryPanelProps) {
  const { t } = useI18n();
  const [defaultBrand, setDefaultBrand] = useState("");
  const [defaultType, setDefaultType] = useState("PLA");
  const [defaultLayerHeight, setDefaultLayerHeight] = useState(0.08);
  const [rows, setRows] = useState<VirtualRow[]>([emptyRow(1)]);
  const [nextId, setNextId] = useState(2);
  const [knownBrands, setKnownBrands] = useState<string[]>(existingBrands ?? []);
  const [showBatchPaste, setShowBatchPaste] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedItems, setSavedItems] = useState<SavedMaterialLibraryItem[]>([]);

  useEffect(() => {
    if (existingBrands && existingBrands.length > 0) {
      setKnownBrands(existingBrands);
      return;
    }
    const controller = new AbortController();
    listGradientCardMaterials({ signal: controller.signal })
      .then((res) => {
        const set = new Set<string>();
        for (const item of res.materials) {
          if (item.brand?.trim()) set.add(item.brand.trim());
        }
        setKnownBrands(Array.from(set).sort((a, b) => a.localeCompare(b)));
      })
      .catch(() => {
        // Non-blocking autocomplete load
      });
    return () => controller.abort();
  }, [existingBrands]);

  const updateRow = <K extends keyof VirtualRow>(id: number, field: K, value: VirtualRow[K]) => {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  };

  const applyDefaultsToAll = () => {
    setRows((current) =>
      current.map((row) => ({
        ...row,
        brand: defaultBrand.trim() || row.brand,
        materialType: defaultType.trim() || row.materialType,
        layerHeightMm: defaultLayerHeight,
      })),
    );
  };

  const handleImportBatchText = () => {
    const parsed = parseBatchLines(batchText, nextId, {
      brand: defaultBrand.trim(),
      materialType: defaultType.trim() || "PLA",
      layerHeightMm: defaultLayerHeight,
    });
    if (parsed.length === 0) {
      setError(t("material_virtual_batch_parse_empty"));
      return;
    }
    setError(null);
    setRows((current) => {
      const hasOnlyPristineRow =
        current.length === 1 && !current[0].materialName.trim() && !current[0].brand.trim();
      return hasOnlyPristineRow ? parsed : [...current, ...parsed];
    });
    setNextId((id) => id + parsed.length);
    setBatchText("");
    setShowBatchPaste(false);
  };

  const handleSave = async () => {
    const payload: VirtualMaterialInput[] = [];
    for (const row of rows) {
      const hex = row.hexColor.trim();
      const td = Number(row.tdMm);
      if (!parseHexColor(hex) || !Number.isFinite(td) || td <= 0 || td > 100) {
        setError(t("material_virtual_invalid_row"));
        return;
      }
      payload.push({
        hex_color: `#${hex.replace(/^#/, "").toUpperCase()}`,
        td_mm: td,
        material_name: row.materialName.trim() || undefined,
        brand: (row.brand.trim() || defaultBrand.trim()) || null,
        material_type: (row.materialType.trim() || defaultType.trim()) || null,
        notes: row.notes.trim() || null,
        layer_height_mm: row.layerHeightMm,
        model: "saunderson_km_td_v3",
      });
    }
    setSaving(true);
    setError(null);
    setSavedItems([]);
    try {
      const response = await saveVirtualMaterials(payload);
      setSavedItems(response.materials);
      setRows([
        emptyRow(nextId, {
          brand: defaultBrand.trim(),
          materialType: defaultType.trim() || "PLA",
          layerHeightMm: defaultLayerHeight,
        }),
      ]);
      setNextId((id) => id + 1);
      onSaved?.(response.materials);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t("material_virtual_save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const brandDatalistId = "virtual-material-brand-suggestions";
  const typeDatalistId = "virtual-material-type-suggestions";

  const previewById = useMemo(() => {
    const map = new Map<number, ReturnType<typeof previewVirtualFilamentLayers>>();
    for (const row of rows) {
      map.set(row.id, previewVirtualFilamentLayers(row.hexColor, Number(row.tdMm), row.layerHeightMm, 8));
    }
    return map;
  }, [rows]);

  const content = (
    <div
      data-testid="virtual-material-entry-panel"
      className="mx-auto flex w-full max-w-5xl flex-col gap-4"
    >
      <datalist id={brandDatalistId}>
        {knownBrands.map((brand) => (
          <option key={brand} value={brand} />
        ))}
      </datalist>
      <datalist id={typeDatalistId}>
        {MATERIAL_TYPE_SUGGESTIONS.map((mt) => (
          <option key={mt} value={mt} />
        ))}
      </datalist>

      {/* Batch defaults & tools bar */}
      <section className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--md-on-surface)]">
              {t("material_virtual_defaults_title")}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--md-on-surface-variant)]">
              {t("material_virtual_km_footnote")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              label={t("material_virtual_batch_paste_toggle")}
              variant="secondary"
              size="sm"
              onClick={() => setShowBatchPaste((prev) => !prev)}
            />
            <Button
              label={t("material_virtual_apply_defaults")}
              variant="secondary"
              size="sm"
              onClick={applyDefaultsToAll}
            />
          </div>
        </div>

        <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_virtual_brand_label")}
            </span>
            <input
              type="text"
              list={brandDatalistId}
              data-testid="virtual-default-brand-input"
              value={defaultBrand}
              onChange={(e) => setDefaultBrand(e.target.value)}
              placeholder={t("material_virtual_brand_placeholder")}
              className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-3 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_virtual_type_label")}
            </span>
            <input
              type="text"
              list={typeDatalistId}
              data-testid="virtual-default-type-input"
              value={defaultType}
              onChange={(e) => setDefaultType(e.target.value)}
              placeholder="PLA / PETG / ABS"
              className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-3 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
            />
          </label>

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_virtual_layer_height_label")}
            </span>
            <div className="flex h-9 items-center gap-1 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-1">
              {LAYER_HEIGHT_OPTIONS.map((lh) => (
                <button
                  key={lh}
                  type="button"
                  onClick={() => setDefaultLayerHeight(lh)}
                  className={`flex-1 rounded-lg py-1 font-mono text-xs transition-colors ${
                    defaultLayerHeight === lh
                      ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-semibold"
                      : "text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                  }`}
                >
                  {lh.toFixed(2)}mm
                </button>
              ))}
            </div>
          </div>
        </div>

        {showBatchPaste && (
          <div className="mt-3 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-3">
            <label className="block text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_virtual_batch_paste_hint")}
            </label>
            <textarea
              rows={4}
              data-testid="virtual-batch-paste-textarea"
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={"Bambu 红色, #FE3D36, 4.0, 拓竹, PLA Basic\nBambu 黄色, #FFDD33, 6.0, 拓竹, PLA Basic"}
              className="mt-1.5 w-full rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface)] p-2 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button label={t("common_cancel")} size="sm" variant="secondary" onClick={() => setShowBatchPaste(false)} />
              <Button label={t("material_virtual_batch_paste_apply")} size="sm" variant="primary" onClick={handleImportBatchText} />
            </div>
          </div>
        )}
      </section>

      {error && <StatusBanner tone="error" role="alert">{error}</StatusBanner>}

      {savedItems.length > 0 && (
        <section
          data-testid="virtual-material-saved-summary"
          className="rounded-2xl border border-emerald-500/30 bg-emerald-500/8 p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
              {t("material_virtual_saved_count").replace("{count}", String(savedItems.length))}
            </span>
            <button
              type="button"
              onClick={() => setSavedItems([])}
              className="text-[11px] text-[var(--md-on-surface-variant)] hover:underline"
            >
              {t("common_close")}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {savedItems.map((item) => (
              <span
                key={item.directory_name}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-0.5 text-[11px] text-[var(--md-on-surface)]"
              >
                <span
                  className="h-2.5 w-2.5 rounded-full border border-black/15"
                  style={{
                    backgroundColor:
                      item.virtual_material?.hex_color ??
                      `rgb(${(item.estimated_rgb ?? [128, 128, 128]).join(",")})`,
                  }}
                />
                <span className="font-medium">{item.material_name}</span>
                {item.brand && (
                  <span className="text-[var(--md-on-surface-variant)]">· {item.brand}</span>
                )}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Filament entry cards */}
      <div className="space-y-3">
        {rows.map((row, idx) => {
          const preview = previewById.get(row.id) ?? null;
          const pickerHex = parseHexColor(row.hexColor)
            ? `#${row.hexColor.trim().replace(/^#/, "").toUpperCase()}`
            : "#C96F78";
          return (
            <article
              key={row.id}
              data-testid={`virtual-material-row-${idx}`}
              className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-4 transition-colors"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="h-5 w-5 rounded-full border border-black/15 shadow-xs"
                    style={{ backgroundColor: pickerHex }}
                  />
                  <span className="text-xs font-semibold text-[var(--md-on-surface)]">
                    #{idx + 1} {row.materialName.trim() || `${t("material_virtual_label")} ${pickerHex}`}
                  </span>
                  {preview && (
                    <span className="rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                      S≈{preview.scatteringS} mm⁻¹
                    </span>
                  )}
                </div>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
                    className="rounded-lg px-2 py-1 text-[11px] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)] hover:text-rose-600"
                  >
                    {t("material_virtual_remove_row")}
                  </button>
                )}
              </div>

              <div className="grid gap-2.5 md:grid-cols-12">
                <label className="flex flex-col gap-1 md:col-span-3">
                  <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_name_label")}
                  </span>
                  <input
                    type="text"
                    value={row.materialName}
                    onChange={(e) => updateRow(row.id, "materialName", e.target.value)}
                    placeholder={t("material_virtual_name_placeholder")}
                    className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  />
                </label>

                <label className="flex flex-col gap-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_brand_label")}
                  </span>
                  <input
                    type="text"
                    list={brandDatalistId}
                    value={row.brand}
                    onChange={(e) => updateRow(row.id, "brand", e.target.value)}
                    placeholder={defaultBrand || t("material_virtual_brand_placeholder")}
                    className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  />
                </label>

                <label className="flex flex-col gap-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_type_label")}
                  </span>
                  <input
                    type="text"
                    list={typeDatalistId}
                    value={row.materialType}
                    onChange={(e) => updateRow(row.id, "materialType", e.target.value)}
                    placeholder={defaultType || "PLA"}
                    className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  />
                </label>

                <label className="flex flex-col gap-1 md:col-span-3">
                  <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_hex_label")}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      aria-label={t("material_virtual_hex_label")}
                      value={pickerHex}
                      onChange={(e) => updateRow(row.id, "hexColor", e.target.value.toUpperCase())}
                      className="h-9 w-9 shrink-0 cursor-pointer rounded-lg border border-[var(--md-outline-variant)] bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      value={row.hexColor}
                      onChange={(e) => updateRow(row.id, "hexColor", e.target.value.toUpperCase())}
                      placeholder="#C96F78"
                      className="h-9 w-full min-w-0 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                    />
                  </div>
                </label>

                <label className="flex flex-col gap-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_td_label")}
                  </span>
                  <input
                    type="number"
                    min={0.05}
                    max={100}
                    step={0.1}
                    value={row.tdMm}
                    onChange={(e) => updateRow(row.id, "tdMm", e.target.value)}
                    className="h-9 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  />
                </label>
              </div>

              <div className="mt-2.5 grid gap-2.5 md:grid-cols-12 items-center">
                <div className="flex flex-wrap items-center gap-1 md:col-span-5">
                  <span className="text-[10px] text-[var(--md-on-surface-variant)]">TD:</span>
                  {QUICK_TD_VALUES.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => updateRow(row.id, "tdMm", String(preset))}
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] transition-colors ${
                        Number(row.tdMm) === preset
                          ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-semibold"
                          : "bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                      }`}
                    >
                      {preset.toFixed(1)}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2 md:col-span-7">
                  <span className="shrink-0 text-[11px] text-[var(--md-on-surface-variant)]">
                    {t("material_virtual_notes_label")}
                  </span>
                  <input
                    type="text"
                    value={row.notes}
                    onChange={(e) => updateRow(row.id, "notes", e.target.value)}
                    placeholder={t("material_virtual_notes_placeholder")}
                    className="h-8 w-full min-w-0 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2.5 text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  />
                </label>
              </div>

              {/* Live Kubelka-Munk optical preview strip */}
              {preview && (
                <div className="mt-3 grid gap-2 border-t border-[var(--md-outline-variant)]/60 pt-2.5 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--md-on-surface-variant)]">
                      <span>{t("material_virtual_preview_white")}</span>
                      <span className="font-mono">1–8 × {row.layerHeightMm}mm</span>
                    </div>
                    <div className="grid h-4 grid-cols-8 overflow-hidden rounded-lg border border-[var(--md-outline-variant)]">
                      {preview.whiteLayers.map((hex, i) => (
                        <div
                          key={i}
                          style={{ backgroundColor: hex }}
                          title={`L${i + 1} (${((i + 1) * row.layerHeightMm).toFixed(2)}mm): ${hex}`}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--md-on-surface-variant)]">
                      <span>{t("material_virtual_preview_black")}</span>
                      <span className="font-mono">1–8 × {row.layerHeightMm}mm</span>
                    </div>
                    <div className="grid h-4 grid-cols-8 overflow-hidden rounded-lg border border-[var(--md-outline-variant)]">
                      {preview.blackLayers.map((hex, i) => (
                        <div
                          key={i}
                          style={{ backgroundColor: hex }}
                          title={`L${i + 1} (${((i + 1) * row.layerHeightMm).toFixed(2)}mm): ${hex}`}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {/* Footer actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-4 py-3">
        <div className="flex items-center gap-2">
          <Button
            label={t("material_virtual_add_row")}
            variant="secondary"
            size="sm"
            onClick={() => {
              setRows((current) => [
                ...current,
                emptyRow(nextId, {
                  brand: defaultBrand.trim(),
                  materialType: defaultType.trim() || "PLA",
                  layerHeightMm: defaultLayerHeight,
                }),
              ]);
              setNextId((id) => id + 1);
            }}
          />
          <span className="text-xs text-[var(--md-on-surface-variant)]">
            {t("material_virtual_row_count").replace("{count}", String(rows.length))}
          </span>
        </div>

        <Button
          label={saving ? t("material_virtual_saving") : t("material_virtual_save")}
          variant="primary"
          size="sm"
          disabled={saving}
          onClick={() => void handleSave()}
          data-testid="virtual-material-save-btn"
        />
      </div>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="h-full overflow-y-auto overscroll-y-contain bg-[var(--md-surface)] p-4 sm:p-6">
      {content}
    </div>
  );
}
