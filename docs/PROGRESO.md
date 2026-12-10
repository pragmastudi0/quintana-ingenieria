# Progreso del Proyecto — Plataforma de Inspección y Trazabilidad Vial

Bitácora completa y cronológica del desarrollo, con los commits de referencia, el alcance implementado y los resultados verificados en cada compuerta.

---

## 1. Etapa 1 — Prototipo funcional (Hitos 1.0 a 1.5 y 1.3b)

| Hito | Commits | Qué se hizo | Resultados de la compuerta |
| --- | --- | --- | --- |
| **1.0 · Base** | `2b87838`, `7d3416c`, `27be1eb`, `0325354`, `81ea461`, `b32ce87` | Estructura monorepo (`/web`, `/worker`, `/supabase`, `/docs`), esquema inicial PostGIS (`EPSG:4326`) con RLS multi-tenant e inmutabilidad, Next.js PWA + Auth, skeleton del worker Python en Docker y CI en GitHub Actions. | Entorno local levantado y validado; configuración cloud diferida a [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md). |
| **1.1 · Relevamiento y carga TUS** | `e72fb78`, `fd6f03d`, `238f1a2`, `6d26162`, `bddab6b` | Buckets privados `survey-videos` (`10 GiB`) y `survey-gps`, desfase GPX, seed local, formulario de alta, carga TUS reanudable en fragmentos de 6 MiB y disparo de procesamiento. | `66` tests pgTAP PASS + prueba viva TUS con corte y reanudación en Supabase local (`scripts/verify-local-tus.mjs`). |
| **1.2 · Cola y worker** | `fbd85e9`, `62045e0`, `18846dd`, `b7ad790`, `61fe41a`, `4b71bc8` | Cola transaccional por tramos de 2 min (`FOR UPDATE SKIP LOCKED`), leases, heartbeats, reintentos con backoff, cancelar/reprocesar, caché en streaming por `SHA-256`, progreso en vivo en UI y fix `Decimal`/permisos Docker. | `83` tests pgTAP PASS + suite de pruebas worker (tests a–f) PASS. |
| **1.3 · Fotogramas y GPS** | `c25fb89`, `9c1bcb6`, `aa87375` | Extracción VFR-safe y con rotación real (`ffprobe`/`ffmpeg`), sincronización por `com.apple.quicktime.creationdate` + GPX/GPMF, muestreo cada `3 m` / `1 s`, filtros de desenfoque/exposición, bucket `survey-frames` y RPC `paso_no_implementado`. | Integrado y validado junto con 1.3b. |
| **1.3b · Diagnóstico GPX y caché** | `09da9dd` | Diagnóstico de solapamiento horario video ↔ GPX con desfase sugerido, caché local de fotogramas, backoff ante caídas de PostgreSQL, estado `error_no_recuperable` y retiro definitivo de NMEA. | Compuerta 1.3/1.3b: `99` pgTAP + `31` pytest + Docker E2E solapado + prueba real `RP3404-1-km.mp4` (`1.447` frames en `442,8 MB` locales, `0 B` en Storage, cobertura GPS `92,8 %`, estado `paso_no_implementado`). |
| **1.4 · Detección inicial** | `393aee8` | Interfaz unificada `Detector` con `MockDetector` (aislado, `is_simulated = true`) y `OnnxDetector` (CPU), agrupamiento espacial/temporal de detecciones consecutivas y subida selectiva a `survey-frames`. | `99` pgTAP + `34` pytest + Docker E2E con `onnxruntime`, agrupamiento, subida selectiva y transición a `revision_pendiente`. |
| **1.5 · Resultados, mapa y validación** | `4dbdc28`, `4f16b0a`, `ce8f487` | Mapa MapLibre GL JS v6 sobre OpenFreeMap (con `workerUrl` local), galería de evidencias con caja SVG, validación profesional append-only (`validate_observation`) hasta `finalizado`, exportación CSV/GeoJSON y script `scripts/e2e-etapa1.py`. | `111` pgTAP + E2E completo Etapa 1 PASS. |

---

## 2. Etapa 2 — Trazabilidad en el tiempo: Pavimento + Demarcación (Hitos 2.1 a 2.6)

