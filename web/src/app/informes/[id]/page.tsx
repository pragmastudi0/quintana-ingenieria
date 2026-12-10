import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ReportDetailClient } from "@/components/ReportDetailClient";
import { PILOT_WARNING_BANNER } from "@/lib/domain";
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
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Informe técnico · {bundle.route.code}
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              {bundle.report.title}
            </h1>
          </div>
          <Link
            href="/informes"
            className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
          >
            ← Volver a informes
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <ReportDetailClient
          bundle={bundle}
          isClientReader={isClientReader}
          canManage={canManage}
          pdfSha256={reportMeta?.pdf_sha256 ?? null}
        />
      </main>
    </div>
  );
}
