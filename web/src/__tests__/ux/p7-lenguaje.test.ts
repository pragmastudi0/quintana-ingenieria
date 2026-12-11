// Rediseño UX, parte 7: el lenguaje del usuario en toda la aplicación (glosario §5).
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PROCESSING_STATUS_LABELS, PRODUCT_LIMITATIONS_TEXT } from "@/lib/domain";
import { VALIDATION_STATUS_LABELS } from "@/lib/export";

const SRC = path.join(__dirname, "../..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "__tests__" ? [] : walk(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

// Zonas donde el término interno sí puede aparecer: Detalles técnicos, Administración,
// el informe PDF y código que no muestra texto al usuario.
const ALLOWED_FILES = [
  "components/ProcessingRunsPanel.tsx",
  "components/ChainageReferenceStep.tsx",
  "components/LicenseApprovalClient.tsx",
  "components/admin/",
  "app/(app)/admin/",
  "app/api/",
  "lib/report-pdf.ts",
  "lib/security-headers.ts",
  "lib/supabase/",
  "lib/sha256-stream.ts",
  "lib/tus-upload.ts",
  "middleware.ts",
];
// Marca de línea para textos dentro de «Detalles técnicos» en archivos mixtos.
const MARKER = "lenguaje: técnico";

const CASE_SENSITIVE = /\bTUS\b/;
const FORBIDDEN =
  /\bSupabase\b|\bVercel\b|\bworkers?\b|\bPostgreSQL\b|\bencol\w*|\bHitos?\b|\bmock\b|\bbuckets?\b|\bpipeline\b|append-only|SHA-256|\bcorridas?\b/i;

function userTexts(file: string): Array<{ line: number; text: string }> {
  const src = readFileSync(file, "utf8");
  const lines = src.split("\n");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    let text: string | null = null;
    if (ts.isJsxText(node)) text = node.getText();
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ");
    if (text !== null && /\s/.test(text.trim()) && /[A-Za-zÁÉÍÓÚáéíóú]/.test(text)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line;
      const near = [lines[line - 1] ?? "", lines[line] ?? ""].join("\n");
      if (!near.includes(MARKER)) out.push({ line: line + 1, text: text.trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe("términos internos fuera de las pantallas del usuario", () => {
  const files = [...walk(path.join(SRC, "app")), ...walk(path.join(SRC, "components")), ...walk(path.join(SRC, "lib"))].filter(
    (f) => !ALLOWED_FILES.some((a) => path.relative(SRC, f).startsWith(a)),
  );
  it("ningún texto visible usa TUS, Supabase, Vercel, worker, PostgreSQL, encolar, Hito, mock, bucket, pipeline, append-only, SHA-256 ni corrida", () => {
    const offenders: string[] = [];
    for (const f of files) {
      for (const t of userTexts(f)) {
        if (CASE_SENSITIVE.test(t.text) || FORBIDDEN.test(t.text)) offenders.push(`${path.relative(SRC, f)}:${t.line} ${t.text.slice(0, 90)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("estados con las palabras del glosario", () => {
  it("deterioros: Para revisar, Confirmado, Corregido, Descartado, No revisado", () => {
    expect(VALIDATION_STATUS_LABELS).toMatchObject({
      detectado_por_ia: "Para revisar",
      confirmado: "Confirmado",
      corregido: "Corregido",
      rechazado: "Descartado",
      no_revisado: "No revisado",
    });
  });
  // Los motivos de error (recuperable / no recuperable) se ven solo en Detalles técnicos;
  // en las pantallas comunes el estado es «Con problemas» (lib/survey-status.ts).
  it("procesamiento: Listo para revisar, Terminado, En espera", () => {
    expect(PROCESSING_STATUS_LABELS).toMatchObject({
      en_cola: "En espera",
      revision_pendiente: "Listo para revisar",
      finalizado: "Terminado",
      cancelado: "Cancelado",
    });
  });
});

describe("límites técnicos solo en «Acerca de» y al pie del informe", () => {
  it("ninguna otra pantalla los muestra", () => {
    const users = [...walk(path.join(SRC, "app")), ...walk(path.join(SRC, "components"))]
      .filter((f) => readFileSync(f, "utf8").includes("PRODUCT_LIMITATIONS_TEXT"))
      .map((f) => path.relative(SRC, f));
    expect(users).toEqual(["app/(app)/acerca/page.tsx"]);
    expect(PRODUCT_LIMITATIONS_TEXT.length).toBeGreaterThan(20);
  });
});

describe("Progresiva (km) en las pantallas de ingeniería", () => {
  it.each([
    ["components/SurveyResultsWorkspace.tsx", /Progresiva \(km\)/],
    ["components/RouteTimelineWorkspace.tsx", /Progresiva \(km\)/],
    ["components/MarkingWorksWorkspace.tsx", /Progresiva \(km\)/],
  ])("%s rotula la progresiva como «Progresiva (km)»", (rel, re) => {
    expect(readFileSync(path.join(SRC, rel), "utf8")).toMatch(re);
  });
});
