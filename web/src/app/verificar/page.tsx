import Link from "next/link";
import { HashVerifier } from "@/components/HashVerifier";
import { PRODUCT_LIMITATIONS_TEXT } from "@/lib/domain";

export const dynamic = "force-dynamic";

export default function VerificarPage() {
  return (
    <div className="min-h-screen bg-[#F8F7F4]">
      <header className="border-b border-[#E3DFD6] bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0F3D4C]">
              Portal público de integridad
            </p>
            <h1 className="text-xl font-semibold text-[#162328]">
              Verificar autenticidad de evidencia
            </h1>
          </div>
          <Link
            href="/panel"
            className="rounded-lg border border-[#C9C4B8] px-3 py-1.5 text-xs font-medium text-[#162328] hover:bg-[#F1EFE9]"
          >
            Ir al panel
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-8">
        <HashVerifier />
        <p className="text-xs text-[#526066]">{PRODUCT_LIMITATIONS_TEXT}</p>
      </main>
    </div>
  );
}
