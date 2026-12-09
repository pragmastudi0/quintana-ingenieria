import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/components/LoginForm";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe("LoginForm", () => {
  it("renders email, password, submit button and pilot banner", () => {
    render(<LoginForm supabaseConfigured={true} />);

    expect(
      screen.getByText("Modelo en prueba – resultados no validados"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Correo electrónico")).toBeInTheDocument();
    expect(screen.getByLabelText("Contraseña")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Iniciar sesión" }),
    ).toBeInTheDocument();
  });

  it("shows configuration warning when Supabase env is missing", () => {
    render(<LoginForm supabaseConfigured={false} />);
    expect(
      screen.getByText(/Entorno sin variables de Supabase configuradas/i),
    ).toBeInTheDocument();
  });
});
