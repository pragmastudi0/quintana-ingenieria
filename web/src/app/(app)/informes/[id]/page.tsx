import { canEditReportDrafts } from "@/lib/roles";
import { PageHeader } from "@/components/ui/PageHeader";
import { notFound, redirect } from "next/navigation";
import { ReportDetailClient } from "@/components/ReportDetailClient";
import type { ReportEvidenceBundle } from "@/lib/report-pdf";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function ReportDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }


  const { data: reportMeta } = await supabase
    .from("reports")
    .select("pdf_sha256")
    .eq("id", id)
    .maybeSingle();

  const { data: bundleRaw, error } = await supabase.rpc(
    "get_report_evidence_bundle",
    { p_report_id: id },
  );

  if (error || !bundleRaw) {
    notFound();
  }

  const bundle = bundleRaw as ReportEvidenceBundle;

  // Rol en la organización DEL INFORME (no la primera membresía): auditoría A-03 / B-10.
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("user_id", user.id)
    .eq("org_id", bundle.report.org_id)
    .maybeSingle();
  const role = (membership as { role?: string } | null)?.role ?? "client_reader";
  const isClientReader = role === "client_reader";
  const canManage = role === "admin";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader back={{ href: "/informes", label: "Informes" }} title={bundle.report.title} subtitle={`Informe técnico · ${bundle.route.code}`} />
        <ReportDetailClient
          bundle={bundle}
          isClientReader={isClientReader}
          canManage={canManage}
          canEditDraft={canEditReportDrafts(role)}
          pdfSha256={reportMeta?.pdf_sha256 ?? null}
        />
    </div>
  );
}
