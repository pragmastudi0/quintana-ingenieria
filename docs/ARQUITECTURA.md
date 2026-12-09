# Arquitectura — Plataforma de Inspección y Trazabilidad Vial

Este documento describe la arquitectura vigente del proyecto. Se mantiene actualizado al cierre de cada hito.

## 1. Estructura de monorepo

```text
/
├── web/          # Aplicación web Next.js (App Router + React + TypeScript + Tailwind + PWA)
├── worker/       # Worker independiente en Python dentro de Docker (FFmpeg, OpenCV, ONNX Runtime)
├── supabase/     # Configuración Supabase CLI, migraciones PostGIS + RLS y seeds
├── docs/         # Documentación viva (ARQUITECTURA.md, PROGRESO.md, informes)
└── .github/      # CI/CD (lint, typecheck, tests y build)
```

## 2. Stack tecnológico y límites por componente

- **Frontend (`/web`):** Next.js (App Router) + React + TypeScript, desplegado en **Vercel**, con **PWA** desde el inicio (`manifest.webmanifest` + Service Worker).
  - *Restricción de Vercel:* límite de cuerpo de request de 4,5 MB. El video **nunca** pasa por Vercel: el navegador lo sube directo a Supabase Storage mediante protocolo reanudable **TUS**.
- **Datos, Auth y Storage (`/supabase`):**
  - En desarrollo: **Supabase local** (`supabase start` con Docker), límite de archivo en `10GiB` para pruebas de subida TUS y usuario semilla local (`piloto@vial.local`).
  - En nube (ver [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md)): región **São Paulo (`sa-east-1`)** para minimizar latencia de carga desde Córdoba.
  - PostgreSQL + **PostGIS** (`EPSG:4326`), migraciones versionadas con Supabase CLI y tests de base de datos con **pgTAP** (`supabase test db`).
  - Autenticación por email/contraseña (Supabase Auth).
  - **Row Level Security (RLS)** habilitada en todas las tablas de negocio, aisladas por `org_id`.
- **Procesamiento pesado (`/worker`):** Python 3.12 en Docker (`FFmpeg`, `OpenCV`, `ONNX Runtime`).
  - Corre inicialmente en **CPU local**.
  - GPU bajo demanda elegida: **Modal (NVIDIA L4)**, que se activará recién cuando el detector real esté listo.
  - Usa `SUPABASE_SERVICE_ROLE_KEY` (nunca llega al navegador).
- **Mapas:** **MapLibre GL JS** con mapa base vectorial **OpenFreeMap** (uso comercial permitido y gratuito para Etapa 1). En etapas posteriores puede cambiarse por **Protomaps (PMTiles)** o capa satelital comercial cambiando la URL de estilo.

## 3. Reglas no negociables de producto e integridad

1. **IA propone, profesional valida:** Toda detección automática se guarda en `observations` (inmutable, solo inserción). La validación humana se guarda en tabla aparte (`observation_validations`, también append-only) con autor, fecha, decisión, clase/severidad corregida y nota técnica. La vista `observations_with_status` expone «Detectado por IA» o la última validación.
2. **Originales inmutables:** El worker calcula y registra el `sha256` de cada archivo en `survey_videos`. Triggers SQL impiden borrar o alterar originales o sus hashes; ningún proceso automático borra o modifica videos originales.
3. **Trazabilidad completa:** Cada observación referencia `video_id`, `frame_id`, `observed_at`, `model_name`, `model_version`, `confidence`, posición (`geom`) y estado de validación.
4. **Límites técnicos explícitos en la interfaz:** No se mide profundidad de baches, IRI ni retrorreflexión (EN 1436). El estado de la demarcación es un índice visual de desgaste.
5. **Aviso de piloto:** Mientras el modelo no esté validado con rutas argentinas, la UI muestra de forma visible *«Modelo en prueba – resultados no validados»*.

## 4. Ajustes específicos de Etapa 1

