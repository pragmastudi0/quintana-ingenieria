# Pendientes de configuración en la nube

Durante el desarrollo de la Etapa 1 trabajamos contra **Supabase local** (`supabase start` con Docker) y Next.js local. Cuando decidas publicar el prototipo en la nube, este documento concentra todo lo que hay que crear y configurar una sola vez.

## 1. Supabase Cloud (región `sa-east-1` – São Paulo)

- [ ] Crear proyecto nuevo en https://supabase.com/dashboard eligiendo región **South America (São Paulo) — `sa-east-1`**.
- [ ] Activar **Plan Pro (USD 25/mes)** para superar el límite de 50 MB por archivo del plan Free (100 GB de almacenamiento incluidos, 250 GB/mes de egreso, soporte TUS hasta 50 GB).
- [ ] En **Storage → Settings**, subir el **Global file size limit** de `50 MB` a **`10 GB`** (para cubrir videos 4K de ~4,5 GB).
- [ ] Vincular el repositorio local y aplicar **solo migraciones** (sin el seed local):
  ```zsh
  supabase login
  supabase link --project-ref <TU_PROJECT_REF>
  supabase db push
  ```
  > **Importante sobre `supabase/seed.sql`:** `seed.sql` contiene usuarios de prueba locales (`piloto@vial.local` y `comitente@vial.local` con rol `client_reader`) con contraseñas conocidas y **es solo para desarrollo local**. Por defecto `supabase db push` **NO** ejecuta archivos seed a menos que se agregue `--include-seed`. **Nunca** pases `--include-seed` al subir a Supabase Cloud (o dejá `[db.seed] enabled = false` / creá la organización definitiva manualmente desde SQL Editor como se indica abajo).
- [ ] En **Authentication → Users**, crear los usuarios reales de prueba (email y contraseña) y, si necesitás cuentas de solo lectura para comitentes, asignarles `role = 'client_reader'` en `public.organization_members` (y compartir cada informe vía `report_shares`).
- [ ] En **SQL Editor**, crear/actualizar la organización definitiva y vincular los usuarios reales en `public.organization_members` (sin ejecutar `supabase/seed.sql` en la nube).
- [ ] Guardar las credenciales (nunca commitearlas):
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` (solo para el worker)
  - `DATABASE_URL` (solo para el worker)

## 2. Vercel (`/web`)

- [ ] Importar el repositorio `pragmastudi0/quintana-ingenieria` en https://vercel.com.
- [ ] Configurar **Root Directory** = `web`.
- [ ] Configurar variables de entorno (Production y Preview):
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `NEXT_PUBLIC_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/liberty`
  *(Nunca configurar `SUPABASE_SERVICE_ROLE_KEY` como variable `NEXT_PUBLIC_*`).*
- [ ] En Supabase **Authentication → URL Configuration**, agregar la URL de Vercel en **Site URL** y **Redirect URLs**.
- [ ] Verificar `/api/health`, inicio de sesión `/login` → `/panel`, instalación PWA y subida TUS de prueba.

## 3. Modal GPU (recién al activar el detector real en Hito 1.4b)

- [ ] Crear cuenta en https://modal.com y configurar token (`modal setup`).
- [ ] Cargar secretos de Supabase (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`) en Modal Secrets.
- [ ] Desplegar el worker con GPU NVIDIA L4 (`USD 0,000222/s` ≈ `USD 0,80/h`, escala a cero).

## 4. Variables estrictamente locales (NUNCA configurar en la nube)

- [ ] **`SIMULATE_STEP_DELAY_SECONDS`**: es una variable **exclusivamente para pruebas locales** (p. ej. simular la caída o cancelación de un worker en vivo). Por defecto está apagada (`0`) y **NUNCA** debe configurarse en Modal, Docker de producción ni variables de entorno de la nube.
