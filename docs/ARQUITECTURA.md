# Arquitectura — Plataforma de Inspección y Trazabilidad Vial

Este documento describe la arquitectura vigente del sistema tal como opera hoy.

---

## 1. Estructura de monorepo

```text
/
├── web/          # Aplicación web Next.js (App Router + React + TypeScript + Tailwind + PWA + MapLibre + pdf-lib)
├── worker/       # Worker independiente en Python (3.12 en Docker; en local `uv` acepta ≥ 3.12) con FFmpeg, OpenCV y ONNX Runtime
├── supabase/     # Configuración Supabase CLI, migraciones PostgreSQL + PostGIS + RLS, tests pgTAP y seed local
├── training/     # Notebook de entrenamiento RF-DETR en Google Colab
├── scripts/      # Runners locales (dev-local.sh, run-worker-docker.sh), preparación RDD2022, evaluación y E2E
├── docs/         # Documentación viva del proyecto
└── .github/      # CI/CD (lint, typecheck, tests web/worker y pgTAP)
```

---

## 2. Stack tecnológico y límites por componente

- **Frontend (`/web`):** Next.js (App Router) + React + TypeScript + Tailwind, preparado para Vercel, con **PWA** (`manifest.webmanifest` + Service Worker).
  - *Restricción de Vercel:* límite de cuerpo de request de `4,5 MB`. El video **nunca** pasa por Vercel: el navegador lo sube directo a Supabase Storage mediante protocolo reanudable **TUS** en fragmentos de `6 MiB`.
- **Datos, Auth y Storage (`/supabase`):**
  - En desarrollo: **Supabase local** (`supabase start` con Docker: API/Storage `54521`, PostgreSQL `54522`, Studio `54523`), límite global de archivo `10 GiB` y usuarios semilla locales (`piloto@vial.local` y `comitente@vial.local`).
  - En nube (ver [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md)): región **São Paulo (`sa-east-1`)** para minimizar latencia de subida desde Córdoba.
  - PostgreSQL + **PostGIS** (`EPSG:4326`), migraciones versionadas y tests de base de datos con **pgTAP** (`supabase test db`, `204/204` PASS).
  - Autenticación por email/contraseña (Supabase Auth) y **Row Level Security (RLS)** en todas las tablas de negocio, aisladas por `org_id`.
- **Procesamiento pesado (`/worker`):** Python 3.12 en Docker (`python:3.12-slim`, con `FFmpeg`, `OpenCV` y `ONNX Runtime`). En local, `pyproject.toml` pide `>=3.12` y la compuerta corre con el Python que tenga `uv` (hoy 3.14). FFmpeg de Debian es GPL: ver `DECISIONES.md`.
  - Corre actualmente en **CPU local** (`host.docker.internal:54521` / `54522` mediante `extra_hosts: ["host.docker.internal:host-gateway"]`).
  - GPU bajo demanda elegida para nube: **Modal (NVIDIA L4)** con escalado a cero.
  - Utiliza `SUPABASE_SERVICE_ROLE_KEY` y `DATABASE_URL` (nunca llegan al navegador).
- **Mapas y PDF:** **MapLibre GL JS v6** (con `workerUrl` configurado localmente) sobre mapa base vectorial **OpenFreeMap** (gratuito para uso comercial, configurable por `NEXT_PUBLIC_MAP_STYLE_URL`). Informes PDF generados con **`pdf-lib`**.

---

## 3. Reglas no negociables de producto, integridad y privacidad

