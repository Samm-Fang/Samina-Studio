/**
 * navTabStyles - Shared tab styles for the primary and secondary navigation.
 * 主导航与子导航共用的标签样式。
 *
 * Both rows use the same borderless tab: no track behind the group, and the
 * selected tab has a solid blue fill with white text and icons. Both rows use semibold
 * text; icon size and the divider between the rows carry the hierarchy.
 * 两行都使用无描边、无底槽的标签，选中项使用蓝底白字和白色图标，字重统一为半粗；
 * 层级由图标大小和两行之间的分隔线表达。
 */
/**
 * The strip scrolls horizontally only when a narrow window cannot hold the
 * tabs, and never shows a scrollbar. It never grows wider than its row and
 * never yields width to sibling spacers. Scroll containers clip their
 * descendants, so the padding keeps the focus ring and spring
 * overshoot visible.
 * 窗口过窄时标签条可横向滚动，但不显示滚动条；宽度不超过所在行，也不会被两侧
 * 占位挤窄。滚动容器会裁剪子元素，内边距用于保留焦点环和弹性动画余量。
 */
export const NAV_TAB_STRIP_CLASS =
  "scrollbar-hidden flex w-fit max-w-full shrink-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden p-1";

const NAV_TAB_BASE_CLASS =
  "relative z-10 shrink-0 rounded-full outline-none transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]";

const NAV_TAB_INACTIVE_HOVER_CLASS = "hover:bg-[var(--nav-chip-hover)]";
const NAV_TAB_ACTIVE_TEXT_CLASS = "text-[color:var(--nav-tab-selected-text)]";

export const NAV_TAB_INDICATOR_CLASS =
  "absolute inset-0 rounded-full bg-[var(--nav-tab-selected-bg)]";

export const NAV_TAB_INDICATOR_TRANSITION = {
  type: "spring",
  stiffness: 560,
  damping: 38,
  mass: 0.55,
} as const;

export const SECONDARY_NAV_TAB_ICON_CLASS =
  "flex items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5";

function navTabSizeClass(compact: boolean): string {
  return compact ? "px-3 text-[13px]" : "px-3.5 text-sm";
}

export function primaryNavTabClass(isActive: boolean, compact: boolean): string {
  const tone = isActive
    ? NAV_TAB_ACTIVE_TEXT_CLASS
    : `text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 ${NAV_TAB_INACTIVE_HOVER_CLASS}`;
  return `${NAV_TAB_BASE_CLASS} ${navTabSizeClass(compact)} py-1.5 font-semibold ${tone}`;
}

export function secondaryNavTabClass(isActive: boolean, compact: boolean): string {
  const tone = isActive
    ? NAV_TAB_ACTIVE_TEXT_CLASS
    : `text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 ${NAV_TAB_INACTIVE_HOVER_CLASS}`;
  return `${NAV_TAB_BASE_CLASS} ${navTabSizeClass(compact)} py-1 font-semibold ${tone}`;
}