| Hito | Commits | Qué se hizo | Resultados de la compuerta |
| --- | --- | --- | --- |
| **2.1 · Rutas, ejes y mojones LRS** | `e46b87f` | Catálogo de rutas, importación de ejes (GeoJSON/KML/GPX), mojones CSV (`route_milestones`), proyección `ST_LineLocatePoint`, detección de sentido y umbral fuera de ruta (`30 m`). | `125` pgTAP (`05_routes_and_lrs.test.sql`), `35` pytest, `24` Vitest, Docker LRS E2E (`30/30` frames y `8/8` obs en confianza `B` y sentido `ascendente`). |
| **2.2 · Demarcación y garantías** | `133df4d` | Tablas `marking_works` y `survey_marking_works`, triggers de vinculación automática por ruta/sentido/tramo/vigencia y filtros en `/demarcacion` (`≤ 90` días). | `135` pgTAP (`06_marking_works_and_warranties.test.sql`), `35` pytest, `26` Vitest, E2E SQL de vinculación automática y vigencia. |
| **2.3 · Segmentación de pintura** | `5690cdc` | `PaintSegmenter` (`Mock`/`ONNX`), almacenamiento de máscaras comprimidas `zlib` (`frame_paint_metrics`) y agregados por tramos de `100 m` (`paint_segment_aggregates`). | `141` pgTAP (`07_paint_segmentation.test.sql`), `38` pytest (`test_paint_segmenter.py`), `26` Vitest, Docker E2E (`50` filas y agregados por `100 m`). |
| **2.4 · Línea de tiempo y antes/después** | `768e1d0` | RPC `get_route_timeline_data` y `find_nearest_frame_for_chainage`, matriz `100 m × fechas`, cruce soporte ↔ pintura y comparador visual `Lado a lado / Deslizador`. | `149` pgTAP (`08_timeline.test.sql`), `38` pytest, `28` Vitest (`timeline.test.ts`), E2E SQL de 3 fechas. |
| **2.5 · Herramientas de dataset** | `248e494` | Muestreo diverso, exportación COCO (cajas + polígonos), split estricto por tramo sin fuga, `dataset_versions`/`dataset_items`/`model_evaluations` y CLI `scripts/evaluate-model.py`. | `157` pgTAP (`09_dataset_tools.test.sql`), `42` pytest (`test_dataset_tools.py`), `28` Vitest, E2E CLI (`mAP50 = 1.0` sintético guardado en `model_evaluations`). |
| **2.6 · Informes defendibles y `/verificar`** | `c959e50`, `5ebae6c` | Informes PDF versionados (`pdf-lib`) con bloqueo de simulados y marcas de agua, bucket `survey-reports`, rol aislado `client_reader`, portal `/verificar` `SHA-256` y E2E completo `scripts/e2e-etapa2.py`. | `172` pgTAP (`10_reports_and_client_reader.test.sql`), `42` pytest, `31` Vitest (`report-pdf.test.ts`), E2E Etapa 2 PASS (borrador PDF `8.845 B`, bloqueo simulado, `verify_evidence_hash` como `anon`). |

---

## 3. Detección Real — Primera Versión (Partes A, B y C)

| Parte | Commits | Qué se hizo | Resultados de la compuerta |
| --- | --- | --- | --- |
| **C (+ A.5) · Privacidad y bloqueo `internal_review`** | `bd805e6` | Endurecimiento de `verify_evidence_hash` (sin coordenadas, ruta, organización ni contenido), bloqueo automático de `emit_report` ante corridas `internal_review` y RPC admin `set_run_license_status`. | `188` pgTAP (`11_verify_privacy_and_internal_review.test.sql`), `42` pytest, `33` Vitest (`HashVerifier.test.tsx`, `report-pdf.test.ts`). |
| **B · Segmentación clásica de pintura** | `660de20` | `ClassicPaintSegmenter` (`classic_color_threshold` v1.0.0: ROI trapezoidal + CLAHE/Top-Hat + HSV/Lab blanco/amarillo) como defecto real (`is_simulated = false`, `verified`) y script `scripts/preview-classic-paint.py`. | `47` pytest (`8` en `test_paint_segmenter.py`), `16,33 ms/fotograma` en 10 fotogramas reales de `RP3404-1-km.mp4`, Docker E2E (`80` métricas reales en DB). |
| **A · Preparación RDD2022 y entrenamiento RF-DETR** | `52fd5e8` | `scripts/prepare-rdd2022.py` (`D00`, `D10`, `D20`, `D40` sin `China_Drone` ni `parche`), notebook `training/rfdetr_rdd2022.ipynb`, soporte de 2 salidas RF-DETR en `OnnxDetector` y `docs/ENTRENAMIENTO.md`. | Tests `test_prepare_rdd2022.py` `100 %` PASS; primer entrenamiento completado en Google Colab GPU T4 (`20` épocas × `~31 min` ≈ `11 h`, `rfdetr-small-rdd2022`). |

