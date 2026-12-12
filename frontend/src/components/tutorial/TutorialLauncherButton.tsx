import { BookOpen } from "lucide-react";
import { useI18n } from "../../i18n/context";
import { useTutorialStore } from "../../stores/tutorialStore";
import { HeaderMenuItem } from "../ui/HeaderMenuItem";

/**
 * Header menu row that replays the beginner tutorial at any time.
 * 顶栏菜单中的新手引导项，可随时重新打开引导。
 */
export function TutorialLauncherButton() {
  const { t } = useI18n();
  const startTour = useTutorialStore((s) => s.startTour);

  return (
    <HeaderMenuItem
      testId="tutorial-launcher-button"
      label={t("tutorial_launcher_label")}
      onSelect={() => startTour("manual")}
      icon={<BookOpen className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />}
    />
  );
}
