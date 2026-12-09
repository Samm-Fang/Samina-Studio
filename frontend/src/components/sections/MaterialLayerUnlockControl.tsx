import { useState } from "react";
import { useI18n } from "../../i18n/context";
import { useConverterStore } from "../../stores/converter";
import Checkbox from "../ui/Checkbox";
import MaterialLayerUnlockDialog from "./MaterialLayerUnlockDialog";

export default function MaterialLayerUnlockControl() {
  const { t } = useI18n();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const unlocked = useConverterStore((s) => s.materialLayersUnlocked);
  const setUnlocked = useConverterStore((s) => s.setMaterialLayersUnlocked);

  return <>
    <Checkbox
      label={t("adv_unlock_material_layers")}
      tooltip={t("adv_unlock_material_layers_hint")}
      checked={unlocked}
      onChange={(checked) => {
        if (checked) setConfirmOpen(true);
        else setUnlocked(false);
      }}
    />
    <MaterialLayerUnlockDialog
      open={confirmOpen}
      onConfirm={() => {
        setConfirmOpen(false);
        setUnlocked(true);
      }}
      onCancel={() => setConfirmOpen(false)}
    />
  </>;
}
