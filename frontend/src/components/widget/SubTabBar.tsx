/**
 * SubTabBar - Secondary tab bar rendered inside the main content area.
 * 二级标签栏，在主内容区内部渲染。
 *
 * Placed below the header so its height changes never affect the header,
 * eliminating layout shifts / bouncing at the top of the viewport.
 * 放在顶栏下方，其高度变化不影响顶栏，消除画面抖动。
 */
import {
  ArrowLeftRight,
  CloudDownload,
  FlaskConical,
  FolderOpen,
  Grid2x2Plus,
  ListTree,
  Palette,
  ScanSearch,
  Scissors,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { useI18n } from '../../i18n/context';
import type { TabId, ConverterSubTabId } from '../../types/widget';
import { resolvePrimaryTab } from './TabNavBar';
import { useWidgetStore } from '../../stores/widgetStore';
import { motion } from 'framer-motion';
import NavTabStrip from './NavTabStrip';
import {
  NAV_TAB_INDICATOR_CLASS,
  NAV_TAB_INDICATOR_TRANSITION,
  SECONDARY_NAV_TAB_ICON_CLASS,
  secondaryNavTabClass,
} from './navTabStyles';

type LutSubTabId = 'lut-library' | 'calibration' | 'extractor' | 'lut-manager' | 'lut-cloud-sync' | 'lut-details' | 'lut-compare' | 'five-color';
type MaterialSubTabId =
  | 'gradient-card-generate'
  | 'gradient-card-extract'
  | 'material-library'
  | 'material-cloud-sync'
  | 'material-recipe';

const CONVERTER_SUB_TAB_ICONS: Record<ConverterSubTabId, React.ReactNode> = {
  core: <Settings className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  color: <Palette className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  advanced: <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
};

const SECONDARY_TAB_ICONS: Record<LutSubTabId | MaterialSubTabId, React.ReactNode> = {
  'lut-library': <FolderOpen className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'calibration': <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'extractor': <Scissors className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'lut-manager': <Palette className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'lut-cloud-sync': <CloudDownload className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'lut-details': <ListTree className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'lut-compare': <ArrowLeftRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'five-color': <Sparkles className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'gradient-card-generate': <Grid2x2Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'gradient-card-extract': <ScanSearch className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'material-library': <FolderOpen className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'material-cloud-sync': <CloudDownload className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'material-recipe': <FlaskConical className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
};

const CONVERTER_SUB_TAB_LIST: { id: ConverterSubTabId; titleKey: string }[] = [
  { id: 'core', titleKey: 'tab.converterCore' },
  { id: 'color', titleKey: 'tab.converterColor' },
  { id: 'advanced', titleKey: 'tab.converterAdvanced' },
];

const LUT_SECONDARY_TAB_LIST: { id: LutSubTabId; titleKey: string }[] = [
  { id: 'lut-library', titleKey: 'tab.lutLibrary' },
  { id: 'lut-cloud-sync', titleKey: 'tab.lutCloudSync' },
  { id: 'calibration', titleKey: 'tab.calibration' },
  { id: 'extractor', titleKey: 'tab.extractor' },
  { id: 'lut-details', titleKey: 'tab.lutDetails' },
  { id: 'lut-compare', titleKey: 'tab.lutCompare' },
  { id: 'five-color', titleKey: 'tab.fiveColor' },
];

const MATERIAL_SECONDARY_TAB_LIST: { id: MaterialSubTabId; titleKey: string }[] = [
  { id: 'material-library', titleKey: 'tab.materialLibrary' },
  { id: 'material-cloud-sync', titleKey: 'tab.materialCloudSync' },
  { id: 'gradient-card-generate', titleKey: 'tab.gradientCardGenerate' },
  { id: 'gradient-card-extract', titleKey: 'tab.gradientCardExtract' },
  { id: 'material-recipe', titleKey: 'tab.materialRecipe' },
];

interface SubTabBarProps {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  compact?: boolean;
}

export default function SubTabBar({ activeTab, onTabChange, compact = false }: SubTabBarProps) {
  const { t } = useI18n();
  const primaryTab = resolvePrimaryTab(activeTab);
  const activeConverterSubTab = useWidgetStore((s) => s.activeConverterSubTab);
  const setActiveConverterSubTab = useWidgetStore((s) => s.setActiveConverterSubTab);

  const showConverterSecondary = primaryTab === 'converter';
  const showLutSubTabs = primaryTab === 'lut-management';
  const showMaterialSubTabs = primaryTab === 'material-management';

  if (!showConverterSecondary && !showLutSubTabs && !showMaterialSubTabs) {
    return null;
  }

  const secondaryTabList = showLutSubTabs
    ? LUT_SECONDARY_TAB_LIST
    : showMaterialSubTabs
      ? MATERIAL_SECONDARY_TAB_LIST
      : null;

  return (
    <NavTabStrip role="tablist">
      {showConverterSecondary
        ? CONVERTER_SUB_TAB_LIST.map(({ id, titleKey }) => (
            <SubTabButton
              key={id}
              testId={`subtab-converter-${id}`}
              label={t(titleKey)}
              icon={CONVERTER_SUB_TAB_ICONS[id]}
              isActive={id === activeConverterSubTab}
              indicatorLayoutId="active-converter-sub-tab-indicator"
              compact={compact}
              onSelect={() => setActiveConverterSubTab(id)}
            />
          ))
        : secondaryTabList?.map(({ id, titleKey }) => (
            <SubTabButton
              key={id}
              testId={`subtab-${id}`}
              label={t(titleKey)}
              icon={SECONDARY_TAB_ICONS[id]}
              isActive={id === activeTab}
              indicatorLayoutId="active-secondary-tab-indicator"
              compact={compact}
              onSelect={() => onTabChange(id)}
            />
          ))}
    </NavTabStrip>
  );
}

interface SubTabButtonProps {
  testId: string;
  label: string;
  icon: React.ReactNode;
  isActive: boolean;
  indicatorLayoutId: string;
  compact: boolean;
  onSelect: () => void;
}

function SubTabButton({
  testId,
  label,
  icon,
  isActive,
  indicatorLayoutId,
  compact,
  onSelect,
}: SubTabButtonProps) {
  return (
    <button
      role="tab"
      aria-selected={isActive}
      data-testid={testId}
      onClick={onSelect}
      className={secondaryNavTabClass(isActive, compact)}
      style={{ WebkitTapHighlightColor: 'transparent' }}
    >
      {isActive && (
        // Animate only when the selected tab changes; header layout changes
        // must not replay the slide from the old position.
        <motion.div
          layoutId={indicatorLayoutId}
          layoutDependency={testId}
          className={NAV_TAB_INDICATOR_CLASS}
          transition={NAV_TAB_INDICATOR_TRANSITION}
          style={{ zIndex: -1 }}
        />
      )}
      <span className="relative z-10 flex items-center gap-1.5">
        <span className={SECONDARY_NAV_TAB_ICON_CLASS}>{icon}</span>
        <span className={`whitespace-nowrap ${compact ? "hidden sm:inline" : ""}`}>{label}</span>
      </span>
    </button>
  );
}
