import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";

function formatPaintMethodText(
  modelName: string | null | undefined,
  isSimulated: boolean,
): string {
  if (isSimulated || modelName === "mock") {
    return "Resultado simulado - estimacion visual";
  }
  if (modelName === "classic_color_threshold") {
    return "Método clásico (umbral de color) - estimación visual";
  }
  return `${modelName || "segmentador"} - estimacion visual`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export const REPORT_WATERMARK_TEXT =
  "CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA";

export const REPORT_LIMITATIONS_LIST = [
  "No se mide retrorreflexion reglamentaria (EN 1436); el estado de la demarcacion es una estimacion visual de continuidad.",
  "No se mide profundidad de baches ni indice de rugosidad internacional (IRI).",
  "Las progresivas calculadas son estimadas (confianza B con mojones calibrados o C desde el eje; nunca A).",
  "Toda deteccion automatica se consolida unicamente tras validacion humana registrada con autor y fecha.",
];

export interface ReportBundleObservation {
  id: string;
  survey_id: string;
  survey_date: string;
  frame_id: string;
  class_code: string;
  effective_class_code: string;
  effective_class_label: string;
  effective_severity: string | null;
  validation_status: string;
  technical_note: string | null;
  chainage_km: number | null;
  chainage_is_estimated: boolean;
  position_confidence: string;
  model_name: string;
  model_version: string;
  is_simulated: boolean;
  license_status?: string;
  validated_at: string;
  validator_name: string;
  frame_storage_path: string;
  frame_sha256: string;
  is_uploaded_evidence: boolean;
  /** individual, grilla o zona (trazabilidad de la validación). */
  validation_method?: string | null;
  zone_id?: string | null;
  zone_km_start?: number | null;
  zone_km_end?: number | null;
}

export interface ReportTramo {
  zoneId: string;
  surveyDate: string;
  classLabel: string;
  decision: string;
  kmStart: number | null;
  kmEnd: number | null;
  count: number;
  validatorName: string;
  validatedAt: string;
  isSimulated: boolean;
}

/** Las detecciones validadas en bloque como zona se informan como un tramo. */
export function groupReportObservations(rows: ReportBundleObservation[]): {
  tramos: ReportTramo[];
  puntos: ReportBundleObservation[];
} {
  const byZone = new Map<string, ReportBundleObservation[]>();
  const puntos: ReportBundleObservation[] = [];
  for (const o of rows) {
    if (o.zone_id) {
      const list = byZone.get(o.zone_id) ?? [];
      list.push(o);
      byZone.set(o.zone_id, list);
    } else {
      puntos.push(o);
    }
  }
  const tramos: ReportTramo[] = [];
  for (const [zoneId, list] of byZone) {
    const kms = list.map((o) => o.chainage_km).filter((k): k is number => k !== null).map(Number);
    const first = list[0];
    tramos.push({
      zoneId,
      surveyDate: first.survey_date,
      classLabel: first.effective_class_label,
      decision: first.validation_status,
      kmStart: first.zone_km_start ?? (kms.length ? Math.min(...kms) : null),
      kmEnd: first.zone_km_end ?? (kms.length ? Math.max(...kms) : null),
      count: list.length,
      validatorName: first.validator_name,
      validatedAt: first.validated_at,
      isSimulated: list.some((o) => o.is_simulated),
    });
  }
  tramos.sort((a, b) => (a.kmStart ?? Infinity) - (b.kmStart ?? Infinity));
  return { tramos, puntos };
}

export interface ReportEvidenceBundle {
  report: {
    id: string;
    org_id: string;
    route_id: string;
    direction: string;
    marking_work_id: string | null;
    date_from: string;
    date_to: string;
    title: string;
    client_name: string;
    scope_text: string;
    status: "borrador" | "emitido";
    version_number: number | null;
    contains_simulated: boolean;
    system_version: string;
    emitted_at: string | null;
  };
  route: {
    id: string;
    code: string;
    name: string;
  };
  marking_work: {
    id: string;
    marking_type: string;
    material: string;
    km_from: number;
    km_to: number;
    executed_at: string;
    warranty_ends_at: string;
    responsible: string;
  } | null;
  surveys: Array<{
    id: string;
    survey_date: string;
    camera_model: string | null;
    gps_source: string;
    km_from: number | null;
    km_to: number | null;
    model_name: string | null;
    model_version: string | null;
    is_simulated: boolean;
    license_status?: string;
  }>;
  validated_observations: ReportBundleObservation[];
  original_videos: Array<{
    id: string;
    survey_id: string;
    survey_date: string;
    chapter_index: number;
    original_filename: string;
    sha256: string | null;
    duration_seconds: number | null;
    width: number | null;
    height: number | null;
  }>;
  evidence_frames: Array<{
    frame_id: string;
    survey_id: string;
    survey_date: string;
    chainage_km: number | null;
    position_confidence: string;
    storage_path: string;
    sha256: string;
    is_uploaded_evidence: boolean;
  }>;
  paint_segments: Array<{
    survey_id: string;
    survey_date: string;
    segment_km_start: number;
    segment_km_end: number;
    marking_type: string;
    avg_visible_continuity_pct: number;
    frames_count: number;
    is_simulated: boolean;
    model_name: string;
    model_version: string;
  }>;
  contains_simulated: boolean;
  contains_internal_review?: boolean;
  embedded_frame_jpegs?: Record<string, Uint8Array>;
}

/** Reemplaza caracteres fuera de WinAnsi para dibujar sin errores con Helvetica. */
export const DRAFT_WATERMARK_TEXT = "BORRADOR - SIN VALIDEZ DE INFORME EMITIDO";

export function sanitizeWinAnsi(input: string): string {
  return input
    .replace(/[→➔]/g, "->")
    .replace(/↔/g, "<->")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/×/g, "x")
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ");
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = sanitizeWinAnsi(text).replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function buildDefensibleReportPdf(
  bundle: ReportEvidenceBundle,
): Promise<{ pdfBytes: Uint8Array; sha256: string }> {
  const doc = await PDFDocument.create();
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const margin = 46;
  let page = doc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (cursorY - needed < margin + 24) {
      page = doc.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - margin;
    }
  };

  const drawHeading = (text: string, size = 13) => {
    ensureSpace(size + 18);
    cursorY -= 6;
    page.drawText(sanitizeWinAnsi(text), {
      x: margin,
      y: cursorY,
      size,
      font: fontBold,
      color: rgb(0.06, 0.24, 0.3),
    });
    cursorY -= size + 6;
  };

  const drawLines = (
    text: string,
    opts?: { size?: number; bold?: boolean; maxChars?: number; indent?: number },
  ) => {
    const size = opts?.size ?? 9.5;
    const bold = opts?.bold ?? false;
    const maxChars = opts?.maxChars ?? 92;
    const indent = opts?.indent ?? 0;
    const lines = wrapText(text, maxChars);
    for (const line of lines) {
      ensureSpace(size + 5);
      page.drawText(line, {
        x: margin + indent,
        y: cursorY,
        size,
        font: bold ? fontBold : fontRegular,
        color: rgb(0.09, 0.14, 0.16),
      });
      cursorY -= size + 4;
    }
  };

  // 1. Portada y alcance
  const versionLabel =
    bundle.report.status === "emitido" && bundle.report.version_number
      ? `EMITIDO v${bundle.report.version_number}`
      : "BORRADOR (sujeto a revision)";

  drawHeading("INFORME TECNICO DE TRAZABILIDAD VIAL", 16);
  drawLines(bundle.report.title, { size: 12, bold: true });
  drawLines(`Estado: ${versionLabel} | Sistema v${bundle.report.system_version}`);
  drawLines(`Comitente: ${bundle.report.client_name}`);
  drawLines(
    `Ruta: ${bundle.route.code} - ${bundle.route.name} | Sentido: ${bundle.report.direction}`,
  );
  drawLines(
    `Periodo analizado: ${bundle.report.date_from} a ${bundle.report.date_to}`,
  );
  drawLines(`Alcance: ${bundle.report.scope_text}`);
  if (bundle.marking_work) {
    drawLines(
      `Trabajo de demarcacion vinculado: ${bundle.marking_work.marking_type} (${bundle.marking_work.material}) | km ${Number(bundle.marking_work.km_from).toFixed(3)} -> ${Number(bundle.marking_work.km_to).toFixed(3)} | Ejecucion: ${bundle.marking_work.executed_at} | Garantia hasta: ${bundle.marking_work.warranty_ends_at}`,
    );
  }
  cursorY -= 6;

  // 2. Metodología y LÍMITES explícitos
  drawHeading("1. Metodologia y limites tecnicos");
  for (const limit of REPORT_LIMITATIONS_LIST) {
    drawLines(`- ${limit}`, { indent: 6 });
  }
  cursorY -= 4;

  // 3. Equipo de captura y relevamientos
  drawHeading("2. Relevamientos y equipo de captura");
  if (bundle.surveys.length === 0) {
    drawLines("Sin relevamientos registrados en el rango de fechas.");
  } else {
    for (const s of bundle.surveys) {
      drawLines(
        `- ${s.survey_date} | Camara: ${s.camera_model || "No especificada"} | GPS: ${s.gps_source.toUpperCase()} | Modelo: ${s.model_name || "N/A"} v${s.model_version || "-"}${s.is_simulated ? " [SIMULADO]" : ""}`,
        { indent: 6 },
      );
    }
  }
  cursorY -= 4;

  // 4. Tramos de 100 m (pintura visual estimada) y evolución antes/después
  drawHeading("3. Tramos de 100 m y continuidad visible estimada de pintura");
  if (bundle.paint_segments.length === 0) {
    drawLines("Sin metricas agregadas de pintura en los relevamientos del rango.");
  } else {
    const paintMethods = Array.from(
      new Set(
        bundle.paint_segments.map((seg) =>
          formatPaintMethodText(seg.model_name, seg.is_simulated),
        ),
      ),
    );
    drawLines(`Metodo de segmentacion: ${paintMethods.join(" | ")}`, {
      indent: 6,
      size: 9,
      bold: true,
    });
    for (const seg of bundle.paint_segments.slice(0, 40)) {
      const methodTxt = formatPaintMethodText(seg.model_name, seg.is_simulated);
      drawLines(
        `- ${seg.survey_date} | km ${Number(seg.segment_km_start).toFixed(3)}-${Number(seg.segment_km_end).toFixed(3)} | ${seg.marking_type}: ${Number(seg.avg_visible_continuity_pct).toFixed(1)}% (${seg.frames_count} fotogramas | ${methodTxt})`,
        { indent: 6, size: 9 },
      );
    }
  }
  cursorY -= 4;

  // 5. Solo observaciones validadas por ingeniero
  const validatedOnly = bundle.validated_observations.filter((o) =>
    ["confirmado", "corregido", "rechazado"].includes(o.validation_status),
  );
  drawHeading(
    `4. Observaciones validadas por profesional (${validatedOnly.length})`,
  );
  if (validatedOnly.length === 0) {
    drawLines(
      "No existen observaciones validadas por un profesional en este rango.",
    );
  } else {
    const { tramos, puntos } = groupReportObservations(validatedOnly);
    if (tramos.length > 0) {
      drawLines(`Tramos validados en bloque (${tramos.length}):`, { bold: true });
      for (const t of tramos) {
        const range =
          t.kmStart !== null && t.kmEnd !== null
            ? `Tramo km ${Number(t.kmStart).toFixed(3)}-${Number(t.kmEnd).toFixed(3)} (estimada)`
            : "Tramo sin progresiva";
        drawLines(
          `- [${t.decision.toUpperCase()}] ${t.surveyDate} | ${range} | Clase: ${t.classLabel} | ${t.count} detecciones | Validador: ${t.validatorName} (${t.validatedAt.slice(0, 10)}) | Metodo: zona${t.isSimulated ? " [SIMULADO]" : ""}`,
          { indent: 6, size: 9 },
        );
      }
      if (puntos.length > 0) drawLines("Observaciones puntuales:", { bold: true });
    }
    for (const obs of puntos) {
      const kmTxt =
        obs.chainage_km !== null
          ? `km ${Number(obs.chainage_km).toFixed(3)} (estimada, conf. ${obs.position_confidence})`
          : "sin progresiva";
      drawLines(
        `- [${obs.validation_status.toUpperCase()}] ${obs.survey_date} | ${kmTxt} | Clase: ${obs.effective_class_label} | Validador: ${obs.validator_name} (${obs.validated_at.slice(0, 10)}) | Metodo: ${obs.validation_method ?? "individual"}${obs.is_simulated ? " [SIMULADO]" : ""}`,
        { indent: 6, size: 9 },
      );
      if (obs.technical_note) {
        drawLines(`  Nota tecnica: ${obs.technical_note}`, {
          indent: 14,
          size: 8.5,
        });
      }

      const rawJpeg = bundle.embedded_frame_jpegs?.[obs.frame_id];
      if (rawJpeg) {
        try {
          const jpg = await doc.embedJpg(rawJpeg);
          const scaled = jpg.scaleToFit(240, 135);
          ensureSpace(scaled.height + 16);
          page.drawImage(jpg, {
            x: margin + 12,
            y: cursorY - scaled.height,
            width: scaled.width,
            height: scaled.height,
          });
          cursorY -= scaled.height + 8;
        } catch {
          // Si los bytes no son JPEG válidos, se conserva la referencia SHA-256 en el anexo.
        }
      }
    }
  }
  cursorY -= 4;

  // 6. Anexo criptográfico de evidencia inmutable
  drawHeading("5. Anexo de evidencia criptografica (SHA-256)");
  drawLines("Videos originales inmutables:", { bold: true });
  for (const v of bundle.original_videos) {
    drawLines(
      `- ${v.survey_date} | Cap.${v.chapter_index} ${v.original_filename} | SHA-256: ${v.sha256 || "pendiente"}`,
      { indent: 6, size: 8.5 },
    );
  }
  drawLines("Registro de validaciones (metodo de cada una):", { bold: true });
  const methodCounts = { individual: 0, grilla: 0, zona: 0 } as Record<string, number>;
  for (const o of validatedOnly) {
    const m = o.validation_method ?? "individual";
    methodCounts[m] = (methodCounts[m] ?? 0) + 1;
  }
  drawLines(
    `Totales: individual ${methodCounts.individual ?? 0} | grilla ${methodCounts.grilla ?? 0} | zona ${methodCounts.zona ?? 0}`,
    { indent: 6, size: 8.5 },
  );
  for (const o of validatedOnly) {
    drawLines(
      `- ${o.id.slice(0, 8)} | ${o.chainage_km !== null ? `km ${Number(o.chainage_km).toFixed(3)}` : "sin progresiva"} | ${o.validation_status} | Metodo: ${o.validation_method ?? "individual"} | ${o.validator_name} ${o.validated_at.slice(0, 10)}`,
      { indent: 6, size: 8 },
    );
  }
  drawLines("Fotogramas de evidencia citados:", { bold: true });
  for (const f of bundle.evidence_frames) {
    drawLines(
      `- ${f.survey_date} | km ${f.chainage_km !== null ? Number(f.chainage_km).toFixed(3) : "-"} | SHA-256: ${f.sha256}`,
      { indent: 6, size: 8.5 },
    );
  }

  // Auditoría B-04: un borrador lleva su marca en TODAS las páginas, no solo en la portada.
  if (bundle.report.status !== "emitido") {
    for (const p of doc.getPages()) {
      p.drawText(DRAFT_WATERMARK_TEXT, {
        x: 120,
        y: 420,
        size: 22,
        font: fontBold,
        color: rgb(0.55, 0.55, 0.55),
        opacity: 0.22,
        rotate: degrees(38),
      });
    }
  }

  // 7. Marca de agua diagonal en TODAS las páginas cuando contiene datos simulados o licencia en revisión
  const hasSim = Boolean(bundle.contains_simulated || bundle.report.contains_simulated);
  const hasInternalReview = Boolean(bundle.contains_internal_review);
  if (hasSim || hasInternalReview) {
    const wmText = hasSim
      ? REPORT_WATERMARK_TEXT
      : "MODELO EN REVISION DE LICENCIA (INTERNAL_REVIEW) - BORRADOR NO EMITIBLE";
    for (const p of doc.getPages()) {
      p.drawText(wmText, {
        x: hasSim ? 68 : 42,
        y: 260,
        size: hasSim ? 16 : 13,
        font: fontBold,
        color: rgb(0.75, 0.15, 0.15),
        opacity: 0.25,
        rotate: degrees(38),
      });
    }
  }

  const pdfBytes = await doc.save({ useObjectStreams: false });
  const sha256 = await sha256Hex(pdfBytes);
  return { pdfBytes, sha256 };
}