---

## 4. Mojones de Referencia + Video Rotulado + Carga en Lote + Reproductor

| Parte | Commits | Qué se hizo | Resultados de la compuerta |
| --- | --- | --- | --- |
| **DB + Motor de calibración** | `79cb6c6` | Migración `20261209110000` (`survey_chainage_calibrations`, `survey_reference_milestones`, `frame_chainage_versions`, `video_derivatives`, bucket `survey-derivatives`), cálculo 1 o 2 mojones en Python y TS, factor `f`, confianza `B`/`C` y versionado sin mutar `observations`. | `204/204` pgTAP (`12` archivos), `test_chainage.py` (`6/6` PASS), `chainage.test.ts` (`3/3` PASS). |
| **Video rotulado 1080p** | `e7b2c9d` | `video_labeler.py`: copia MP4 H.264 1080p (`CRF 22`) en una sola pasada FFmpeg con subtítulos ASS (`km XX+XXX`, cruce `KM XX`, pie `SHA-256` original) preservando intacto el original. | `57/57` worker pytest PASS. |
| **UI Mojones + Carga en lote** | `dc5b0a3` | Paso 2c «Referencia de progresivas» (`mm:ss` + «Usar este instante» + captura `SHA-256` + mapa secundario) en `/relevamientos/[id]` y `/relevamientos/lote` con emparejamiento automático y descarga del video rotulado. | `batch-pairing.test.ts` (`3/3` PASS) + `ChainageReferenceStep.test.tsx` PASS. |
| **Reproductor HUD + Minimapa** | `36fb8d9` | `VideoOverlayPlayer.tsx` en `/relevamientos/[id]/resultados`: superposición en vivo, barra clicable (km enteros, mojones, observaciones) y minimapa MapLibre sincronizado. | `VideoOverlayPlayer.test.tsx` (`3/3` PASS), `43/43` Vitest PASS y build de producción limpio. |
| **E2E con video real** | `d812e8a` | `scripts/e2e-real-milestones.py` ejecutado sobre `RP3404-1-km.mp4` (`1,46 GiB`, sin `creation_time`) + `RP3404-1.gpx`. | `219,1 s` de codificación FFmpeg 1080p para `456,97 s` (~`287,7 s` proyectados para 10 min); `1.414` frames en `C` (`km 12+022 → 16+510`) y `33` en `none`; `v1 → v2` sin mutar `363` observaciones; 3 fotogramas rotulados validados. |

---

## 5. Evaluación del modelo RF-DETR y activación por defecto (A.4 completado)

