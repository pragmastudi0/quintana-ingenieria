# Pendientes de Configuración en la Nube

Durante el desarrollo inicial todo corre en local contra **Supabase local** (Docker), **Next.js local** y el **worker en Docker CPU**. Este documento concentra todo lo que hay que crear, configurar y verificar al pasar a la nube.

---

## 1. Supabase Cloud (región `sa-east-1` – São Paulo)

- [ ] Crear proyecto nuevo en https://supabase.com/dashboard eligiendo región **South America (São Paulo) — `sa-east-1`**.
- [ ] Activar **Plan Pro** para superar el límite de `50 MB` por archivo del plan Free y disponer de soporte TUS para videos 4K.
- [ ] En **Storage → Settings**, subir el **Global file size limit** de `50 MB` a **`10 GB`** (para cubrir videos 4K de hasta ~4,5 GB / 10 min).
- [ ] Vincular el repositorio local y aplicar **únicamente migraciones** (sin el seed local):
  ```zsh
  supabase login
  supabase link --project-ref <TU_PROJECT_REF>
  supabase db push
  ```
- [ ] Verificar que quedaron creados los **5 buckets privados** (`public = false`) con sus políticas RLS:
  1. `survey-videos` (`10 GiB`)
  2. `survey-gps` (`50 MiB`)
  3. `survey-frames` (`50 MiB`)
  4. **`survey-derivatives`** (`10 GiB` — videos rotulados 1080p)
  5. **`survey-reports`** (`50 MiB` — informes PDF versionados)
