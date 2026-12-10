/**
 * Medidas estimadas en el servidor: lee las máscaras de demarcación guardadas (bytea zlib) de
 * los fotogramas de las observaciones y aplica estimateMeasures. Solo para código de servidor.
 */
import { inflateSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ObservationBbox } from "@/lib/export";
import { estimateMeasures, type MeasuresResult } from "@/lib/measures";

export interface MeasurableObservation {
  id: string;
  frame_id: string;
  effective_class_code: string;
  bbox: ObservationBbox | null;
  frame_width: number | null;
  frame_height: number | null;
}

export interface MaskRow {
  run_id?: string;
  frame_id: string;
  mask_zlib: string;
  mask_width: number;
  mask_height: number;
}

/** PostgREST devuelve bytea como texto «\x<hex>». */
export function decodeBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

const MEASURABLE = new Set(["bache", "fisura_longitudinal", "fisura_transversal", "piel_de_cocodrilo"]);

export function measuresFromMaskRows(
  observations: MeasurableObservation[],
  maskRows: MaskRow[],
): Record<string, MeasuresResult> {
  const masks = new Map<string, { mask: Uint8Array; w: number; h: number }>();
  for (const r of maskRows) {
    try {
      const raw = inflateSync(decodeBytea(r.mask_zlib));
      if (raw.length !== r.mask_width * r.mask_height) continue;
      masks.set(r.frame_id, { mask: new Uint8Array(raw), w: r.mask_width, h: r.mask_height });
    } catch {
      // máscara ilegible: sin referencia, sin medida
    }
  }
  const out: Record<string, MeasuresResult> = {};
  for (const o of observations) {
    if (!MEASURABLE.has(o.effective_class_code)) continue;
    const m = masks.get(o.frame_id);
    if (!m || !o.bbox) continue;
    const result = estimateMeasures({
      classCode: o.effective_class_code,
      bbox: o.bbox,
      frame: { width: o.frame_width || 1920, height: o.frame_height || 1080 },
      mask: m.mask,
      maskWidth: m.w,
      maskHeight: m.h,
    });
    if (result && result.items.length > 0) out[o.id] = result;
  }
  return out;
}

export async function loadMeasures(
  supabase: SupabaseClient,
  observations: MeasurableObservation[],
): Promise<Record<string, MeasuresResult>> {
  const frameIds = Array.from(
    new Set(observations.filter((o) => MEASURABLE.has(o.effective_class_code)).map((o) => o.frame_id)),
  );
  const rows: MaskRow[] = [];
  for (let i = 0; i < frameIds.length; i += 100) {
    const { data } = await supabase
      .from("frame_paint_metrics")
      .select("frame_id, mask_zlib, mask_width, mask_height")
      .in("frame_id", frameIds.slice(i, i + 100));
    rows.push(...((data ?? []) as MaskRow[]));
  }
  return measuresFromMaskRows(observations, rows);
}