1. **IA propone, profesional valida:** Toda detección automática se guarda en `observations` (inmutable, solo inserción). La validación humana (`Confirmar`, `Corregir`, `Rechazar`) se guarda en tabla aparte (`observation_validations`, también append-only) con autor, fecha, decisión, clase/severidad corregida y nota técnica. La vista `observations_with_status` expone «Detectado por IA» o la última validación.
2. **Originales inmutables:** El worker calcula y registra el `SHA-256` de cada video en `survey_videos` (solo service_role puede escribir `sha256` y los metadatos del análisis). Un trigger impide borrar la fila del original, cambiar su ruta, nombre o tamaño, reescribir el `sha256` una vez registrado y mover un video ya subido a otro relevamiento, organización o capítulo. En Storage no hay política de UPDATE ni de DELETE para usuarios: un original subido no se puede sobrescribir ni borrar desde la web (los PDF emitidos los escribe solo el servidor con service_role). Límites: service_role (worker y servidor) puede borrar objetos de Storage, y un superusuario de la base puede desactivar los triggers.
3. **Trazabilidad completa:** Cada observación referencia `video_id`, `frame_id`, `observed_at`, `model_name`, `model_version`, `confidence`, posición (`geom`) y estado de validación. Al recalibrar mojones se versiona `frame_chainage_versions` sin mutar `observations`.
4. **Límites técnicos explícitos:** La interfaz y cada informe PDF declaran que el sistema **no mide profundidad de baches, IRI ni retrorreflexión reglamentaria (EN 1436)**; el estado de la demarcación es una estimación visual.
5. **Aviso de piloto y aislamiento de simulaciones:** La UI muestra *«Modelo en prueba – resultados no validados»*. Las corridas del `MockDetector` (`model_name = 'mock'`) se marcan con `is_simulated = true` y `license_status = 'simulated'`, llevan banner propio y nunca se mezclan con detecciones reales.
6. **Bloqueo legal (`internal_review`) y privacidad:** Los modelos entrenados con RDD2022 (`CC BY-SA 4.0`) se cargan con `license_status = 'internal_review'` y bloquean `emit_report` (junto con las corridas simuladas) hasta aprobación administrativa (`set_run_license_status`). El rol `client_reader` únicamente ve informes compartidos vía `report_shares`, y la verificación pública `/verificar` (`verify_evidence_hash`) confirma existencia, tipo y fecha sin exponer coordenadas, rutas, organización ni contenido.

---

## 4. Captura, cola y flujo completo del procesamiento

### 4.1 Estándar de captura e ingesta
- **Cámara principal:** iPhone, app Cámara nativa, 4K a 30 fps, HDR apagado, lente 1× (ver [PROTOCOLO_CAPTURA.md](PROTOCOLO_CAPTURA.md)).
- **Fuentes de GPS (`surveys.gps_source`):** únicamente **`gpx`** (principal, grabado en paralelo), **`gpmf`** (secundario GoPro) o **`none`**.
- **Carga individual y en lote:** desde `/relevamientos/[id]` (TUS + GPX + Paso 2c mojones) o desde `/relevamientos/lote` (emparejamiento automático de múltiples MP4/MOV y GPX por horario de grabación o por orden de nombre, con sentido compartido y mojones A/B opcionales).
- **Cola transaccional:** `validate_video` divide el video en tramos independientes de **2 minutos** (`120 s`) con clave de idempotencia `(run_id, job_type, segment_index)` y los encola en `processing_jobs` (`FOR UPDATE SKIP LOCKED`, leases con heartbeat y hasta 3 reintentos). Los pasos no implementados usan `mark_job_not_implemented` (`paso_no_implementado`), errores 400/404 de Storage van directo a `error_no_recuperable` y caídas de PostgreSQL reintentan con backoff de 2 s a 60 s.

### 4.2 Flujo completo de punta a punta