- **A. Cámara principal (iPhone), GPX prioritario y grabaciones divididas:**
  - **Cámara definida para Etapa 1:** **iPhone, app Cámara nativa, 4K 30 fps, HDR apagado, lente 1×**.
  - Como el video de iPhone solo guarda la ubicación inicial y no el recorrido continuo, la **fuente principal de GPS pasa a ser un archivo GPX** grabado en paralelo en el mismo teléfono; la telemetría **GPMF** (GoPro) queda como opción secundaria.
  - **Sincronización video ↔ GPX:** se alinea priorizando el tag **`com.apple.quicktime.creationdate`** (con zona horaria), con `creation_time` como respaldo, contra las marcas de tiempo UTC del GPX, más el ajuste manual de desfase en segundos (`surveys.gps_time_offset_seconds`) configurable desde el relevamiento. Si el video no trae fecha embebida (`recorded_at = null`), se alinea `t = 0` con el inicio del GPX (+ capítulos previos y desfase) con confianza espacial `C`. Si los rangos horarios no se solapan, se informa explícitamente *«El GPX no coincide con el horario del video»* junto con ambos rangos y el desfase sugerido antes de caer a 1 fotograma/s.
  - **Extracción VFR-safe y orientación real (Hito 1.3):** como el iPhone puede grabar con tasa de cuadros variable (VFR) y metadatos de rotación (*Display Matrix*), el worker consulta los timestamps reales (`pts_time`) con `ffprobe` (nunca `índice × fps`) y extrae con `ffmpeg` aplicando la rotación automática.
  - **Muestreo, filtros de calidad configurables y caché local:** el GPX se descarga **una sola vez por corrida** y se cachea junto al video. Muestrea 1 fotograma cada **3 m** con GPS (descartando velocidad `< 3 km/h`) interpolando linealmente entre los dos puntos más cercanos, o 1 fotograma cada **1 s** sin GPS (descartando detención por diferencia visual). Los umbrales de desenfoque y exposición son configurables por entorno o por relevamiento (`surveys.quality_config`). Los fotogramas extraídos se guardan en caché local (`is_uploaded_evidence = false`); al bucket privado `survey-frames` solo subirán los fotogramas con evidencia detectada (Hito 1.4+).
  - **Resumen de calidad y errores no recuperables:** cada corrida persiste `processing_runs.quality_summary` (% de cobertura GPS, corte más largo, desfase, advertencias de solapamiento, fotogramas por tramo y espacio en caché local / Storage). Los errores 400/404 de Storage se marcan inmediatamente como `error_no_recuperable` sin reintentar; los errores de conexión PostgreSQL usan espera exponencial (2 s… 60 s) sin inundar el log.
  - **Detección e interfaz única (Hito 1.4):** `Detector` expone `MockDetector` (determinista, `model_name='mock'`, `is_simulated=true`, rotulado «Resultado simulado – no es una detección real») y `OnnxDetector` (ONNX Runtime CPU, `MODEL_PATH` + JSON de metadatos con clases permitidas `D00/D10/D20/D40` sin `parche`). Si falta `MODEL_PATH`, hace fallback a `MockDetector` y avisa en la corrida. Las detecciones consecutivas de la misma clase dentro de 12 m / ventana temporal se agrupan en una única observación, subiendo a `survey-frames` solo su mejor fotograma y llevando la corrida a `revision_pendiente` tras limpiar toda la caché local.
  - **Resultados, mapa y validación (Hito 1.5):** `/relevamientos/[id]/resultados` renderiza el mapa **MapLibre GL JS** sobre tiles **OpenFreeMap** (`track_geom` + observaciones coloreadas por clase desde `observations_map_view`), filtros por clase/estado/confianza, lista ordenada por progresiva estimada, ficha con fotograma de evidencia firmado de `survey-frames` y caja SVG, validación profesional append-only vía `public.validate_observation` (que pasa la corrida a `finalizado` al validar el 100%) y exportación CSV/GeoJSON.
  - Para cámaras que dividen grabaciones largas en capítulos (ej. `GX01xxxx`, `GX02xxxx`…), `survey_videos` incluye `chapter_index`, `recording_group_id` y `time_offset_seconds` para unir archivos continuos en un único relevamiento, conservando el `sha256` propio de cada archivo.
  - `surveys` soporta `gps_source` (`gpx` | `gpmf` | `none`), `external_gps_path`, `gps_time_offset_seconds`, `quality_config` y `track_geom` unificado.
