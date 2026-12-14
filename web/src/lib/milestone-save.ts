/**
 * Guardado de la referencia de progresivas (mojones observados en el video). Lo usan el paso
 * «Mojones» del asistente del operador y la versión completa en «Detalles técnicos»: la misma
 * RPC y el mismo contenido que antes.
 */
import type {
  ChainageDirection,
  ChainagePreviewResult,
  ReferenceMilestoneDraft,
} from "@/lib/chainage";
import type { createClient } from "@/lib/supabase/client";
import {
  buildMilestoneSnapshotPath,
  MILESTONE_SNAPSHOT_UPLOAD_OPTIONS,
} from "@/lib/upload-rows";

type SupabaseBrowserClient = ReturnType<typeof createClient>;

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const parts = dataUrl.split(",");
  if (parts.length !== 2) return null;
  const byteStr = atob(parts[1]);
  const arr = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i += 1) {
    arr[i] = byteStr.charCodeAt(i);
  }
  return new Blob([arr], { type: "image/jpeg" });
}

export async function computeBlobSha256(blob: Blob): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export interface MilestoneToSave {
  draft: ReferenceMilestoneDraft;
  /** Captura nueva del fotograma (data URL); si es null se conserva la guardada. */
  snapshotDataUrl: string | null;
  snapshotStoragePath: string | null;
  snapshotSha256: string | null;
}

export async function saveMilestoneCalibration(
  supabase: SupabaseBrowserClient,
  params: {
    orgId: string;
    surveyId: string;
    direction: ChainageDirection;
    milestoneA: MilestoneToSave;
    milestoneB: MilestoneToSave | null;
    preview: ChainagePreviewResult | null;
    gpsOffsetSeconds: number;
    syncAssumedStart: boolean;
    videoId: string | null;
  },
): Promise<{ version: number | null }> {
  const { orgId, surveyId, milestoneA, milestoneB, preview } = params;

  const uploadSnapshot = async (
    slot: "A" | "B",
    m: MilestoneToSave,
  ): Promise<{ path: string | null; sha256: string | null }> => {
    if (!m.snapshotDataUrl) {
      return { path: m.snapshotStoragePath, sha256: m.snapshotSha256 };
    }
    const blob = dataUrlToBlob(m.snapshotDataUrl);
    if (!blob) return { path: null, sha256: null };
    const sha = await computeBlobSha256(blob);
    const path = buildMilestoneSnapshotPath(orgId, surveyId, slot);
    const { error: upErr } = await supabase.storage
      .from("survey-frames")
      .upload(path, blob, MILESTONE_SNAPSHOT_UPLOAD_OPTIONS);
    if (upErr) {
      throw new Error(`No se pudo subir captura del mojón ${slot}: ${upErr.message}`);
    }
    return { path, sha256: sha };
  };

  const snapA = await uploadSnapshot("A", milestoneA);
  const snapB = milestoneB
    ? await uploadSnapshot("B", milestoneB)
    : { path: null, sha256: null };

  const a = milestoneA.draft;
  const milestonesPayload: Array<Record<string, unknown>> = [
    {
      slot: "A",
      km: a.km,
      method: a.method,
      video_time_seconds: a.method === "video_time" ? a.videoTimeSeconds : null,
      ahead_offset_meters: a.aheadOffsetMeters,
      lat: preview?.milestoneACoords?.lat ?? a.lat,
      lon: preview?.milestoneACoords?.lon ?? a.lon,
      track_distance_m: preview?.dAMeters ?? null,
      snapshot_storage_path: snapA.path,
      snapshot_sha256: snapA.sha256,
    },
  ];

  if (milestoneB && milestoneB.draft.km !== null) {
    const b = milestoneB.draft;
    milestonesPayload.push({
      slot: "B",
      km: b.km,
      method: b.method,
      video_time_seconds: b.method === "video_time" ? b.videoTimeSeconds : null,
      ahead_offset_meters: b.aheadOffsetMeters,
      lat: preview?.milestoneBCoords?.lat ?? b.lat,
      lon: preview?.milestoneBCoords?.lon ?? b.lon,
      track_distance_m: preview?.dBMeters ?? null,
      snapshot_storage_path: snapB.path,
      snapshot_sha256: snapB.sha256,
    });
  }

  const { data: savedCal, error: rpcErr } = await supabase.rpc(
    "save_survey_chainage_calibration",
    {
      p_survey_id: surveyId,
      p_direction: params.direction,
      p_milestones: milestonesPayload,
      p_correction_factor: preview?.correctionFactor ?? 1.0,
      p_gps_time_offset_seconds: params.gpsOffsetSeconds,
      p_suggested_offset_seconds: preview?.suggestedOffsetSeconds ?? null,
      p_sync_assumed_start: params.syncAssumedStart,
      p_factor_tolerance: 0.05,
      p_route_diff_threshold_m: 50.0,
      p_warnings: preview?.warnings ?? [],
      p_video_id: params.videoId,
      p_enqueue_recalculate: true,
    },
  );

  if (rpcErr) {
    throw new Error(`No se pudo guardar la calibración: ${rpcErr.message}`);
  }

  const version =
    savedCal && typeof savedCal === "object" && "version" in savedCal
      ? (savedCal as { version: number }).version
      : null;
  return { version };
}