```text
Validación (validate_video)
  └─ Descarga streaming + SHA-256 + caché local WORKER_CACHE_DIR/{sha256}.video
  └─ ffprobe (duración, VFR pts_time, rotación, com.apple.quicktime.creationdate)
  └─ División en tramos de 2 min → encola render_labeled_video + extract_frames[0..N]
        │
        ├──▶ Video rotulado (render_labeled_video) [en paralelo]
        │      └─ Resuelve calibración activa por mojones + GPX
        │      └─ Una pasada FFmpeg MP4 H.264 1080p (CRF 22) + subtítulos ASS
        │      └─ Sube a bucket survey-derivatives y registra video_derivatives
        │
        └──▶ Por cada tramo de 2 min:
               Progresiva por mojones (_resolve_active_calibration)
                 └─ Alinea video ↔ GPX (+ capítulos previos + gps_time_offset_seconds)
                 └─ Calcula factor f (1 o 2 mojones), confianza B/C y advertencias
                 └─ Proyecta sobre eje de ruta PostGIS (project_point_on_route, umbral 30 m)
                      │
                      ▼
               Fotogramas (extract_frames)
                 └─ Muestreo 1 frame cada 3 m (vel ≥ 3 km/h) o 1 s sin GPS (filtro detenido)
                 └─ Filtros configurables de desenfoque y exposición (quality_config)
                 └─ Guarda fotogramas en caché local + metadata en video_frames y frame_chainage_versions
                 └─ Encola detect_defects[seg_idx]
                      │
                      ▼
               Detección + Pintura + Agrupamiento + Ubicación (detect_defects)
                 ├─ Pavimento: OnnxDetector (RF-DETR ONNX), fijo por corrida (sin caída al simulado)
                 ├─ Pintura: ClassicPaintSegmenter por defecto (o OnnxPaintSegmenter si MODEL_PATH_PAINT)
                 │    └─ Persiste máscaras zlib y porcentajes en frame_paint_metrics
                 ├─ Agrupamiento: une detecciones consecutivas (≤ 12 m / ≤ 2 frames / ≤ 5.000 ms)
                 ├─ Evidencia selectiva: sube solo mejores fotogramas a survey-frames e inserta observations
                 └─ Al cerrar el último tramo (sin contar render_labeled_video):
                      └─ Agrega pintura en tramos de 100 m (paint_segment_aggregates)
                      └─ Vincula garantías (marking_works) y actualiza calidad/resumen
                      └─ Limpia caché local y pasa corrida a revision_pendiente → finalizado (al 100% validado)

Recalibración posterior (recalculate_chainage)
  └─ Al guardar nuevos mojones en Paso 2c crea versión v2/v3... en survey_chainage_calibrations
  └─ Recalcula frame_chainage_versions y vista observations_map_view sin mutar observations
```

### 4.3 Egreso y caché local
El GPX y el video se descargan una única vez por corrida al caché local del worker. Para 10 min a 60 km/h (~3.333 fotogramas cada 3 m), los JPEG temporales (`~1,0–1,3 GB` en 1080p o `~3,3–6,0 GB` en 4K) permanecen en disco local durante la corrida y se eliminan al finalizar o cancelar; al bucket `survey-frames` solo suben las evidencias agrupadas (`~15–250 MB`).

---

## 5. Modelos de detección de pavimento y pintura vigentes

### 5.1 Detector de pavimento (`OnnxDetector` / `MockDetector`)
- **Modelo real preferido:** **RF-DETR** (Apache 2.0) exportado a ONNX (`MODEL_PATH` + `MODEL_METADATA_PATH`). Prohibido Ultralytics YOLO o librerías AGPL sin aprobación expresa.
- **Formato RF-DETR soportado:** 2 salidas (`dets` `[1, Q, 4]` en `cxcywh` normalizado + `labels` `[1, Q, C]` logits con `sigmoid` y normalización ImageNet), además de compatibilidad con formato legacy `[1, N, 6]`.
- **Mapeo de clases (`class_index_offset = 0`):** el primer modelo (`rfdetr-small-rdd2022`, `0.1.0-rdd2022`) predice las 4 clases de RDD2022 (`D00` fisura longitudinal, `D10` fisura transversal, `D20` piel de cocodrilo, `D40` bache) directamente desde el índice `0` (`class_index_offset = 0`). La clase `parche` queda fuera del primer detector automático por escasez de etiquetas en RDD2022, pero está disponible en `indicator_classes` para reclasificación humana y armado de dataset propio de Córdoba.
- **Estado legal:** marcado con `license_status = 'internal_review'` hasta resolución legal de RDD2022 (`CC BY-SA 4.0`). El detector queda fijo por corrida: si falta `MODEL_PATH` o el nombre/versión de sus metadatos no coincide con `processing_runs.model_name/model_version`, el trabajo falla como error no recuperable y nunca cae a `MockDetector` (auditoría M-13). `MockDetector` solo corre en corridas creadas explícitamente con modelo `mock`.

