"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { PILOT_WARNING_BANNER } from "@/lib/domain";

interface LoginFormProps {
  supabaseConfigured: boolean;
}

export function LoginForm({ supabaseConfigured }: LoginFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!supabaseConfigured) {
      setErrorMessage(
        "Falta configurar NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY.",
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        setErrorMessage(
          "No se pudo iniciar sesión. Verificá tu email y contraseña.",
        );
        return;
      }

      router.push("/panel");
      router.refresh();
    } catch {
      setErrorMessage("Error de conexión al intentar iniciar sesión.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-[#D8D4CA] bg-white p-8 shadow-sm">
      <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
        {PILOT_WARNING_BANNER}
      </div>

      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
          Etapa 1 · Prototipo funcional
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-[#162328]">
          Inspección y Trazabilidad Vial
        </h1>
        <p className="mt-1 text-sm text-[#526066]">
          Ingresá con tu cuenta habilitada para acceder al relevamiento vial.
        </p>
      </div>

      {!supabaseConfigured && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          Entorno sin variables de Supabase configuradas. Revisá{" "}
          <code>.env.local</code> antes de iniciar sesión.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="email"
            className="block text-sm font-medium text-[#162328]"
          >
            Correo electrónico
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ingeniero@empresa.com"
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328] outline-none focus:border-[#0F3D4C] focus:ring-2 focus:ring-[#0F3D4C]/20"
          />
        </div>

        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-[#162328]"
          >
            Contraseña
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="mt-1 w-full rounded-lg border border-[#C9C4B8] px-3 py-2 text-sm text-[#162328] outline-none focus:border-[#0F3D4C] focus:ring-2 focus:ring-[#0F3D4C]/20"
          />
        </div>

        {errorMessage && (
          <p role="alert" className="text-sm text-red-700">
            {errorMessage}
          </p>
        )}

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-[#0F3D4C] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#0B2E39] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Ingresando..." : "Iniciar sesión"}
        </button>
      </form>
    </div>
  );
}
