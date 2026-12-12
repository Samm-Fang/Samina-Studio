import { Bug } from "lucide-react";
import { useI18n } from "../i18n/context";
import { HeaderMenuItem } from "./ui/HeaderMenuItem";

interface BugReportButtonProps {
  onClick: () => void;
}

/**
 * Header menu row that opens the bug report dialog.
 * 顶栏菜单中的问题反馈项，点击后打开反馈对话框。
 */
export function BugReportButton({ onClick }: BugReportButtonProps) {
  const { t } = useI18n();

  return (
    <HeaderMenuItem
      testId="bug-report-button"
      label={t("bug_report_button_label")}
      onSelect={onClick}
      icon={<Bug className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />}
    />
  );
}