### 5.2 Segmentador de pintura (`ClassicPaintSegmenter` por defecto)
- **`ClassicPaintSegmenter` (`classic_color_threshold` v1.0.0):** activo por defecto en `detect_defects` (`is_simulated = false`, `license_status = 'verified'`). Aplica ROI trapezoidal configurable, mejora de contraste CLAHE/Top-Hat horizontal-vertical, umbrales adaptativos en espacios **HSV y Lab** para pintura blanca y amarilla, morfología y separación en `borde`, `eje` y `otras`.
- Siempre se rotula como *«Método clásico (umbral de color) – estimación visual»*.
- Si se configuran `MODEL_PATH_PAINT` y `MODEL_METADATA_PATH_PAINT`, el worker puede usar `OnnxPaintSegmenter`; `MockPaintSegmenter` queda solo para pruebas unitarias.

---

## 6. Esquema de base de datos (PostgreSQL + PostGIS)

### 6.1 Migraciones aplicadas
Todas en [`supabase/migrations/`](../supabase/migrations/):

1. [`20261208213000_initial_schema.sql`](../supabase/migrations/20261208213000_initial_schema.sql) — Esquema base PostGIS, RLS, inmutabilidad de originales y append-only.
2. [`20261208220000_hito_1_1_storage_gps_and_rls_hardening.sql`](../supabase/migrations/20261208220000_hito_1_1_storage_gps_and_rls_hardening.sql) — Buckets `survey-videos` / `survey-gps`, desfase GPX y hardening RLS.
3. [`20261208231500_hito_1_2_queue_and_segments.sql`](../supabase/migrations/20261208231500_hito_1_2_queue_and_segments.sql) — Cola por tramos, `claim_next_job`, leases, reintentos, cancelación y reprocesamiento.
4. [`20261209003000_hito_1_3_frames_gps_and_stub_status.sql`](../supabase/migrations/20261209003000_hito_1_3_frames_gps_and_stub_status.sql) — Bucket `survey-frames`, metadatos VFR/rotación, `quality_summary` y `paso_no_implementado`.
5. [`20261209013000_hito_1_3_fixes_local_cache_and_non_recoverable.sql`](../supabase/migrations/20261209013000_hito_1_3_fixes_local_cache_and_non_recoverable.sql) — Retiro de NMEA, `quality_config`, caché local y `error_no_recuperable`.
6. [`20261209030000_hito_1_5_results_map_and_validation.sql`](../supabase/migrations/20261209030000_hito_1_5_results_map_and_validation.sql) — Vistas de mapa y validación profesional (`validate_observation`).
7. [`20261209040000_hito_2_1_routes_milestones_lrs.sql`](../supabase/migrations/20261209040000_hito_2_1_routes_milestones_lrs.sql) — `route_milestones`, ejes de ruta y proyección LRS `project_point_on_route`.
8. [`20261209050000_hito_2_2_marking_works_and_warranties.sql`](../supabase/migrations/20261209050000_hito_2_2_marking_works_and_warranties.sql) — Trabajos de demarcación, garantías y vinculación automática.
9. [`20261209060000_hito_2_3_paint_segmentation.sql`](../supabase/migrations/20261209060000_hito_2_3_paint_segmentation.sql) — Métricas de pintura por fotograma y agregados cada 100 m.
10. [`20261209070000_hito_2_4_timeline_and_comparison.sql`](../supabase/migrations/20261209070000_hito_2_4_timeline_and_comparison.sql) — Línea de tiempo `100 m × fechas` y búsqueda de fotograma cercano.
11. [`20261209080000_hito_2_5_dataset_tools.sql`](../supabase/migrations/20261209080000_hito_2_5_dataset_tools.sql) — Versiones de dataset COCO, ítems y evaluaciones de modelos.
12. [`20261209090000_hito_2_6_defensible_reports.sql`](../supabase/migrations/20261209090000_hito_2_6_defensible_reports.sql) — Informes PDF, `survey-reports`, rol `client_reader` y `verify_evidence_hash`.
13. [`20261209100000_det_real_verify_privacy_and_internal_review.sql`](../supabase/migrations/20261209100000_det_real_verify_privacy_and_internal_review.sql) — Privacidad estricta de `/verificar`, bloqueo `internal_review` y `set_run_license_status`.
14. [`20261209110000_reference_milestones_and_derivatives.sql`](../supabase/migrations/20261209110000_reference_milestones_and_derivatives.sql) — Calibración por mojones de referencia, `frame_chainage_versions`, `video_derivatives` y `survey-derivatives`.

