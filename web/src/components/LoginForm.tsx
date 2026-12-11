"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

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
    <div className="w-full max-w-md rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-sm sm:p-8">
      <div className="mb-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-md)] bg-primary text-lg font-bold text-on-primary">
            Q
          </span>
          <p className="leading-tight">
            <span className="block font-semibold text-ink">Quintana</span>
            <span className="block text-sm text-ink-muted">Gestión vial</span>
          </p>
        </div>
        <h1 className="mt-6 text-2xl font-semibold text-ink">Ingresar</h1>
        <p className="mt-1 text-sm text-ink-muted">Con el correo y la contraseña que te dio tu empresa.</p>
      </div>

      {!supabaseConfigured && (
        <div className="mb-4 rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft p-3 text-xs text-danger">
          Entorno sin variables de Supabase configuradas. Revisá{" "}
          <code>.env.local</code> antes de iniciar sesión.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="email"
            className="block text-sm font-medium text-ink"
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
            className="mt-1 min-h-11 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-2 text-base sm:text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </div>

        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-ink"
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
            className="mt-1 min-h-11 w-full rounded-[var(--radius-md)] border border-line-strong bg-surface px-3 py-2 text-base sm:text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </div>

        {errorMessage && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage}
          </p>
        )}

        <button
          type="submit"
          disabled={isSubmitting}
          className="min-h-11 w-full rounded-[var(--radius-md)] bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary transition hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Ingresando..." : "Iniciar sesión"}
        </button>
      </form>
    </div>
  );
}