- **B. Aislamiento del `MockDetector`:**
  - Toda corrida del detector simulado usa `model_name = 'mock'`, que marca `is_simulated = true` y `license_status = 'simulated'`.
  - La interfaz muestra «Resultado simulado – no es una detección real» y nunca mezcla resultados simulados con reales en el mapa ni en la bandeja de validación.
- **C. Licencias y estrategia inicial de modelos (Hito 1.4):**
  - Prohibido Ultralytics YOLO o librerías AGPL / no comerciales sin aprobación expresa.
  - Opción preferida: **RF-DETR (Apache 2.0)** exportado a ONNX.
  - Dado que los pesos públicos genéricos de RF-DETR no detectan deterioros viales, la Etapa 1 entrenará RF-DETR sobre **RDD2022 (CC BY-SA 4.0)** exclusivamente para evaluación interna (`license_status = 'internal_review'`, rotulado en UI como «interno – licencia en revisión», sin redistribuir pesos) mientras se resuelve la consulta legal.
  - Como RDD2022 casi no contiene anotaciones de **parches**, la clase `parche` queda excluida del primer modelo automático, pero existe en `indicator_classes` para reclasificación manual durante la validación y armado de dataset propio de Córdoba mediante exportación de fotogramas.
- **D. Egreso de datos en Supabase Pro y caché local:**
  - **Espacio estimado para un video de 10 minutos:** a 60 km/h (~10 km recorridos), el muestreo cada 3 m produce **~3.333 fotogramas**. Guardados en caché local como JPEG completos (`q=95`), ocupan aproximadamente **1,0–1,3 GB en 1080p** (~300–400 KB/fotograma) o **3,3–6,0 GB en 4K** (~1,0–1,8 MB/fotograma) solo durante el procesamiento y se limpian al cerrar la corrida. Al bucket `survey-frames` únicamente suben los fotogramas vinculados a una observación agrupada (p. ej. 40–150 evidencias ≈ **15–250 MB**, dependiendo de la resolución y la cantidad de deterioros).
  - El worker descarga por streaming (sin cargar el archivo completo en memoria), calcula el `sha256` al vuelo y cachea el archivo en `WORKER_CACHE_DIR/{sha256}.video` para que los pasos sucesivos por tramo no vuelvan a descargarlo. Al finalizar la corrida o cancelar, limpia tanto el archivo cacheado como los temporales `.part`.
- **E. Progresivas estimadas:**
  - En Etapa 1 (sin ejes oficiales DNV/Vialidad ni calibración por mojones), toda progresiva calculada lleva `chainage_is_estimated = true` y `position_confidence` en `B`, `C` o `none` (nunca `A`).
- **F. Diseño por tramos de tiempo y red Docker local (Hito 1.2):**
  - Al validar un video (`validate_video`), el worker divide su duración en tramos de **2 minutos** (`120 s`) y genera trabajos independientes por tramo (`extract_frames` → `detect_defects`), con clave única de idempotencia por `(run_id, job_type, segment_index)`. Cada tramo se reintenta por separado hasta 3 veces con espera exponencial; así la Etapa 4 podrá escalar tramos en paralelo sin rediseñar la cola ni el esquema.
  - **Red Docker ↔ Supabase local:** los contenedores locales de Supabase exponen API (`54521`) y Postgres (`54522`) en el host. En `worker/docker-compose.yml` se configura `extra_hosts: ["host.docker.internal:host-gateway"]` y el worker se conecta a `http://host.docker.internal:54521` y `postgresql://postgres:postgres@host.docker.internal:54522/postgres`.

## 5. Esquema de base de datos (PostgreSQL + PostGIS)

