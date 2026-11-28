import { useConverterStore } from "../../stores/converter";
import { useI18n } from "../../i18n/context";
import Checkbox from "../ui/Checkbox";
import Slider from "../ui/Slider";
import { WIKI_DOCS } from "../../utils/wikiDocs";

export default function CoatingSettings() {
  const { t } = useI18n();
  const enable_coating = useConverterStore((s) => s.enable_coating);
  const coating_height_mm = useConverterStore((s) => s.coating_height_mm);
  const setEnableCoating = useConverterStore((s) => s.setEnableCoating);
  const setCoatingHeightMm = useConverterStore((s) => s.setCoatingHeightMm);

  return (
    <div className="flex flex-col gap-3" data-tutorial="coating-settings">
      <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-panel)] px-2.5 py-2 text-[11px] leading-4 text-[var(--studio-muted)]">
        <span
          data-testid="coating-global-plate-badge"
          className="inline-flex w-fit items-center rounded-full border border-[var(--studio-line)] bg-[var(--studio-selected)] px-2 py-0.5 text-[10px] font-semibold text-[var(--studio-text)]"
        >
          {t("coating_global_plate_badge")}
        </span>
        <p data-testid="coating-global-plate-hint" className="m-0">
          {t("coating_global_plate_hint")}
        </p>
      </div>
      <Checkbox
        label={t("coating_enable")}
        checked={enable_coating}
        onChange={setEnableCoating}
        tooltip={t("coating_enable_hint")}
        wikiPath={WIKI_DOCS.transparentCoating}
      />
      {enable_coating && (
        <Slider
          label={t("coating_height")}
          tooltip={t("coating_height_hint")}
          wikiPath={WIKI_DOCS.transparentCoating}
          value={coating_height_mm}
          min={0.04}
          max={0.12}
          step={0.04}
          unit="mm"
          onChange={setCoatingHeightMm}
        />
      )}
    </div>
  );
}
