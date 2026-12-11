import { PageHeader } from "@/components/ui/PageHeader";
import { HashVerifier } from "@/components/HashVerifier";
import { PRODUCT_LIMITATIONS_TEXT } from "@/lib/domain";

export const dynamic = "force-dynamic";

export default function VerificarPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Verificar un archivo" subtitle="Comprobá que un informe o una evidencia no se modificó desde que se emitió." />
        <HashVerifier />
        <p className="text-xs text-ink-muted">{PRODUCT_LIMITATIONS_TEXT}</p>
    </div>
  );
}
