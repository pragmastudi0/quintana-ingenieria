export type WarrantyStatus = "vigente" | "por_vencer" | "vencida";

export type WarrantyFilter =
  | "todos"
  | "vigentes"
  | "por_vencer"
  | "sin_relevamiento_posterior"
  | "vencidas";

export interface MarkingWorkStatusRow {
  id: string;
  org_id: string;
  route_id: string;
  route_code: string;
  route_name: string;
  direction: "ascendente" | "descendente";
  km_from: number;
  km_to: number;
  marking_type: "borde" | "eje" | "otras";
  material: string;
  executed_at: string;
  warranty_ends_at: string;
  responsible: string;
  notes: string | null;
  days_remaining: number;
  linked_surveys_count: number;
  post_execution_surveys_count: number;
  latest_survey_date: string | null;
}

export const MARKING_TYPE_LABELS: Record<string, string> = {
  borde: "Línea de borde",
  borde_izquierdo: "Borde izquierdo",
  borde_derecho: "Borde derecho",
  eje: "Línea de eje",
  otras: "Otras marcas",
};

export function classifyWarrantyStatus(
  daysRemaining: number,
  expiringWithinDays = 90,
): WarrantyStatus {
  if (daysRemaining < 0) return "vencida";
  if (daysRemaining <= expiringWithinDays) return "por_vencer";
  return "vigente";
}

export function filterMarkingWorks(
  rows: MarkingWorkStatusRow[],
  filter: WarrantyFilter,
  expiringWithinDays = 90,
): MarkingWorkStatusRow[] {
  return rows.filter((row) => {
    const status = classifyWarrantyStatus(
      row.days_remaining,
      expiringWithinDays,
    );
    switch (filter) {
      case "vigentes":
        return status === "vigente" || status === "por_vencer";
      case "por_vencer":
        return status === "por_vencer";
      case "vencidas":
        return status === "vencida";
      case "sin_relevamiento_posterior":
        return row.post_execution_surveys_count === 0;
      case "todos":
      default:
        return true;
    }
  });
}