- **Evaluación sobre split `test` oficial de RDD2022 (`5.758` imágenes, `model_evaluations` id `89aef345-8684-428c-9af9-b85095e9cd0d`):** `D00` (`P=0,6316`, `R=0,5081`, `AP50=0,4378`), `D10` (`P=0,6168`, `R=0,5386`, `AP50=0,4566`), `D20` (`P=0,6797`, `R=0,6180`, `AP50=0,5522`), `D40` (`P=0,6129`, `R=0,4736`, `AP50=0,3940`), **`mAP@50 = 0,4602`** (con `"class_index_offset": 0` ajustado en `models/rfdetr_rdd2022.json`). **Ojo (auditoría M-10):** este valor está **recortado**: se calculó solo con detecciones por encima del umbral de operación 0,25, por lo que subestima el mAP y no es comparable con Colab. Desde la tanda 3, `scripts/evaluate-model.py` calcula el AP con umbral 0,001, informa P y R al umbral de operación por separado y cuenta las imágenes evaluadas; hay que volver a correrlo para tener la cifra correcta.
- **Prueba real sobre `RP3404-1-km.mp4` (`1.447` fotogramas, `1.132,2 ms/fotograma` en Docker CPU):** `22` observaciones agrupadas con umbral `0,25` (`11 D00`, `4 D10`, `4 D20`, `3 D40`); al filtrar por `≥ 0,35` y reagrupar quedaron `7` (`4 D00`, `0 D10`, `2 D20`, `1 D40`). Confirmado `license_status = 'internal_review'` y bloqueo efectivo en `emit_report`.
- **Conexión por defecto en local y web (`b5e7469`):** `scripts/run-worker-docker.sh` exporta `MODEL_PATH=/app/models/rfdetr_rdd2022.onnx`, `MODEL_METADATA_PATH=/app/models/rfdetr_rdd2022.json` y `MODEL_CONFIDENCE_THRESHOLD=0.25`. «Iniciar procesamiento» (individual y en lote) encola `rfdetr-small-rdd2022` v`0.1.0-rdd2022` (nunca elige `mock` desde la UI; `mock` queda solo como respaldo si falta el `.onnx` y para tests). La ficha de cada corrida muestra modelo, versión, umbral y `license_status`; el aviso `Modelo en prueba – resultados no validados` permanece vigente hasta validar con rutas argentinas.
- **Validación estricta de metadatos, notebook y precedencia de umbral:** `training/rfdetr_rdd2022.ipynb` (Celdas 4 y 5) exporta directamente `"class_index_offset": 0`, `"confidence_threshold": 0.25` y `"classes": ["D00", "D10", "D20", "D40"]`. `OnnxDetector` exige exactamente esas 4 clases en orden y `class_index_offset >= 0` entero, haciendo fallar la corrida como `error_no_recuperable` vía `WorkerRunner` (`InvalidModelMetadataError`) si el `.json` es inválido (nunca cae a `mock` con metadatos rotos). `docs/ENTRENAMIENTO.md` documenta la precedencia `MODEL_CONFIDENCE_THRESHOLD` > `confidence_threshold` del `.json` > `0.25` (vacío `""` en la variable de entorno cede al `.json`). Verificado con `12/204` pgTAP PASS, `64/64` pytest + Ruff PASS, `17/45` Vitest + lint/typecheck/build PASS y E2E en Docker (`revision_pendiente` con `0.25` y `error_no_recuperable` con clases cruzadas).

---

## 6. Documentación y guía de pruebas

- `1b50577`: creación de `README.md`, `OBJETIVO.md`, `MANUAL_USUARIO.md`, `PROTOCOLO_CAPTURA.md`, `DECISIONES.md` y `ESTADO_Y_PROXIMOS_PASOS.md`.
- Actualización integral de `PROGRESO.md`, `ARQUITECTURA.md`, `ENTRENAMIENTO.md`, `PENDIENTES_NUBE.md`, `ESTADO_Y_PROXIMOS_PASOS.md` y renombre de `PRUEBA_MANANA.md` → [GUIA_DE_PRUEBA.md](GUIA_DE_PRUEBA.md).

---

## Pendiente

Orden de ejecución vigente (detalle completo en [ESTADO_Y_PROXIMOS_PASOS.md](ESTADO_Y_PROXIMOS_PASOS.md)):

1. **Evaluación del modelo con video real:** completar evaluación `test` (GPU en Colab), comparar umbrales `0.35` vs `0.25` y correr el worker sobre `RP3404-1-km.mp4` + `RP3404-1.gpx`.
2. **Prueba con video original del iPhone:** captura siguiendo [PROTOCOLO_CAPTURA.md](PROTOCOLO_CAPTURA.md) (`.MOV` 4K 30 fps HDR apagado + GPX paralelo + 2 mojones para verificar Confianza `B` y `com.apple.quicktime.creationdate`).
3. **Dataset propio de Córdoba:** curar fotogramas locales con split por tramo, incluir la clase `parche` y entrenar modelo propio libre de `CC BY-SA 4.0`.
4. **Mejora continua con las validaciones:** retroalimentar `dataset_versions` desde `observation_validations` y trackear cada versión en `model_evaluations`.
5. **Piloto con la empresa:** operación real sobre tramos en garantía.
6. **Consulta legal:** definir alcance de `CC BY-SA 4.0` (RDD2022) y validar el encuadre probatorio de informes.
7. **Paso a la nube:** ejecutar [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md) (Supabase Cloud `sa-east-1`, Vercel y Modal GPU L4).
