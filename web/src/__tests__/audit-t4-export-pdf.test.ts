// Auditoría 2026-12-10 — Tanda 4.
// M-04: el CSV no neutralizaba celdas que empiezan con = + - @ (inyección de fórmulas).
// B-04: un borrador sin datos simulados solo decía «BORRADOR» en la portada.
import { inflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { observationsToCsv, type ObservationMapRow } from "@/lib/export";
import {
  DRAFT_WATERMARK_TEXT,
  buildDefensibleReportPdf,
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

const SAMPLE_OBS: ObservationMapRow = {
  id: "obs-1",
  org_id: "org-1",
  survey_id: "srv-1",
  video_id: "vid-1",
  run_id: "run-1",
  frame_id: "frm-1",
  detection_index: 0,
  indicator_group: "fisuras",
  class_code: "fisura_longitudinal",
  class_label: "Fisura longitudinal",
  proposed_severity: "media",
  confidence: 0.875,
  bbox: { x: 10, y: 20, w: 120, h: 80 },
  metrics: { rdd_code: "D00" },
  chainage_km: 12.345,
  chainage_is_estimated: true,
  position_confidence: "B",
  observed_at: "2026-12-09T13:00:05Z",
  model_name: "mock",
  model_version: "0.1.0",
  created_at: "2026-12-09T13:01:00Z",
  is_simulated: true,
  license_status: "simulated",
  validation_status: "confirmado",
  effective_class_code: "fisura_longitudinal",
  effective_class_label: "Fisura longitudinal",
  effective_severity: "alta",
  technical_note: 'Nota con "comillas", coma',
  validated_by: "user-1",
  validated_at: "2026-12-09T14:00:00Z",
  frame_storage_path: "org-1/srv-1/run-1/frame_0000005000.jpg",
  frame_width: 1920,
  frame_height: 1080,
  timestamp_ms: 5000,
  survey_timestamp_ms: 5000,
  lat: -31.4201,
  lon: -64.1885,
};


describe("M-04 — CSV sin inyección de fórmulas", () => {
  it.each(["=HYPERLINK(\"http://x\",\"clic\")", "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"])(
    "neutraliza una celda de texto que empieza con %j",
    (payload) => {
      const csv = observationsToCsv([{ ...SAMPLE_OBS, technical_note: payload }]);
      const cell = csv.split("\n").slice(1).join("\n");
      expect(cell).toContain(`'${payload.replace(/"/g, '""')}`);
    },
  );

  it("no altera números negativos (latitud y longitud)", () => {
    const csv = observationsToCsv([SAMPLE_OBS]);
    expect(csv).toContain(",-31.4201000,-64.1885000,");
  });
});

describe("B-04 — marca de agua de borrador en todas las páginas", () => {
  function manyFrames(b: ReportEvidenceBundle): ReportEvidenceBundle {
    const frame = b.evidence_frames[0];
    b.evidence_frames = Array.from({ length: 160 }, (_, i) => ({
      ...frame,
      frame_id: `f${i}`,
      sha256: i.toString(16).padStart(64, "0"),
    }));
    return b;
  }

  it("un borrador real (sin simulados ni licencia en revisión) lleva la marca en cada página", async () => {
    const { pdfBytes } = await buildDefensibleReportPdf(manyFrames(bundle(false)));
    const pages = (await PDFDocument.load(pdfBytes)).getPageCount();
    expect(pages).toBeGreaterThan(1);
    const text = extractPdfContentText(pdfBytes);
    const count = text.split(DRAFT_WATERMARK_TEXT).length - 1;
    expect(count).toBe(pages);
  });

  it("un informe emitido no lleva la marca de borrador", async () => {
    const b = manyFrames(bundle(false));
    b.report.status = "emitido";
    b.report.version_number = 1;
    const { pdfBytes } = await buildDefensibleReportPdf(b);
    expect(extractPdfContentText(pdfBytes)).not.toContain(DRAFT_WATERMARK_TEXT);
  });
});

// --------------------------------------------------------------------------- M-17
// Afirmaciones que contradicen los límites declarados (docs/OBJETIVO.md §4). El test anterior
// «sin claims prohibidos» solo verificaba el descargo; este busca las afirmaciones en el texto.
const FORBIDDEN_CLAIMS: RegExp[] = [
  /retrorreflexion (medida|de \d|:\s*\d)/i,
  /\bmcd\b|cd\/lx|cd·lx/i,
  /profundidad (medida|de \d|:\s*\d)|\d+(\.\d+)?\s*mm de profundidad/i,
  /\bIRI\s*[:=]?\s*\d/,
  /confianza\s*A\b/,
  /certific|homologad|cumple (con )?(la )?norma|topografic|diagnostico definitivo/i,
];

function findForbiddenClaims(text: string): string[] {
  return FORBIDDEN_CLAIMS.filter((re) => re.test(text)).map((re) => re.source);
}

describe("M-17 — el informe no hace afirmaciones prohibidas", () => {
  it("el detector reconoce afirmaciones prohibidas (control positivo)", () => {
    expect(findForbiddenClaims("Retrorreflexion medida: 150 mcd/m2")).not.toEqual([]);
    expect(findForbiddenClaims("Bache con 45 mm de profundidad")).not.toEqual([]);
    expect(findForbiddenClaims("IRI = 3.2 m/km")).not.toEqual([]);
    expect(findForbiddenClaims("Progresiva con confianza A")).not.toEqual([]);
    expect(findForbiddenClaims("Se certifica el cumplimiento")).not.toEqual([]);
  });

  it.each([
    ["borrador con datos simulados", true, "borrador"],
    ["borrador real", false, "borrador"],
    ["emitido", false, "emitido"],
  ] as const)("PDF %s: incluye los límites y ninguna afirmación prohibida", async (_n, sim, status) => {
    const b = bundle(sim);
    b.report.status = status;
    const { pdfBytes } = await buildDefensibleReportPdf(b);
    const text = extractPdfContentText(pdfBytes);
    expect(findForbiddenClaims(text)).toEqual([]);
    expect(text).toContain("No se mide retrorreflexion");
    expect(text).toContain("No se mide profundidad de baches");
    expect(text).toContain("nunca A");
  });
});

// --------------------------------------------------------------------------- M-11
describe("M-11 — el PDF del informe no incluye la severidad", () => {
  it.each(["borrador", "emitido"] as const)("PDF %s: sin severidad sugerida ni efectiva", async (status) => {
    const b = bundle(false);
    b.report.status = status;
    for (const o of b.validated_observations) o.effective_severity = "alta";
    const { pdfBytes } = await buildDefensibleReportPdf(b);
    const text = extractPdfContentText(pdfBytes);
    expect(b.validated_observations.length).toBeGreaterThan(0);
    expect(text).toMatch(/Clase: /);
    expect(text).not.toMatch(/\((alta|media|baja)\)/i);
    expect(text).not.toMatch(/severidad/i);
  });
});
