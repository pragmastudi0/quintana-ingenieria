import Link from "next/link";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { NavIcon } from "@/components/shell/NavIcon";
import { SurveyList, type HomeSurvey } from "./SurveyList";

export function OperatorHome({ name, surveys }: { name: string; surveys: HomeSurvey[] }) {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Hola{name ? `, ${name}` : ""}</h1>
      <ButtonLink href="/relevamientos/nuevo" size="lg" className="w-full sm:w-auto">
        <NavIcon name="plus" />
        Nuevo relevamiento
      </ButtonLink>
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">Tus últimos relevamientos</h2>
          {surveys.length > 0 && (
            <Link href="/relevamientos" className="text-sm font-medium text-primary hover:underline">
              Ver todos →
            </Link>
          )}
        </div>
        {surveys.length === 0 ? (
          <EmptyState
            title="Todavía no cargaste recorridos"
            description="Elegís la ruta, subís el video y el GPX del teléfono, y la plataforma busca los deterioros."
            actionHref="/relevamientos/nuevo"
            actionLabel="Nuevo relevamiento"
          />
        ) : (
          <SurveyList surveys={surveys} label="Tus últimos relevamientos" />
        )}
      </section>
    </div>
  );
}
