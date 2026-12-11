import { PageHeader } from "@/components/ui/PageHeader";
import { HashVerifier } from "@/components/HashVerifier";

export const dynamic = "force-dynamic";

export default function VerificarPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Verificar un archivo" subtitle="Comprobá que un informe o una evidencia no se modificó desde que se emitió." />
        <HashVerifier />
    </div>
  );
}
