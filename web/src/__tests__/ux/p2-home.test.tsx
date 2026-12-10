// Rediseño UX, parte 2: Inicio por rol (reemplaza el panel).
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EngineerHome } from "@/components/home/EngineerHome";
import { OperatorHome } from "@/components/home/OperatorHome";
import { simpleSurveyStatus } from "@/lib/survey-status";

afterEach(() => cleanup());

describe("estado simple de un relevamiento", () => {
  const run = (status: string, created_at = "2026-12-10T10:00:00Z") => ({ status, created_at });
  const up = (upload_status: string) => ({ upload_status });
  it.each([
    [[], [], "borrador"],
    [[up("uploading")], [], "subiendo"],
    [[up("uploaded")], [], "borrador"],
    [[up("failed")], [], "con_problemas"],
    [[up("uploaded")], [run("en_cola")], "procesando"],
    [[up("uploaded")], [run("procesando")], "procesando"],
    [[up("uploaded")], [run("analisis_geoespacial")], "procesando"],
    [[up("uploaded")], [run("revision_pendiente")], "listo_para_revisar"],
    [[up("uploaded")], [run("finalizado")], "terminado"],
    [[up("uploaded")], [run("error_recuperable")], "con_problemas"],
    [[up("uploaded")], [run("cancelado")], "con_problemas"],
  ])("videos %j y procesamientos %j → %s", (videos, runs, expected) => {
    expect(simpleSurveyStatus({ videos, runs }).key).toBe(expected);
  });
  it("usa el procesamiento más reciente", () => {
    expect(simpleSurveyStatus({ videos: [up("uploaded")], runs: [run("finalizado", "2026-12-11T00:00:00Z"), run("cancelado", "2026-12-10T00:00:00Z")] }).key).toBe("terminado");
  });
  it("con problemas trae un aviso accionable", () => {
    const s = simpleSurveyStatus({ videos: [up("failed")], runs: [] });
    expect(s.hint).toMatch(/video/i);
  });
});

const SURVEYS = [
  { id: "s1", label: "E96 · Altas Cumbres", date: "2026-12-10", km: "km 3,9 → 5,6", status: simpleSurveyStatus({ videos: [{ upload_status: "uploaded" }], runs: [{ status: "procesando", created_at: "x" }] }), pending: 0 },
  { id: "s2", label: "E96 · Altas Cumbres", date: "2026-12-08", km: "", status: simpleSurveyStatus({ videos: [{ upload_status: "failed" }], runs: [] }), pending: 0 },
];

describe("Inicio del operador", () => {
  it("botón grande «Nuevo relevamiento» y sus últimos relevamientos con estado simple", () => {
    render(<OperatorHome name="juan" surveys={SURVEYS} />);
    expect(screen.getByRole("link", { name: /Nuevo relevamiento/ })).toHaveAttribute("href", "/relevamientos/nuevo");
    const list = screen.getByRole("list", { name: "Tus últimos relevamientos" });
    expect(within(list).getByText("Procesando")).toBeInTheDocument();
    expect(within(list).getByText("Con problemas")).toBeInTheDocument();
  });
  it("estado vacío con acción", () => {
    render(<OperatorHome name="juan" surveys={[]} />);
    expect(screen.getByText("Todavía no cargaste recorridos")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Nuevo relevamiento/ }).length).toBeGreaterThan(0);
  });
});

describe("Inicio del ingeniero", () => {
  it("pendientes, garantías por vencer, tramos que empeoraron y últimos relevamientos", () => {
    render(
      <EngineerHome
        name="ana"
        pendingCount={152}
        canReview
        expiringWarranties={[{ id: "w1", label: "E96 km 2–6 · Línea de eje", daysRemaining: 20 }]}
        criticalSegments={[{ routeId: "r1", routeLabel: "E96", direction: "ascendente", kmStart: 4.1, kmEnd: 4.2, paintDeltaPct: -12, pavementCount: 3 }]}
        surveys={SURVEYS}
        drafts={[]}
      />,
    );
    expect(screen.getByText("152")).toBeInTheDocument();
    expect(screen.getByText(/deterioros para revisar/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Revisar/ })).toHaveAttribute("href", "/revision");
    expect(screen.getAllByText(/garantías? por vencer/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/empeoraron pavimento y pintura/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Progresiva \(km\) 4,100 → 4,200/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Últimos relevamientos" })).toBeInTheDocument();
  });
  it("sin pendientes: mensaje de al día", () => {
    render(<EngineerHome name="ana" pendingCount={0} canReview expiringWarranties={[]} criticalSegments={[]} surveys={[]} drafts={[]} />);
    expect(screen.getByText(/al día/i)).toBeInTheDocument();
  });
});

describe("el panel viejo desaparece", () => {
  const src = readFileSync(path.join(__dirname, "../../app/(app)/panel/page.tsx"), "utf8");
  it("sin hitos, alcance del prototipo ni botones técnicos", () => {
    expect(src).not.toMatch(/Hitos de la Etapa|Alcance del prototipo|Verificar SHA-256|MILESTONES/);
  });
  it("el lector del comitente va directo a Informes", () => {
    expect(src).toMatch(/client_reader[\s\S]*redirect\("\/informes"\)/);
  });
});

import { criticalSegmentsFrom } from "@/lib/home-data";
import type { RouteTimelinePayload } from "@/lib/timeline";

describe("tramos que empeoraron juntos (dos últimos relevamientos)", () => {
  it("compara las dos fechas más recientes y devuelve los tramos con pintura peor y deterioros", () => {
    const sv = (id: string, d: string) => ({ id, survey_date: d, camera_model: "", km_from: 1, km_to: 1.2, direction: "ascendente", latest_run_id: id, is_simulated: false, run_status: "finalizado", model_name: "m", model_version: "1" });
    const paint = (s: string, k: number, pct: number) => ({ survey_id: s, run_id: s, segment_km_start: k, segment_km_end: k + 0.1, segment_length_m: 100, marking_type: "eje", avg_visible_continuity_pct: pct, frames_count: 5, is_simulated: false, model_name: "c", model_version: "1" });
    const pav = (s: string, k: number, n: number) => ({ survey_id: s, segment_km_start: k, segment_km_end: k + 0.1, total_observations: n, active_observations: n, validated_observations: 0, has_simulated: false, by_class: { bache: n }, by_validation: {} });
    const payload = {
      route: { id: "r1", code: "E96", name: "X" }, direction: "ascendente", segment_length_m: 100,
      surveys: [sv("c", "2026-12-10"), sv("a", "2026-01-10"), sv("b", "2026-06-10")],
      paint_segments: [paint("b", 1.0, 80), paint("c", 1.0, 60), paint("b", 1.1, 80), paint("c", 1.1, 79)],
      pavement_segments: [pav("c", 1.0, 2), pav("c", 1.1, 3)],
    } as unknown as RouteTimelinePayload;
    const out = criticalSegmentsFrom(payload, "E96");
    expect(out).toEqual([expect.objectContaining({ routeId: "r1", kmStart: 1.0, kmEnd: 1.1, paintDeltaPct: -20, pavementCount: 2 })]);
  });
});