- [ ] En **Authentication → Users** y **SQL Editor**, crear la organización definitiva, dar de alta los usuarios reales (roles `admin`, `validator`, `operator`) y, para comitentes externos, crear cuentas con rol **`client_reader`** en `public.organization_members` compartiendo cada informe vía `report_shares`.
- [ ] Guardar credenciales (nunca commitearlas):
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` (solo worker/servidor)
  - `DATABASE_URL` (solo worker/servidor)

> [!CAUTION]
> **Nunca ejecutar `supabase/seed.sql` en la nube:** contiene los usuarios de prueba locales **`piloto@vial.local`** (`admin`) y **`comitente@vial.local`** (`client_reader`) con contraseñas públicas. `supabase db push` NO corre seeds salvo que se agregue `--include-seed`: **jamás** pasar `--include-seed` contra Supabase Cloud.

---

## 2. Vercel (`/web`)

- [ ] Importar el repositorio `pragmastudi0/quintana-ingenieria` en https://vercel.com.
- [ ] Configurar **Root Directory** = `web`.
- [ ] Configurar variables de entorno (Production y Preview):
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `NEXT_PUBLIC_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/liberty`
  - `SUPABASE_SERVICE_ROLE_KEY` (variable de servidor, **sin** prefijo `NEXT_PUBLIC_`): la usa únicamente el route handler `/api/reports/[id]/pdf` para guardar el PDF emitido en `survey-reports` y llamar a `emit_report` (auditoría C-01). Sin ella, emitir informes responde error 500.
  *(Nunca configurar `SUPABASE_SERVICE_ROLE_KEY` ni `DATABASE_URL` como `NEXT_PUBLIC_*`).*
- [ ] En Supabase **Authentication → URL Configuration**, agregar la URL de Vercel en **Site URL** y **Redirect URLs**.
- [ ] Verificar `/api/health`, login `/login` → `/panel`, acceso restringido `client_reader`, portal público `/verificar`, instalación PWA y subida TUS reanudable.

---

## 3. Worker en Modal GPU (NVIDIA L4) / Producción

- [ ] Crear cuenta en https://modal.com y configurar token (`modal setup`).
- [ ] Desplegar el worker con GPU **NVIDIA L4** (escalado a cero) y almacenamiento/montaje de modelos ONNX.
- [ ] Cargar secretos de conexión y ejecución en Modal Secrets:
  - `SUPABASE_URL`
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `DATABASE_URL`
  - `WORKER_ID` (ej. `modal-l4-1`)
  - `WORKER_CACHE_DIR`
  - `POLL_INTERVAL_SECONDS` (`5`), `LEASE_SECONDS` (`60`), `HEARTBEAT_INTERVAL_SECONDS` (`15`), `SEGMENT_DURATION_SECONDS` (`120`), `BACKOFF_BASE_SECONDS` (`30`)
- [ ] Configurar modelos de detección y pintura:
  - **`MODEL_PATH`** y **`MODEL_METADATA_PATH`**: modelo ONNX de pavimento (RF-DETR). Verificar que el JSON tenga `"class_index_offset": 0` y tener presente que si `license_status` es `"internal_review"` el sistema bloqueará la emisión de informes finales hasta contar con modelo propio o aprobación legal/administrativa (`set_run_license_status`).
  - **`MODEL_PATH_PAINT`** y **`MODEL_METADATA_PATH_PAINT`**: opcionales para segmentador ONNX de pintura; si se dejan vacíos, el worker usa **`ClassicPaintSegmenter`** (método clásico HSV/Lab, real, sin simulación).
- [ ] Revisar y fijar umbrales configurables en producción según calibración de campo (valores por defecto en `worker/src/vial_worker/config.py`):
  - **Extracción, calidad y GPS:** `SAMPLE_DISTANCE_METERS` (`3.0`), `SAMPLE_INTERVAL_SECONDS_NO_GPS` (`1.0`), `STOPPED_SPEED_KMH` (`3.0`), `MAX_GPS_GAP_SECONDS` (`10.0`), `MIN_BLUR_VARIANCE` (`30.0`), `MIN_BRIGHTNESS_MEAN` (`22.0`), `MAX_BRIGHTNESS_MEAN` (`225.0`), `MAX_OVEREXPOSED_RATIO` (`0.35`), `VISUAL_STOPPED_MAD_THRESHOLD` (`2.0`), `JPEG_QUALITY` (`95`), `OFF_ROUTE_THRESHOLD_M` (`30.0`).
  - **Agrupamiento de detecciones:** `GROUP_MAX_DISTANCE_METERS` (`12.0`), `GROUP_MAX_FRAME_GAP` (`2`), `GROUP_MAX_TIME_GAP_MS` (`5000`).
  - **Segmentador clásico de pintura:** `PAINT_SEGMENT_LENGTH_M` (`100`), `PAINT_ROI_TOP_Y_RATIO` (`0.56`), `PAINT_ROI_BOTTOM_Y_RATIO` (`0.96`), `PAINT_ROI_TOP_WIDTH_RATIO` (`0.44`), `PAINT_ROI_BOTTOM_WIDTH_RATIO` (`0.92`), `PAINT_WHITE_DELTA_L` (`22.0`), `PAINT_WHITE_MAX_SAT` (`62`), `PAINT_YELLOW_MIN_B` (`146`), `PAINT_YELLOW_MIN_SAT` (`72`).
  - **Mojones de referencia y video rotulado:** `CHAINAGE_FACTOR_TOLERANCE` (`0.05`), `ROUTE_MILESTONE_DIFF_THRESHOLD_M` (`50.0`), `VIDEO_LABEL_CRF` (`22`), `VIDEO_LABEL_PRESET` (`veryfast`), `VIDEO_LABEL_MAX_WIDTH` (`1920`).

---

## 4. Exclusiones estrictamente locales (NUNCA en la nube)

- [ ] **`SIMULATE_STEP_DELAY_SECONDS`**: variable exclusiva para simular demoras o cancelaciones en pruebas locales. Debe permanecer en `0` y **NUNCA** configurarse en Modal, Docker de producción ni entornos de nube.
- [ ] **Usuarios de `supabase/seed.sql` (`piloto@vial.local` y `comitente@vial.local`):** estrictamente locales; nunca crearlos ni importarlos en Supabase Cloud.
