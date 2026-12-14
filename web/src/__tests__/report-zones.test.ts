// Validación en bloque: las zonas se informan como tramos y el método queda en el anexo.
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildDefensibleReportPdf,
  groupReportObservations,
  type ReportBundleObservation,
  type ReportEvidenceBundle,
} from "@/lib/report-pdf";

function extractPdfContentText(pdfBytes: Uint8Array): string {
  const buf = Buffer.from(pdfBytes);
  const raw = buf.toString("latin1");
  const chunks: string[] = [raw];

  let searchFrom = 0;
  while (true) {
    const startTag = buf.indexOf(Buffer.from("stream\n"), searchFrom);
    if (startTag === -1) break;
    const dataStart = startTag + "stream\n".length;
    const endTag = buf.indexOf(Buffer.from("\nendstream"), dataStart);
    if (endTag === -1) break;
    const compressed = buf.subarray(dataStart, endTag);
    try {
      const inflated = inflateSync(compressed).toString("latin1");
      chunks.push(inflated);
      for (const match of inflated.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
        chunks.push(Buffer.from(match[1], "hex").toString("latin1"));
      }
    } catch {
      // No es FlateDecode o ya estaba sin comprimir.
    }
    searchFrom = endTag + "\nendstream".length;
  }

  return chunks.join("\n");
}

function bundle(containsSimulated: boolean): ReportEvidenceBundle {
  return {
    report: {
      id: "rep-1",
      org_id: "org-1",
      route_id: "route-1",
      direction: "ascendente",
      marking_work_id: null,
      date_from: "2026-01-01",
      date_to: "2026-05-30",
      title: "Informe de Trazabilidad RP 34",
      client_name: "Dirección Provincial de Vialidad",
      scope_text: "Evaluación comparativa pre/post temporada",
      status: "borrador",
      version_number: null,
      contains_simulated: containsSimulated,
      system_version: "2.0.0",
      emitted_at: null,
    },
    route: { id: "route-1", code: "RP 34", name: "Altas Cumbres" },
    marking_work: null,
    surveys: [
      {
        id: "s1",
        survey_date: "2026-01-15",
        camera_model: "iPhone 15",
        gps_source: "gpx",
        km_from: 10,
        km_to: 12,
        model_name: containsSimulated ? "mock" : "rfdetr",
        model_version: "0.1.0",
        is_simulated: containsSimulated,
      },
    ],
    validated_observations: [
      {
        id: "obs-1",
        survey_id: "s1",
        survey_date: "2026-01-15",
        frame_id: "f1",
        class_code: "fisura_longitudinal",
        effective_class_code: "fisura_longitudinal",
        effective_class_label: "Fisura longitudinal",
        effective_severity: "media",
        validation_status: "confirmado",
        technical_note: "Fisura en borde derecho",
        chainage_km: 10.123,
        chainage_is_estimated: true,
        position_confidence: "B",
        model_name: containsSimulated ? "mock" : "rfdetr",
        model_version: "0.1.0",
        is_simulated: containsSimulated,
        validated_at: "2026-01-16T12:00:00Z",
        validator_name: "Ing. Córdoba",
        frame_storage_path: "org/s1/f1.jpg",
        frame_sha256: "b".repeat(64),
        is_uploaded_evidence: true,
      },
    ],
    original_videos: [
      {
        id: "v1",
        survey_id: "s1",
        survey_date: "2026-01-15",
        chapter_index: 1,
        original_filename: "IMG_0001.MOV",
        sha256: "a".repeat(64),
        duration_seconds: 600,
        width: 1920,
        height: 1080,
      },
    ],
    evidence_frames: [
      {
        frame_id: "f1",
        survey_id: "s1",
        survey_date: "2026-01-15",
        chainage_km: 10.123,
        position_confidence: "B",
        storage_path: "org/s1/f1.jpg",
        sha256: "b".repeat(64),
        is_uploaded_evidence: true,
      },
    ],
    paint_segments: [
      {
        survey_id: "s1",
        survey_date: "2026-01-15",
        segment_km_start: 10.1,
        segment_km_end: 10.2,
        marking_type: "borde",
        avg_visible_continuity_pct: 68.5,
        frames_count: 12,
        is_simulated: containsSimulated,
        model_name: containsSimulated ? "mock" : "paint-seg",
        model_version: "0.1.0",
      },
    ],
    contains_simulated: containsSimulated,
  };
}


function obs(id: string, over: Partial<ReportBundleObservation>): ReportBundleObservation {
  const base = bundle(false).validated_observations[0];
  return { ...base, id, frame_id: `f-${id}`, ...over };
}

const ZONE_OBS = [
  obs("z1", { chainage_km: 1.0, effective_class_code: "bache", effective_class_label: "Bache", validation_method: "zona", zone_id: "zona-1", zone_km_start: 1.0, zone_km_end: 1.022 }),
  obs("z2", { chainage_km: 1.01, effective_class_code: "bache", effective_class_label: "Bache", validation_method: "zona", zone_id: "zona-1", zone_km_start: 1.0, zone_km_end: 1.022 }),
  obs("z3", { chainage_km: 1.022, effective_class_code: "bache", effective_class_label: "Bache", validation_method: "zona", zone_id: "zona-1", zone_km_start: 1.0, zone_km_end: 1.022 }),
  obs("g1", { chainage_km: 2.0, validation_method: "grilla" }),
  obs("i1", { chainage_km: 3.0, validation_method: "individual" }),
];

describe("zonas en el informe", () => {
  it("agrupa las validaciones por zona en tramos y deja el resto como puntos", () => {
    const { tramos, puntos } = groupReportObservations(ZONE_OBS);
    expect(tramos).toHaveLength(1);
    expect(tramos[0]).toMatchObject({ zoneId: "zona-1", kmStart: 1.0, kmEnd: 1.022, count: 3, classLabel: "Bache", decision: "confirmado" });
    expect(puntos.map((p) => p.id)).toEqual(["g1", "i1"]);
  });

  it("el PDF presenta la zona como tramo y el anexo dice el método de cada validación", async () => {
    const b = bundle(false);
    b.validated_observations = ZONE_OBS;
    const { pdfBytes } = await buildDefensibleReportPdf(b);
    const text = extractPdfContentText(pdfBytes);
    expect(text).toContain("Tramo km 1.000-1.022");
    expect(text).toContain("3 detecciones");
    expect(text).toContain("Registro de validaciones");
    expect(text).toMatch(/Metodo: grilla/);
    expect(text).toMatch(/Metodo: individual/);
    expect(text).toMatch(/Metodo: zona/);
    expect(text).toMatch(/individual 1 \| grilla 1 \| zona 3/);
  });
});
