import Link from "next/link";
import { redirect } from "next/navigation";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { SignOutButton } from "@/components/SignOutButton";
import { getActiveOrgForPage } from "@/lib/active-org-server";
import {
  PILOT_WARNING_BANNER,
  PRODUCT_LIMITATIONS_TEXT,
  formatChainageLabel,
} from "@/lib/domain";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MILESTONES = [
  { id: "1.0", title: "Base, PWA, Auth y PostGIS", status: "Completado" },
  { id: "1.1", title: "Relevamiento y carga TUS reanudable", status: "Completado" },
  { id: "1.2", title: "Cola PostgreSQL y worker Docker", status: "Completado" },
  { id: "1.3", title: "Fotogramas, capítulos GoPro y GPS", status: "Completado" },
  { id: "1.4", title: "Detección inicial (Mock + ONNX)", status: "Completado" },
  { id: "1.5", title: "Galería, mapa MapLibre y validación", status: "Completado" },
];

export default async function PanelPage() {
  if (!isSupabaseConfigured()) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-12">
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-amber-950">
          <h1 className="text-lg font-semibold">Configuración pendiente</h1>
          <p className="mt-2 text-sm">
            Configurá <code>NEXT_PUBLIC_SUPABASE_URL</code> y{" "}
            <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> para conectar la
            autenticación y la base de datos PostGIS.
          </p>
        </div>
      </main>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { error: orgError } = await supabase.from("organizations").select("id").limit(1);

  // Auditoría B-10: organización activa elegida por el usuario (no la primera membresía).
  const { active, memberships } = await getActiveOrgForPage(supabase, user.id);
  const activeOrg = active ? { id: active.org_id, name: active.org_name } : null;
  const activeRole = active?.role ?? null;
  const isClientReader = activeRole === "client_reader";

  const { data: recentSurveys } = isClientReader
    ? { data: [] }
    : await supabase
      .from("surveys")
      .select(
        "id, km_from, km_to, direction, survey_date, routes(code, name)",
      )
      .eq("org_id", activeOrg?.id ?? "")
      .order("created_at", { ascending: false })
      .limit(5);

  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Plataforma de Inspección y Trazabilidad Vial
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              Panel principal · Trazabilidad Vial
            </h1>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right text-xs text-[#526066]">
              <p className="font-medium text-[#162328]">{user.email}</p>
              <p>{activeOrg ? activeOrg.name : "Sin organización asignada"}</p>
            </div>
            <OrgSwitcher memberships={memberships} activeOrgId={activeOrg?.id ?? null} />
            <SignOutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        {orgError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            No se pudo consultar la organización (verificá que las migraciones de
            Supabase estén aplicadas): {orgError.message}
          </div>
        )}

        {!orgError && !activeOrg && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            Tu usuario inició sesión correctamente, pero todavía no está vinculado
            a una organización en <code>organization_members</code>. Ejecutá el
            vínculo indicado en <code>supabase/seed.sql</code> para habilitar RLS.
          </div>
        )}

        {isClientReader ? (
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#DFDBD2] bg-white p-6">
            <div>
              <h2 className="text-base font-semibold text-[#162328]">
                Acceso lector del comitente (solo lectura)
              </h2>
              <p className="mt-1 text-sm text-[#526066]">
                Podés consultar los informes técnicos compartidos con tu usuario
                y verificar la integridad SHA-256 de archivos entregados.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/informes"
                className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B2E39]"
              >
                Ver informes compartidos
              </Link>
              <Link
                href="/verificar"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Verificar SHA-256
              </Link>
            </div>
          </section>
        ) : (
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#DFDBD2] bg-white p-6">
            <div>
              <h2 className="text-base font-semibold text-[#162328]">
                Relevamientos, trazabilidad y evidencia
              </h2>
              <p className="mt-1 text-sm text-[#526066]">
                Administrá rutas con mojones, trabajos de demarcación, líneas de
                tiempo antes/después, carga TUS e informes defendibles.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/rutas"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Rutas y mojones
              </Link>
              <Link
                href="/demarcacion"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Demarcación y garantías
              </Link>
              <Link
                href="/informes"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Informes defendibles
              </Link>
              {activeRole === "admin" && (
                <Link
                  href="/admin/licencias"
                  className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
                >
                  Licencias de modelo
                </Link>
              )}
              <Link
                href="/verificar"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Verificar SHA-256
              </Link>
              <Link
                href="/relevamientos"
                className="rounded-lg border border-[#C9C4B8] bg-white px-4 py-2 text-sm font-medium text-[#162328] hover:bg-[#F1EFE9]"
              >
                Ver relevamientos
              </Link>
              <Link
                href="/relevamientos/lote"
                className="rounded-lg border border-[#0F3D4C] bg-white px-4 py-2 text-sm font-medium text-[#0F3D4C] hover:bg-[#0F3D4C]/5"
              >
                Carga en lote
              </Link>
              <Link
                href="/relevamientos/nuevo"
                className="rounded-lg bg-[#0F3D4C] px-4 py-2 text-sm font-medium text-white hover:bg-[#0B2E39]"
              >
                + Nuevo relevamiento
              </Link>
            </div>
          </section>
        )}

        {recentSurveys && recentSurveys.length > 0 && (
          <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#0F3D4C]">
                Últimos relevamientos
              </h2>
              <Link
                href="/relevamientos"
                className="text-xs font-medium text-[#0F3D4C] hover:underline"
              >
                Ver todos →
              </Link>
            </div>
            <div className="mt-3 space-y-2">
              {recentSurveys.map((s) => {
                const route = Array.isArray(s.routes) ? s.routes[0] : s.routes;
                return (
                  <Link
                    key={s.id}
                    href={`/relevamientos/${s.id}`}
                    className="flex items-center justify-between rounded-xl border border-[#E6E2D9] bg-[#FAF9F6] px-4 py-3 text-sm hover:border-[#0F3D4C]"
                  >
                    <span className="font-medium text-[#162328]">
                      {route ? `${route.code} · ${route.name}` : "Ruta"} (
                      {s.direction})
                    </span>
                    <span className="text-xs text-[#526066]">
                      {s.survey_date} ·{" "}
                      {s.km_from !== null
                        ? formatChainageLabel(s.km_from, true)
                        : "Sin progresiva"}
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Alcance del prototipo
            </h2>
            <p className="mt-2 text-sm text-[#39464B]">
              Evidencia técnica georreferenciada y fechada del estado del
              pavimento para tres indicadores: <strong>fisuras</strong>,{" "}
              <strong>baches</strong> y{" "}
              <strong>estado visual de la demarcación</strong>.
            </p>
          </div>

          <div className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Límites técnicos declarados
            </h2>
            <p className="mt-2 text-sm text-[#39464B]">
              {PRODUCT_LIMITATIONS_TEXT}
            </p>
          </div>
        </section>

        <section className="rounded-2xl border border-[#DFDBD2] bg-white p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[#0F3D4C]">
            Hitos de la Etapa 1
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {MILESTONES.map((m) => (
              <div
                key={m.id}
                className="rounded-xl border border-[#E6E2D9] bg-[#FAF9F6] p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0F3D4C]">
                    Hito {m.id}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${m.status === "Activo"
                      ? "bg-[#0F3D4C] text-white"
                      : "bg-[#EAE6DC] text-[#526066]"
                      }`}
                  >
                    {m.status}
                  </span>
                </div>
                <p className="mt-2 text-sm font-medium text-[#162328]">
                  {m.title}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
