import { PageHeader } from "@/components/ui/PageHeader";
import { Card, CardTitle } from "@/components/ui/Card";
import { PRODUCT_LIMITATIONS_TEXT } from "@/lib/domain";

export const metadata = { title: "Acerca de · Gestión vial" };

const LICENSES: Array<[string, string, string]> = [
  ["Inter (tipografía)", "SIL Open Font License 1.1", "The Inter Project Authors"],
  ["IBM Plex Mono (tipografía de km, coordenadas y huellas digitales)", "SIL Open Font License 1.1", "IBM Corp."],
  ["FFmpeg (extracción de fotogramas y video con kilometraje)", "GPL (compilación con libx264), usado como programa aparte", "FFmpeg developers"],
  ["RF-DETR (detector de deterioros)", "Apache 2.0", "Roboflow"],
  ["Datos de entrenamiento RDD2022", "CC BY-SA 4.0 (pesos en revisión de licencia)", "Arya et al."],
  ["MapLibre GL JS (mapas)", "BSD 3-Clause", "MapLibre contributors"],
  ["Mapa base OpenFreeMap / OpenStreetMap", "ODbL (datos © colaboradores de OpenStreetMap)", "OpenStreetMap contributors"],
  // lenguaje: técnico (autores de la licencia)
  ["Next.js y React", "MIT", "Vercel, Meta"],
  ["pdf-lib (informes en PDF)", "MIT", "Andrew Dillon"],
];

/** Única página con los límites técnicos de la plataforma (además del pie del informe). */
export default function AcercaPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Acerca de" subtitle="Qué hace la plataforma, qué no mide y con qué está hecha." />

      <Card>
        <CardTitle>Qué hace</CardTitle>
        <p className="mt-2 text-sm text-ink">
          Registra recorridos en video con su posición, detecta deterioros del pavimento (fisuras,
          baches, piel de cocodrilo) y estima el estado visual de la demarcación. Un ingeniero revisa
          cada detección y, con lo confirmado, se arman informes con huella digital verificable.
        </p>
      </Card>

      <Card>
        <CardTitle>Qué no mide</CardTitle>
        <p className="mt-2 text-sm text-ink">{PRODUCT_LIMITATIONS_TEXT}</p>
        <p className="mt-2 text-sm text-ink-muted">
          Las medidas de los deterioros son estimadas y solo aparecen cuando en la imagen se ven las
          dos líneas del carril. No se estima profundidad ni ancho de fisura. Este texto también va al
          pie de cada informe.
        </p>
      </Card>

      <Card>
        <CardTitle>Licencias de terceros</CardTitle>
        <div className="mt-3 overflow-x-auto">
          <table aria-label="Licencias de terceros" className="w-full text-left text-sm">
            <thead className="text-xs text-ink-muted uppercase">
              <tr>
                <th className="py-2 pr-4 font-semibold">Componente</th>
                <th className="py-2 pr-4 font-semibold">Licencia</th>
                <th className="py-2 font-semibold">Autores</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {LICENSES.map(([name, lic, who]) => (
                <tr key={name}>
                  <td className="py-2 pr-4 text-ink">{name}</td>
                  <td className="py-2 pr-4 text-ink">{lic}</td>
                  <td className="py-2 text-ink-muted">{who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
