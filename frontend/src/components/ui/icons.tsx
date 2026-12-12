import type { ComponentType } from "react";
import {
  Activity,
  BarChart2,
  Box,
  Camera,
  ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft,
  ChevronRight as LucideChevronRight,
  ChevronUp as LucideChevronUp,
  CircleHelp,
  Eye,
  EyeOff,
  FlipVertical2,
  History,
  Info,
  Maximize2,
  Menu,
  Minimize2,
  MousePointer2,
  Move,
  MoveDiagonal2,
  RotateCw,
  Timer,
  X,
  type LucideProps,
} from "lucide-react";

const DEFAULT_ICON_CLASS = "h-4 w-4";

function wrapLucide(Icon: ComponentType<LucideProps>) {
  const Wrapped = ({ className, strokeWidth = 1.9, ...props }: LucideProps) => (
    <Icon
      aria-hidden={true}
      focusable={false}
      strokeWidth={strokeWidth}
      className={className ?? DEFAULT_ICON_CLASS}
      {...props}
    />
  );
  Wrapped.displayName = Icon.displayName ?? Icon.name;
  return Wrapped;
}

export const ChevronUp = wrapLucide(LucideChevronUp);
export const ChevronDown = wrapLucide(LucideChevronDown);
export const ChevronLeft = wrapLucide(LucideChevronLeft);
export const ChevronRight = wrapLucide(LucideChevronRight);
export const ActivityIcon = wrapLucide(Activity);
export const BarChartIcon = wrapLucide(BarChart2);
export const StopwatchIcon = wrapLucide(Timer);
export const MaximizeIcon = wrapLucide(Maximize2);
export const MinimizeIcon = wrapLucide(Minimize2);
export const CameraIcon = wrapLucide(Camera);
export const InfoIcon = wrapLucide(Info);
export const CubeIcon = wrapLucide(Box);
export const EyeIcon = wrapLucide(Eye);
export const EyeOffIcon = wrapLucide(EyeOff);
export const MousePointerIcon = wrapLucide(MousePointer2);
export const MenuIcon = wrapLucide(Menu);
export const MoveIcon = wrapLucide(Move);
export const RotateCwIcon = wrapLucide(RotateCw);
export const ExpandIcon = wrapLucide(MoveDiagonal2);
export const FlipVerticalIcon = wrapLucide(FlipVertical2);
export const HelpCircleIcon = wrapLucide(CircleHelp);
export const HistoryIcon = wrapLucide(History);
export const XIcon = wrapLucide(X);
