import { useState } from "react";
import { apiErrorToVisibleMessage, assertResourceDownloadAvailable } from "../api/client";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { useApplicationMenuCommand } from "../integrations/applicationMenu";

export default function ModelTextureOutput({
  active, busy, canSave, previewBlocked, hasPreview, downloadUrl, canGenerate, onSave, onPreview, onGenerate, onCheckExport,
}: {
  active: boolean;
  busy: boolean;
  canSave: boolean;
  previewBlocked: string | null;
  hasPreview: boolean;
  downloadUrl: string | null;
  canGenerate: boolean;
  onSave: () => void;
  onPreview: () => void;
  onGenerate: () => void;
  onCheckExport: () => void;
}) {
  const { t } = useI18n();
  const [download, setDownload] = useState<{ url: string; pending: boolean; message: string; error: boolean } | null>(null);
  const currentDownload = download?.url === downloadUrl ? download : null;
  async function downloadFile() {
    if (!downloadUrl || busy || currentDownload?.pending) return;
    setDownload({ url: downloadUrl, pending: true, message: "", error: false });
    try {
      await assertResourceDownloadAvailable(downloadUrl);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = "";
      document.body.append(link);
      try { link.click(); } finally { link.remove(); }
      setDownload(value => value?.url === downloadUrl ? {
        url: downloadUrl, pending: false, message: t("file_save_download_started"), error: false,
      } : value);
    } catch (error) {
      setDownload(value => value?.url === downloadUrl ? { url: downloadUrl, pending: false,
        message: apiErrorToVisibleMessage(error, t("slicer_download_failed")), error: true,
      } : value);
    }
  }
  useApplicationMenuCommand("export", () => void downloadFile(), active && Boolean(downloadUrl) && !busy);
  const hint = currentDownload?.message || (!busy && previewBlocked ? t(previewBlocked) : "");
  return <div className="studio-inspector-footer model-texture-output">
    <Button size="sm" label={t("project_save")} disabled={busy || !canSave} onClick={onSave} />
    <Button size="sm" label={t("model_texture_preview")} variant={hasPreview ? "secondary" : "primary"}
      disabled={busy || Boolean(previewBlocked)} onClick={onPreview} />
    <Button size="sm" label={t("model_texture_generate")} variant={hasPreview && !downloadUrl ? "primary" : "secondary"}
      disabled={busy || !canGenerate} onClick={onGenerate} />
    <Button size="sm" label={t("slicer_download_3mf")} disabled={busy || !downloadUrl} loading={currentDownload?.pending}
      onClick={() => void downloadFile()} />
    <Button className="model-texture-export-settings" size="sm" variant="ghost" label={t("model_texture_export_selection")}
      disabled={busy || !hasPreview} onClick={onCheckExport} />
    {hint && <p className={currentDownload?.error ? "studio-layout-warning" : "studio-muted"}
      role={currentDownload?.error ? "alert" : "status"}>{hint}</p>}
  </div>;
}