Migraciones en [supabase/migrations/](../supabase/migrations/):

- Inicial: [20261208213000_initial_schema.sql](../supabase/migrations/20261208213000_initial_schema.sql)
- Hito 1.1 (Storage + desfase GPX + hardening RLS + RPC cola inicial): [20261208220000_hito_1_1_storage_gps_and_rls_hardening.sql](../supabase/migrations/20261208220000_hito_1_1_storage_gps_and_rls_hardening.sql)
- Hito 1.2 (cola por tramos, `claim_next_job`, leases, reintentos, cancelación y reprocesamiento): [20261208231500_hito_1_2_queue_and_segments.sql](../supabase/migrations/20261208231500_hito_1_2_queue_and_segments.sql)
- Hito 1.3 (estados `paso_no_implementado`/`not_implemented`, `recorded_at`/`rotation_degrees`/`is_vfr`, `quality_summary`, bucket privado `survey-frames`): [20261209003000_hito_1_3_frames_gps_and_stub_status.sql](../supabase/migrations/20261209003000_hito_1_3_frames_gps_and_stub_status.sql)
- Ajustes Hito 1.3 (`error_no_recuperable`, retiro de NMEA, `quality_config`, `file_size_bytes`/`is_uploaded_evidence`): [20261209013000_hito_1_3_fixes_local_cache_and_non_recoverable.sql](../supabase/migrations/20261209013000_hito_1_3_fixes_local_cache_and_non_recoverable.sql)
- Hito 1.5 (`observations_map_view`, `get_survey_track_geojson`, `validate_observation`): [20261209030000_hito_1_5_results_map_and_validation.sql](../supabase/migrations/20261209030000_hito_1_5_results_map_and_validation.sql)
- Hito 2.1 (`route_milestones`, `project_point_on_route` LRS con mojones B/C y detección de sentido/fuera de ruta): [20261209040000_hito_2_1_routes_milestones_lrs.sql](../supabase/migrations/20261209040000_hito_2_1_routes_milestones_lrs.sql)
- Hito 2.2 (`marking_works`, `survey_marking_works`, triggers de vinculación automática y vista `marking_works_status_view`): [20261209050000_hito_2_2_marking_works_and_warranties.sql](../supabase/migrations/20261209050000_hito_2_2_marking_works_and_warranties.sql)
- Hito 2.3 (`frame_paint_metrics` con máscaras comprimidas zlib, `paint_segment_aggregates` por tramos de 100 m): [20261209060000_hito_2_3_paint_segmentation.sql](../supabase/migrations/20261209060000_hito_2_3_paint_segmentation.sql)
- Hito 2.4 (`get_route_timeline_data`, `find_nearest_frame_for_chainage`, perfil lineal y comparador antes/después): [20261209070000_hito_2_4_timeline_and_comparison.sql](../supabase/migrations/20261209070000_hito_2_4_timeline_and_comparison.sql)
- Hito 2.5 (`dataset_versions`, `dataset_items`, `model_evaluations` append-only y pipeline COCO/métricas): [20261209080000_hito_2_5_dataset_tools.sql](../supabase/migrations/20261209080000_hito_2_5_dataset_tools.sql)
- Hito 2.6 (`reports`, `report_shares`, `survey-reports`, aislamiento `client_reader` y `verify_evidence_hash` pública): [20261209090000_hito_2_6_defensible_reports.sql](../supabase/migrations/20261209090000_hito_2_6_defensible_reports.sql)
- Privacidad `/verificar` + bloqueo `internal_review`: [20261209100000_det_real_verify_privacy_and_internal_review.sql](../supabase/migrations/20261209100000_det_real_verify_privacy_and_internal_review.sql) (`verify_evidence_hash` pública sin ubicaciones/organización/contenido y `set_run_license_status` admin-only).
- Progresivas por mojones de referencia y videos rotulados: [20261209110000_reference_milestones_and_derivatives.sql](../supabase/migrations/20261209110000_reference_milestones_and_derivatives.sql) (`survey_chainage_calibrations`, `survey_reference_milestones`, `frame_chainage_versions`, `video_derivatives`, bucket privado `survey-derivatives` y RPC `save_survey_chainage_calibration`).

