// Rediseño UX, parte 1: navegación por rol (docs/UX_REDISENO.md §3.1).
import { describe, expect, it } from "vitest";
import { bottomNavFor, navFor } from "@/lib/nav";

const labels = (role: string) => navFor(role).flatMap((s) => s.items.map((i) => i.label));

describe("barra lateral: cada rol ve solo lo que usa", () => {
  it("operador: Inicio y Relevamientos (+ Acerca de)", () => {
    expect(labels("operator")).toEqual(["Inicio", "Relevamientos", "Acerca de"]);
  });
  it("ingeniero (validador): Inicio, Relevamientos, Revisión, Rutas, Demarcación, Informes", () => {
    expect(labels("validator")).toEqual([
      "Inicio", "Relevamientos", "Revisión", "Rutas", "Demarcación", "Informes", "Acerca de",
    ]);
  });
  it("admin: además la sección Administración", () => {
    const sections = navFor("admin");
    const admin = sections.find((s) => s.title === "Administración");
    expect(admin?.items.map((i) => i.label)).toEqual(["Usuarios", "Modelos y licencias", "Verificar un archivo"]);
    expect(labels("admin").slice(0, 6)).toEqual(["Inicio", "Relevamientos", "Revisión", "Rutas", "Demarcación", "Informes"]);
  });
  it("lectura interna: sin Revisión ni Administración", () => {
    expect(labels("viewer")).toEqual(["Inicio", "Relevamientos", "Rutas", "Demarcación", "Informes", "Acerca de"]);
  });
  it("lector del comitente: solo Informes, Verificar un archivo y Acerca de", () => {
    expect(labels("client_reader")).toEqual(["Informes", "Verificar un archivo", "Acerca de"]);
  });
  it("Revisión lleva el contador de pendientes", () => {
    const rev = navFor("validator").flatMap((s) => s.items).find((i) => i.label === "Revisión");
    expect(rev).toMatchObject({ href: "/revision", badge: "pending" });
  });
  it("sin términos técnicos en la navegación", () => {
    const all = ["admin", "validator", "operator", "viewer", "client_reader"].flatMap(labels).join(" ");
    expect(all).not.toMatch(/SHA|TUS|worker|Hito|corrida|bucket|pipeline|mock/i);
  });
});

describe("barra inferior del celular", () => {
  it("operador: Inicio, Relevamientos, Nuevo y Más", () => {
    expect(bottomNavFor("operator").map((i) => i.label)).toEqual(["Inicio", "Relevamientos", "Nuevo", "Más"]);
  });
  it("ingeniero: Inicio, Revisión, Relevamientos y Más", () => {
    expect(bottomNavFor("validator").map((i) => i.label)).toEqual(["Inicio", "Revisión", "Relevamientos", "Más"]);
  });
});
