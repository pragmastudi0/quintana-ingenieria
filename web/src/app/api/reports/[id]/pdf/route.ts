import { NextResponse, type NextRequest } from "next/server";
import {
  buildDefensibleReportPdf,
  type ReportEvidenceBundle,
} from "@/lib/report-pdf";
import { createAdminClient } from "@/lib/supabase/admin";
import { canEmitReports } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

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

  // Auditoría M-03: un informe emitido se sirve SOLO desde el PDF guardado; nunca se regenera.
  if (reportRow.status === "emitido") {
    if (!reportRow.pdf_storage_path) {
      return NextResponse.json(
        { error: "El informe emitido no tiene PDF guardado." },
        { status: 502 },
      );
    }
    const { data: pdfBlob, error: dlError } = await supabase.storage
      .from("survey-reports")
      .download(reportRow.pdf_storage_path);
    if (!pdfBlob || dlError) {
      return NextResponse.json(
        { error: "No se pudo descargar el PDF emitido. Reintentá más tarde." },
        { status: 502 },
      );
    }
    const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== (reportRow.pdf_sha256 ?? "").toLowerCase()) {
      return NextResponse.json(
        { error: "El PDF guardado no coincide con el SHA-256 registrado del informe emitido." },
        { status: 409 },
      );
    }
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="informe-v${reportRow.version_number ?? 1}.pdf"`,
        "X-Report-SHA256": actualSha,
      },
    });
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

  // Auditoría A-03 y rediseño §7.4: el ingeniero edita borradores, pero emitir sigue
  // siendo exclusivo del admin de la organización del informe (misma regla que la base).
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", bundle.report.org_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!canEmitReports((membership as { role?: string } | null)?.role)) {
    return NextResponse.json(
      { error: "Solo un administrador de la organización puede emitir informes." },
      { status: 403 },
    );
  }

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

  // Auditoría C-01: el PDF lo escribe el servidor (service_role) en su propia ruta por versión,
  // y emit_report verifica en la base que el actor sea admin y que el objeto exista.
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Servidor sin credenciales de emisión" },
      { status: 500 },
    );
  }
  const { data: lastEmitted } = await admin
    .from("reports")
    .select("version_number")
    .eq("org_id", bundle.report.org_id)
    .eq("route_id", bundle.report.route_id)
    .eq("direction", bundle.report.direction)
    .eq("status", "emitido")
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  const nextVersion =
    Number((lastEmitted as { version_number?: number } | null)?.version_number ?? 0) + 1;
  const storagePath = `${bundle.report.org_id}/${bundle.report.id}/v${nextVersion}.pdf`;
  const { error: uploadError } = await admin.storage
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

  const { data: emitted, error: emitError } = await admin.rpc("emit_report", {
    p_report_id: id,
    p_actor: user.id,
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
    await admin.storage.from("survey-reports").remove([storagePath]);
    return NextResponse.json({ error: emitError.message }, { status: 400 });
  }

  return NextResponse.json({ report: emitted, pdf_sha256: sha256 });
}
