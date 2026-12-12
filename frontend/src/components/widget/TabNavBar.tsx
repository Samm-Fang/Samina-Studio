/**
 * TabNavBar - Top navigation bar for switching between TAB pages.
 * 顶部导航栏，用于切换不同 TAB 页面。
 *
 * Only renders the primary tab row. Secondary/sub tabs are rendered by
 * SubTabBar inside the main content area so that the header height stays
 * constant and never causes layout shifts.
 * 仅渲染一级标签行。二级标签由 SubTabBar 在主内容区渲染，
 * 使顶栏高度恒定，不会引起布局位移。
 */
import type { Ref } from 'react';
import {
  Box,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Palette,
  PencilLine,
  Settings,
  Spline,
} from 'lucide-react';
import { useI18n } from '../../i18n/context';
import type { TabId } from '../../types/widget';
import { motion } from 'framer-motion';
import NavTabStrip from './NavTabStrip';
import {
  NAV_TAB_INDICATOR_CLASS,
  NAV_TAB_INDICATOR_TRANSITION,
  primaryNavTabClass,
} from './navTabStyles';

type PrimaryTabId =
  | 'converter'
  | 'image-editor'
  | 'model-texture'
  | 'lut-management'
  | 'material-management'
  | 'vectorizer'
  | 'workshop'
  | 'settings';
type LutSubTabId = 'lut-library' | 'calibration' | 'extractor' | 'lut-manager' | 'lut-cloud-sync' | 'lut-details' | 'lut-compare' | 'five-color';
type MaterialSubTabId =
  | 'gradient-card-generate'
  | 'gradient-card-extract'
  | 'material-library'
  | 'material-cloud-sync'
  | 'material-recipe';

const LUT_SUB_TAB_IDS: LutSubTabId[] = ['lut-library', 'calibration', 'extractor', 'lut-manager', 'lut-cloud-sync', 'lut-details', 'lut-compare', 'five-color'];
const MATERIAL_SUB_TAB_IDS: MaterialSubTabId[] = ['material-library', 'material-cloud-sync', 'gradient-card-generate', 'gradient-card-extract', 'material-recipe'];

const PRIMARY_TAB_ICONS: Record<PrimaryTabId, React.ReactNode> = {
  'model-texture': <Box className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'image-editor': <PencilLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'converter': <ImageIcon className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'lut-management': <Palette className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'material-management': <Layers className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'vectorizer': <Spline className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'workshop': <LayoutGrid className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
  'settings': <Settings className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />,
};

const PRIMARY_TAB_LIST: { id: PrimaryTabId; titleKey: string }[] = [
  { id: 'converter', titleKey: 'tab.converter' },
  { id: 'image-editor', titleKey: 'tab.imageEditor' },
  { id: 'model-texture', titleKey: 'tab.modelTexture' },
  { id: 'lut-management', titleKey: 'tab.lutManagement' },
  { id: 'material-management', titleKey: 'tab.materialManagement' },
  { id: 'workshop', titleKey: 'tab.workshop' },
];

export function isLutSubTab(tab: TabId): tab is LutSubTabId {
  return LUT_SUB_TAB_IDS.includes(tab as LutSubTabId);
}

export function isMaterialSubTab(tab: TabId): tab is MaterialSubTabId {
  return MATERIAL_SUB_TAB_IDS.includes(tab as MaterialSubTabId);
}

export function resolvePrimaryTab(activeTab: TabId): PrimaryTabId {
  if (activeTab === 'vectorizer') return 'image-editor';
  if (isLutSubTab(activeTab)) return 'lut-management';
  if (isMaterialSubTab(activeTab)) return 'material-management';
  return activeTab;
}

export function hasSubTabs(activeTab: TabId): boolean {
  const primary = resolvePrimaryTab(activeTab);
  return primary === 'lut-management' || primary === 'material-management';
}

interface TabNavBarProps {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  onIndicatorAnimationComplete?: (tab: TabId) => void;
  compact?: boolean;
  /** Exposes the tab strip so the header can measure its full width. */
  navRef?: Ref<HTMLElement>;
}

export default function TabNavBar({ activeTab, onTabChange, onIndicatorAnimationComplete, compact = false, navRef }: TabNavBarProps) {
  const { t } = useI18n();
  const activePrimaryTab = resolvePrimaryTab(activeTab);

  return (
    // Only the strip is no-drag, so the empty title bar around it still moves the window.
    <NavTabStrip navRef={navRef} tutorialAnchor="primary-tabs" className="desktop-titlebar-controls relative z-20">
      {PRIMARY_TAB_LIST.map(({ id, titleKey }) => {
        const isActive = id === activePrimaryTab;
        return (
          <button
            key={id}
            data-testid={`tab-${id}`}
            data-tutorial={`nav-${id}`}
            onClick={() => {
              if (id === 'lut-management') {
                onTabChange(isLutSubTab(activeTab) ? activeTab : 'lut-library');
                return;
              }
              if (id === 'material-management') {
                onTabChange(isMaterialSubTab(activeTab) ? activeTab : 'material-library');
                return;
              }
              onTabChange(id);
            }}
            className={primaryNavTabClass(isActive, compact)}
            style={{ WebkitTapHighlightColor: 'transparent' }}
          >
            {isActive && (
              // Animate only when the selected tab changes; header layout
              // changes must not replay the slide from the old position.
              <motion.div
                layoutId="active-primary-tab-indicator"
                layoutDependency={id}
                className={NAV_TAB_INDICATOR_CLASS}
                transition={NAV_TAB_INDICATOR_TRANSITION}
                onLayoutAnimationComplete={() => onIndicatorAnimationComplete?.(activeTab)}
                style={{ zIndex: -1 }}
              />
            )}
            <span className="relative z-10 flex items-center gap-2">
              <span className="flex items-center justify-center">{PRIMARY_TAB_ICONS[id]}</span>
              <span className={`whitespace-nowrap ${compact ? "hidden sm:inline" : ""}`}>{t(titleKey)}</span>
            </span>
          </button>
        );
      })}
    </NavTabStrip>
  );
}
