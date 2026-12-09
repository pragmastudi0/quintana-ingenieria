import { NextResponse, type NextRequest } from "next/server";
import {
  buildDefensibleReportPdf,
  type ReportEvidenceBundle,
} from "@/lib/report-pdf";
import { createClient } from "@/lib/supabase/server";

async function loadEmbeddedFrames(
  supabase: Awaited<ReturnType<typeof createClient>>,
  frames: ReportEvidenceBundle["evidence_frames"],
): Promise<Record<string, Uint8Array>> {
  const result: Record<string, Uint8Array> = {};
  const uploadFrames = frames.filter((f) => f.is_uploaded_evidence).slice(0, 12);
  await Promise.all(
    uploadFrames.map(async (f) => {
      try {
        const { data } = await supabase.storage
          .from("survey-frames")
          .download(f.storage_path);
        if (data) {
          result[f.frame_id] = new Uint8Array(await data.arrayBuffer());
        }
      } catch {
        // Si falla la descarga de un fotograma, se mantiene su referencia SHA-256.
      }
    }),
  );
  return result;
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const { data: reportRow, error: repError } = await supabase
    .from("reports")
    .select("id, title, status, version_number, pdf_storage_path, pdf_sha256")
    .eq("id", id)
    .maybeSingle();

  if (repError || !reportRow) {
    return NextResponse.json(
      { error: "Informe no encontrado o sin permisos" },
      { status: 404 },
    );
  }

  // Si ya está emitido y congelado en survey-reports, devolver el artefacto exacto
  if (reportRow.status === "emitido" && reportRow.pdf_storage_path) {
    const { data: pdfBlob, error: dlError } = await supabase.storage
      .from("survey-reports")
      .download(reportRow.pdf_storage_path);
    if (pdfBlob && !dlError) {
      const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="informe-v${reportRow.version_number ?? 1}.pdf"`,
          "X-Report-SHA256": reportRow.pdf_sha256 ?? "",
        },
      });
    }
  }

  const { data: bundleRaw, error: bundleError } = await supabase.rpc(
    "get_report_evidence_bundle",
    { p_report_id: id },
  );
  if (bundleError || !bundleRaw) {
    return NextResponse.json(
      { error: bundleError?.message || "No se pudo armar la evidencia del informe" },
      { status: 400 },
    );
  }

  const bundle = bundleRaw as ReportEvidenceBundle;
  bundle.embedded_frame_jpegs = await loadEmbeddedFrames(
    supabase,
    bundle.evidence_frames,
  );

  const { pdfBytes, sha256 } = await buildDefensibleReportPdf(bundle);
  return new NextResponse(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="informe-borrador-${id.slice(0, 8)}.pdf"`,
      "X-Report-SHA256": sha256,
    },
  });
}

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const { data: bundleRaw, error: bundleError } = await supabase.rpc(
    "get_report_evidence_bundle",
    { p_report_id: id },
  );
  if (bundleError || !bundleRaw) {
    return NextResponse.json(
      { error: bundleError?.message || "Informe no encontrado" },
      { status: 404 },
    );
  }

  const bundle = bundleRaw as ReportEvidenceBundle;
  if (bundle.report.status === "emitido") {
    return NextResponse.json(
      { error: "El informe ya fue emitido y no puede re-emitirse." },
      { status: 400 },
    );
  }
  if (bundle.contains_simulated || bundle.report.contains_simulated) {
    return NextResponse.json(
      {
        error:
          "No se puede emitir como versión final un informe que contiene resultados simulados.",
      },
      { status: 400 },
    );
  }
  if (bundle.contains_internal_review) {
    return NextResponse.json(
      {
        error:
          "No se puede emitir como versión final un informe con resultados de un modelo en revisión de licencia (internal_review).",
      },
      { status: 400 },
    );
  }

  bundle.embedded_frame_jpegs = await loadEmbeddedFrames(
    supabase,
    bundle.evidence_frames,
  );
  // Marcar encabezado de versión prevista antes de congelar
  const previewBundle: ReportEvidenceBundle = {
    ...bundle,
    report: {
      ...bundle.report,
      status: "emitido",
    },
  };
  const { pdfBytes, sha256 } = await buildDefensibleReportPdf(previewBundle);

  const storagePath = `${bundle.report.org_id}/${bundle.report.id}/${Date.now()}.pdf`;
  const { error: uploadError } = await supabase.storage
    .from("survey-reports")
    .upload(storagePath, pdfBytes, {
      contentType: "application/pdf",
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json(
      { error: `No se pudo guardar el PDF emitido: ${uploadError.message}` },
      { status: 500 },
    );
  }

  const { data: emitted, error: emitError } = await supabase.rpc("emit_report", {
    p_report_id: id,
    p_pdf_storage_path: storagePath,
    p_pdf_sha256: sha256,
    p_snapshot: {
      surveys_count: bundle.surveys.length,
      validated_observations_count: bundle.validated_observations.length,
      original_videos_count: bundle.original_videos.length,
      evidence_frames_count: bundle.evidence_frames.length,
      paint_segments_count: bundle.paint_segments.length,
    },
  });

  if (emitError) {
    return NextResponse.json({ error: emitError.message }, { status: 400 });
  }

  return NextResponse.json({ report: emitted, pdf_sha256: sha256 });
}
