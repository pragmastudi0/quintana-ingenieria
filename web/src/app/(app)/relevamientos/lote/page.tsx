import { redirect } from "next/navigation";

/** Dirección vieja (§7.3): la carga en lote ahora está dentro de «Nuevo relevamiento». */
export default function BatchUploadRedirect() {
  redirect("/relevamientos/nuevo?lote=1");
}
