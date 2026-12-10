import { redirect } from "next/navigation";

/** Dirección vieja (§7.3): ahora es Administración › Modelos y licencias. */
export default function LicenciasRedirect() {
  redirect("/admin/modelos");
}