### 6.2 Tablas y vistas principales (27 tablas y 3 vistas)

| Dominio | Tablas | Propósito |
| --- | --- | --- |
| **Multi-tenant y catálogo** | `organizations`, `organization_members`, `indicator_classes` | Aislamiento por organización, roles (`admin`, `validator`, `operator`, `viewer`, `client_reader`) y catálogo extensible de 6 clases. |
| **Rutas y referencia lineal** | `routes`, `route_milestones` | Catálogo de rutas, geometría de eje `axis_geom` (GeoJSON/KML/GPX) y mojones conocidos sobre la ruta. |
| **Relevamientos, videos y calibración** | `surveys`, `survey_videos`, `survey_chainage_calibrations`, `survey_reference_milestones`, `video_derivatives` | Relevamientos, capítulos originales inmutables (`sha256`), calibraciones versionadas (`v1`, `v2`…), mojones A/B con captura y copias rotuladas 1080p. |
| **Cola y fotogramas** | `processing_runs`, `processing_jobs`, `processing_events`, `video_frames`, `frame_chainage_versions`, `frame_detections` | Corridas, cola transaccional por tramos, log de eventos (incluye los cambios de licencia con quién, cuándo y por qué), fotogramas extraídos, historial versionado de progresivas por fotograma y detecciones crudas por fotograma que se agrupan al cerrar la corrida. |
| **Detecciones y validaciones** | `observations`, `observation_validations` | Detecciones automáticas inmutables y validaciones profesionales append-only. |
| **Pintura** | `frame_paint_metrics`, `paint_segment_aggregates` | Métricas de continuidad visual por fotograma (máscaras comprimidas `zlib`) y agregación en tramos de 100 m. |
| **Demarcación y garantías** | `marking_works`, `survey_marking_works` | Obras de pintura, fechas de garantía y vinculación automática con relevamientos coincidentes. |
| **Datasets y evaluaciones** | `dataset_versions`, `dataset_items`, `model_evaluations` | Versiones de datasets COCO con split por tramo sin fuga y registro histórico de métricas (`mAP`, precisión, recall, IoU). |
| **Informes defendibles** | `reports`, `report_shares` | Informes PDF versionados (borradores y emitidos inmutables con `SHA-256`) y compartición con lectores del comitente. |

**Vistas SQL (`security_invoker = true`):**
- `observations_with_status`: combina cada observación con su última validación humana.
- `observations_map_view`: expone observaciones con su progresiva vigente (incluyendo versiones de `frame_chainage_versions`) para mapa, reproductor y exportación.
- `marking_works_status_view`: estado calculado de vigencia de garantías (`Vigente`, `Por vencer`, `Vencida`) y cobertura de relevamientos.

---

## 7. Buckets de Supabase Storage

Todos los buckets son **privados** (`public = false`) y están protegidos por políticas RLS por `org_id` / `report_shares`:

| Bucket | Límite por archivo | Tipos MIME permitidos | Qué guarda |
| --- | --- | --- | --- |
| **`survey-videos`** | `10 GiB` | `video/mp4`, `video/quicktime`, `application/octet-stream` | Videos originales inmutables (`.MOV`/`.MP4`, incluidos capítulos) subidos vía TUS y protegidos por `SHA-256`. |
| **`survey-gps`** | `50 MiB` | `application/gpx+xml`, `application/xml`, `text/xml`, `text/plain`, `application/octet-stream` | Archivos `.gpx` paralelos subidos en el Paso 2b o en Carga en lote. |
| **`survey-frames`** | `50 MiB` | `image/jpeg` | Fotogramas de evidencia de observaciones agrupadas y fotogramas de confirmación de Mojón A/B (nunca fotogramas vacíos). |
| **`survey-derivatives`** | `10 GiB` | `video/mp4`, `video/quicktime` | Copias derivadas rotuladas en 1080p H.264 generadas por `render_labeled_video` (con subtítulos ASS y `SHA-256` del original). |
| **`survey-reports`** | `50 MiB` | `application/pdf` | Informes PDF versionados (borradores y versiones finales emitidas) con su `SHA-256` registrado en `reports`. |
