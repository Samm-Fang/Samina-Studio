import { useConverterStore } from "../../stores/converter";
import { useI18n } from "../../i18n/context";
import { ColorMode, ModelingMode } from "../../api/types";
import Checkbox from "../ui/Checkbox";
import Slider from "../ui/Slider";
import { StatusBanner } from "../ui/panelPrimitives";
import { WIKI_DOCS } from "../../utils/wikiDocs";

export default function CloisonneSettings() {
  const { t } = useI18n();
  const enable_cloisonne = useConverterStore((s) => s.enable_cloisonne);
  const wire_width_mm = useConverterStore((s) => s.wire_width_mm);
  const wire_height_mm = useConverterStore((s) => s.wire_height_mm);
  const modeling_mode = useConverterStore((s) => s.modeling_mode);
  const setEnableCloisonne = useConverterStore((s) => s.setEnableCloisonne);
  const setWireWidthMm = useConverterStore((s) => s.setWireWidthMm);
  const setWireHeightMm = useConverterStore((s) => s.setWireHeightMm);

  const colorMode = useConverterStore((s) => s.color_mode);
  const sourceVersion = useConverterStore((s) => s.source_version);
  const unsupportedMode = modeling_mode !== ModelingMode.HIGH_FIDELITY && modeling_mode !== ModelingMode.PIXEL;
  const fiveColor = sourceVersion !== "material" && colorMode === ColorMode.FIVE_COLOR_EXT;
  const disabled = unsupportedMode || fiveColor;

  return (
    <div className="flex flex-col gap-4">
      {(disabled || enable_cloisonne) && (
        <StatusBanner tone={disabled ? "warning" : "info"}>
          {t(unsupportedMode
            ? "cloisonne_raster_required"
            : fiveColor ? "cloisonne_five_color_unsupported" : "cloisonne_face_up_notice")}
        </StatusBanner>
      )}
      <Checkbox
        label={t("cloisonne_enable")}
        checked={enable_cloisonne && !disabled}
        onChange={setEnableCloisonne}
        disabled={disabled}
        tooltip={t("cloisonne_enable_hint")}
        wikiPath={WIKI_DOCS.cloisonne}
      />
      {enable_cloisonne && !disabled && (
        <>
          <Slider label={t("cloisonne_wire_width")} tooltip={t("cloisonne_wire_width_hint")} wikiPath={WIKI_DOCS.cloisonne} value={wire_width_mm} min={0.2} max={1.2} step={0.1} unit="mm" onChange={setWireWidthMm} />
          <Slider label={t("cloisonne_wire_height")} tooltip={t("cloisonne_wire_height_hint")} wikiPath={WIKI_DOCS.cloisonne} value={wire_height_mm} min={0.04} max={1.0} step={0.04} unit="mm" onChange={setWireHeightMm} />
        </>
      )}
    </div>
  );
}
