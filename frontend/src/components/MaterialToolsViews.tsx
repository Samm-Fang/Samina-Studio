import { useId, useState, type ReactNode } from "react";
import { useI18n } from "../i18n/context";
import GradientCardExtractPanel from "./GradientCardExtractPanel";
import MaterialGamutPanel from "./MaterialGamutPanel";
import MaterialRecipeQueryPanel from "./MaterialRecipeQueryPanel";
import NavTabStrip from "./widget/NavTabStrip";
import { NAV_TAB_INDICATOR_CLASS, secondaryNavTabClass } from "./widget/navTabStyles";

interface MaterialToolView {
  label: string;
  content: ReactNode;
}

function MaterialToolViews({
  label,
  views,
}: {
  label: string;
  views: [MaterialToolView, MaterialToolView];
}) {
  const id = useId();
  const [view, setView] = useState(0);
  const [visited, setVisited] = useState([true, false]);
  const selectView = (index: number) => {
    setView(index);
    setVisited((previous) => previous.map((value, item) => value || item === index));
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--md-surface)]">
      <div className="panel-divider shrink-0 border-b bg-[var(--md-surface-container-low)] px-4">
        <NavTabStrip>
          <div className="flex gap-1" role="tablist" aria-label={label}>
            {views.map((item, index) => (
              <button
                key={index}
                id={`${id}-tab-${index}`}
                type="button"
                role="tab"
                aria-selected={view === index}
                aria-controls={`${id}-panel-${index}`}
                tabIndex={view === index ? 0 : -1}
                className={secondaryNavTabClass(view === index, false)}
                onClick={() => selectView(index)}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index;
                  selectView(next);
                  document.getElementById(`${id}-tab-${next}`)?.focus();
                }}
              >
                {view === index && <span className={NAV_TAB_INDICATOR_CLASS} aria-hidden="true" />}
                <span className="relative">{item.label}</span>
              </button>
            ))}
          </div>
        </NavTabStrip>
      </div>
      {views.map((item, index) => (
        <div
          key={index}
          id={`${id}-panel-${index}`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${index}`}
          hidden={view !== index}
          className="min-h-0 flex-1 overflow-hidden"
        >
          {visited[index] && item.content}
        </div>
      ))}
    </div>
  );
}

export function MaterialRecipeViews() {
  const { t } = useI18n();
  return (
    <MaterialToolViews
      label={t("tab.materialRecipe")}
      views={[
        { label: t("material_recipe_view_layers"), content: <MaterialRecipeQueryPanel /> },
        { label: t("material_recipe_view_gamut"), content: <MaterialGamutPanel /> },
      ]}
    />
  );
}

/**
 * Unified material entry view: real gradient-card extraction and virtual filament entry
 * live inside ``GradientCardExtractPanel`` behind the inline "录入虚拟耗材" switch.
 */
export function MaterialEntryViews() {
  return <GradientCardExtractPanel />;
}