Calibración por mojones de referencia y video rotulado 1080p:

- **1 o 2 mojones:** con 1 mojón usa `km(t) = km_ref + s · (d(t) − d_ref)` (`f = 1`, confianza `C`). Con 2 mojones calcula `f = |kmB − kmA| / |dB − dA|` y otorga confianza `B` entre A y B (y `C` si es extrapolado o si la sincronización horaria video↔GPX es supuesta por falta de `creation_time`). Al cambiar mojones (`save_survey_chainage_calibration`) se crea una versión inmutable (`v2`, `v3`…) y un trabajo `recalculate_chainage` que actualiza `frame_chainage_versions` y `observations_map_view` sin mutar `observations`.
- **Copia derivada 1080p en una sola pasada FFmpeg:** junto con `extract_frames`, `validate_video` encola `render_labeled_video`, que genera una única copia MP4 H.264 1080p (`CRF 22` configurable) con subtítulos ASS proporcionales (`km XX+XXX`, aviso superior derecho `KM XX` al cruzar cada km entero, pie fijo con los 16 caracteres del SHA-256 original o `Sin posición GPS`). El original en `survey-videos` permanece inmutable.
- **Carga en lote (`/relevamientos/lote`):** empareja automáticamente múltiples videos MP4/MOV y archivos GPX por solapamiento horario (leyendo `com.apple.quicktime.creationdate` / átomo `mvhd`) o por orden alfabético, permitiendo edición manual y mojones por cada par antes de encolar.

Pipeline de pintura por defecto:

- `ClassicPaintSegmenter` (`classic_color_threshold` v1.0.0) usa ROI trapezoidal configurable + CLAHE/Top-Hat horizontal-vertical + umbrales adaptativos HSV/Lab para blanco y amarillo + morfología + separación `borde`/`eje`/`otras`, rotulado siempre como *«Método clásico (umbral de color) – estimación visual»* (sin IA; `MockPaintSegmenter` queda solo para pruebas unitarias).

Detector ONNX de pavimento (Etapa 1 / 2):

- `OnnxDetector` soporta tanto el formato legacy `[1, N, 6]` como la exportación estándar de **RF-DETR** (2 salidas: `dets` `[1, Q, 4]` `cxcywh` normalizado + `labels` `[1, Q, C]` logits con `sigmoid` y normalización ImageNet). Los modelos entrenados con RDD2022 (`CC BY-SA 4.0`) se cargan con `license_status = 'internal_review'` y bloquean `emit_report` hasta aprobación administrativa.

Tablas principales:

- `organizations`, `organization_members` (aislamiento multi-tenant y roles; helper `public.user_org_ids()`).
- `routes` (catálogo de rutas y futura geometría `axis_geom`).
- `surveys` (relevamiento: ruta, progresiva desde/hasta, sentido, fecha, cámara, fuente GPS y track unificado).
- `survey_videos` (archivos por capítulo con `sha256` inmutable, metadatos `ffprobe` y `track_geom`).
- `indicator_classes` (catálogo extensible de indicadores: fisuras, baches, parches, demarcación).
- `processing_runs` (corrida por versión de pipeline/modelo, idempotencia, `is_simulated`, `license_status`, métricas de tiempo y conteos).
- `processing_jobs` (cola transaccional en PostgreSQL con `FOR UPDATE SKIP LOCKED`, *lease* y backoff exponencial hasta 3 intentos).
- `processing_events` (historial append-only de transiciones de estado).
- `video_frames` (fotogramas muestreados cada 3 m o 1 s, calidad, `geom Point(4326)` y progresiva estimada).
- `observations` (detecciones inmutables de IA vinculadas a video, fotograma, modelo y versión).
- `observation_validations` (decisiones profesionales append-only) + vista `observations_with_status` (`security_invoker = true`).
