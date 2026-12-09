# Pendientes de configuración en la nube

Durante el desarrollo de la Etapa 1 trabajamos contra **Supabase local** (`supabase start` con Docker) y Next.js local. Cuando decidas publicar el prototipo en la nube, este documento concentra todo lo que hay que crear y configurar una sola vez.

## 1. Supabase Cloud (región `sa-east-1` – São Paulo)

- [ ] Crear proyecto nuevo en https://supabase.com/dashboard eligiendo región **South America (São Paulo) — `sa-east-1`**.
- [ ] Activar **Plan Pro (USD 25/mes)** para superar el límite de 50 MB por archivo del plan Free (100 GB de almacenamiento incluidos, 250 GB/mes de egreso, soporte TUS hasta 50 GB).
- [ ] En **Storage → Settings**, subir el **Global file size limit** de `50 MB` a **`10 GB`** (para cubrir videos 4K de ~4,5 GB).
- [ ] Vincular el repositorio local y aplicar migraciones:
  ```zsh
  supabase login
  supabase link --project-ref <TU_PROJECT_REF>
  supabase db push
  ```
- [ ] En **Authentication → Users**, crear los usuarios reales de prueba (email y contraseña).
- [ ] En **SQL Editor**, actualizar el nombre definitivo de la organización si corresponde y vincular los usuarios reales en `public.organization_members` (ver `supabase/seed.sql` como referencia, sin sembrar la contraseña local de desarrollo en producción).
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
