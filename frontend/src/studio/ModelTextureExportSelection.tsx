import { useEffect, useRef, useState } from "react";
import type { ExportMaterialSelection, NativeFilamentProfile } from "../api/types";
import Button from "../components/ui/Button";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";

function availableForPlate(profile: NativeFilamentProfile, plateUid?: string): boolean {
  return profile.available && (!plateUid || !profile.supported_build_plate_uids.length ||
    profile.supported_build_plate_uids.includes(plateUid));
}

/** Edits a failed preflight's choices. Applying them creates a fresh model preview input. */
export default function ModelTextureExportSelection({ selection, savedProfiles, busy, onApply, onCancel }: {
  selection: ExportMaterialSelection;
  savedProfiles: Record<string, string>;
  busy: boolean;
  onApply: (profiles: Record<string, string>, plateId: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const section = useRef<HTMLElement>(null);
  const [plateId, setPlateId] = useState(() => selection.build_plates.find(
    plate => plate.build_plate_uid === selection.build_plate_uid,
  )?.id ?? "");
  const [profiles, setProfiles] = useState(() => ({ ...savedProfiles }));
  const plate = selection.build_plates.find(candidate => candidate.id === plateId);
  const materialRows = selection.materials.map(material => ({
    material, available: material.profiles.filter(profile => availableForPlate(profile, plate?.build_plate_uid)),
  }));
  const hasMissingChoice = materialRows.some(({ material, available }) => {
    const explicit = profiles[material.name];
    return explicit
      ? !available.some(profile => profile.name === explicit)
      : available.length !== 1 && !available.some(profile => profile.name === material.selected_profile_name);
  });

  useEffect(() => {
    section.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  return <section ref={section} className="model-texture-section model-texture-export-selection" aria-label={t("model_texture_export_selection")}>
    <h2 className="studio-group-heading">{t("model_texture_export_selection")}</h2>
    <p className="studio-muted">{t(selection.ready ? "model_texture_export_edit_hint" : "model_texture_export_selection_hint")}</p>
    {selection.ready && !selection.materials.length && <p className="studio-muted">{t("native_material_template_managed")}</p>}
    <label className="studio-transform-field">{t("native_material_build_plate")}
      <select className={workstationInputClass} value={plateId} disabled={busy}
        onChange={event => {
          const id = event.target.value;
          const nextPlate = selection.build_plates.find(candidate => candidate.id === id);
          setPlateId(id);
          setProfiles(Object.fromEntries(selection.materials.flatMap(material => {
            const selected = profiles[material.name];
            return material.profiles.some(profile => profile.name === selected && availableForPlate(profile, nextPlate?.build_plate_uid))
              ? [[material.name, selected]] : [];
          })));
        }}>
        <option value="" disabled>{t("native_material_choose_plate")}</option>
        {selection.build_plates.map(candidate => <option key={candidate.id} value={candidate.id} disabled={!candidate.compatible}>{candidate.name}</option>)}
      </select>
    </label>
    {selection.issues.filter(issue => issue.material_index === null).map((issue, index) => <p
      className="studio-layout-warning" key={`${issue.code}:${index}`}>{t(issue.code).replace("{plate}", plate?.name ?? "")}</p>)}
    {materialRows.map(({ material, available }, index) => {
      const issue = selection.issues.find(item => item.material_index === index);
      const profile = profiles[material.name] ?? "";
      return <label key={material.name} className="studio-transform-field">
        <span>{material.name}</span>
        <select className={workstationInputClass} disabled={busy || !available.length} value={profile}
          onChange={event => setProfiles({ ...profiles, [material.name]: event.target.value })}>
          <option value="">{material.selected_profile_name
            ? t("native_material_automatic").replace("{profile}", material.selected_profile_name)
            : t("native_material_automatic_option")}</option>
          {profile && !available.some(item => item.name === profile) && <option value={profile} disabled>{profile}</option>}
          {available.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
        {issue && <span className="studio-layout-warning">{t(issue.code)
          .replace("{material}", material.name).replace("{type}", material.material_type).replace("{plate}", plate?.name ?? "")}</span>}
      </label>;
    })}
    <div className="model-texture-export-actions">
      <Button size="sm" label={t("native_material_edit_cancel")} disabled={busy} onClick={onCancel} />
      <Button size="sm" label={t("model_texture_apply_export_selection")} disabled={busy || !plate?.compatible || hasMissingChoice}
        onClick={() => onApply(Object.fromEntries(materialRows.flatMap(({ material }) => {
          const profile = profiles[material.name];
          return profile ? [[material.name, profile]] : [];
        })), plateId)} />
    </div>
  </section>;
}
