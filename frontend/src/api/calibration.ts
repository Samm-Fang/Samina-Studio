import apiClient from "./client";
import type {
  CalibrationGenerateRequest,
  CalibrationResponse,
  GradientCardMaterialUpdateResponse,
  MaterialSecondaryCalibrationRequest,
  MaterialSecondaryCalibrationResponse,
  MaterialVersionActivateResponse,
  MaterialVersionListResponse,
  SingleStageKitGenerateRequest,
  SingleStageKitResponse,
} from "./types";

function encodeDirectoryNameForPath(directoryName: string): string {
  return directoryName
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** 提交校准板生成请求，返回下载链接和预览信息 */
export async function calibrationGenerate(
  request: CalibrationGenerateRequest,
): Promise<CalibrationResponse> {
  const response = await apiClient.post<CalibrationResponse>(
    "/calibration/generate",
    request,
    { timeout: 3_600_000 },
  );
  return response.data;
}

/** Generate a single-stage kit aligned with the ChromaPrint3D workflow. */
export async function generateSingleStageKit(
  request: SingleStageKitGenerateRequest,
): Promise<SingleStageKitResponse> {
  const response = await apiClient.post<SingleStageKitResponse>(
    "/calibration/generate-single-stage-kit",
    request,
    { timeout: 3_600_000 },
  );
  return response.data;
}

/** List immutable calibration versions for one saved material archive. */
export async function listMaterialVersions(
  directoryName: string,
): Promise<MaterialVersionListResponse> {
  const response = await apiClient.get<MaterialVersionListResponse>(
    `/extractor/gradient-card-materials/${encodeDirectoryNameForPath(directoryName)}/versions`,
    { timeout: 60_000 },
  );
  return response.data;
}

/** Create and activate a new secondary calibration version for a saved material. */
export async function createMaterialSecondaryCalibration(
  directoryName: string,
  payload: MaterialSecondaryCalibrationRequest,
): Promise<MaterialSecondaryCalibrationResponse> {
  const response = await apiClient.post<MaterialSecondaryCalibrationResponse>(
    `/extractor/gradient-card-materials/${encodeDirectoryNameForPath(directoryName)}/secondary-calibration`,
    payload,
    { timeout: 60_000 },
  );
  return response.data;
}

/** Activate/rollback a material archive to an existing calibration version. */
export async function activateMaterialVersion(
  directoryName: string,
  versionId: string,
): Promise<MaterialVersionActivateResponse> {
  const response = await apiClient.post<MaterialVersionActivateResponse>(
    `/extractor/gradient-card-materials/${encodeDirectoryNameForPath(directoryName)}/versions/${encodeURIComponent(versionId)}/activate`,
    {},
    { timeout: 60_000 },
  );
  return response.data;
}

/** Update mutable display metadata (name, brand, display_rgb, notes) without refitting optical params. */
export async function updateMaterialArchiveMetadata(
  directoryName: string,
  payload: {
    materialName: string;
    brand?: string | null;
    displayRgb?: [number, number, number] | null;
    notes?: string | null;
  },
): Promise<GradientCardMaterialUpdateResponse> {
  const body: {
    material_name: string;
    brand: string | null;
    display_rgb?: [number, number, number];
    notes?: string | null;
  } = {
    material_name: payload.materialName.trim(),
    brand: payload.brand?.trim() || null,
  };
  if (Array.isArray(payload.displayRgb) && payload.displayRgb.length === 3) {
    body.display_rgb = [
      Math.max(0, Math.min(255, Math.round(payload.displayRgb[0]))),
      Math.max(0, Math.min(255, Math.round(payload.displayRgb[1]))),
      Math.max(0, Math.min(255, Math.round(payload.displayRgb[2]))),
    ];
  }
  if (payload.notes !== undefined) {
    body.notes = payload.notes?.trim() ? payload.notes.trim() : null;
  }
  const response = await apiClient.patch<GradientCardMaterialUpdateResponse>(
    `/extractor/gradient-card-materials/${encodeDirectoryNameForPath(directoryName)}`,
    body,
    { timeout: 60_000 },
  );
  return response.data;
}
