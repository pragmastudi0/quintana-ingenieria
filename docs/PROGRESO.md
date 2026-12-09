# Progreso del Proyecto — Plataforma de Inspección y Trazabilidad Vial

## Estado de la Etapa 1 (Prototipo funcional)

| Hito | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| **1.0** | Base (monorepo, Supabase + PostGIS + RLS, Next.js PWA + Auth, worker skeleton, CI) | Completado | Validado en local; nube diferida a `docs/PENDIENTES_NUBE.md` |
| **1.1** | Relevamiento y carga (pgTAP + Storage TUS 10 GiB + formulario + disparo) | Completado | 66 tests pgTAP + prueba TUS con corte/reanudación en Supabase local |
| **1.2** | Cola y worker (`FOR UPDATE SKIP LOCKED`, tramos 2 min, leases, reintentos, SHA-256) | Completado | 83 tests pgTAP + fixes: `paso_no_implementado` para stubs y `SIMULATE_STEP_DELAY_SECONDS=0` local-only |
| **1.3** | Fotogramas y GPS (`ffprobe` HEVC/VFR/rotación, GPX/GPMF, muestreo 3 m / 1 s, calidad) | Completado | 99 pgTAP + 31 pytest + Docker E2E solapado + prueba real `RP3404-1-km.mp4` (`1447` frames en `442,8 MB` locales, `0 B` en Storage, cobertura `92,8%`, `paso_no_implementado`) |
| **1.4** | Detección inicial (`Detector` + `MockDetector` + `OnnxDetector` + agrupamiento) | Completado | 99 pgTAP + 34 pytest + Docker E2E con `onnxruntime`, agrupamiento, subida selectiva a `survey-frames` y `revision_pendiente` |
| **1.5** | Resultados, mapa y validación (galería, MapLibre, bandeja, exportación, prueba 10 min) | Completado | 111 pgTAP + MapLibre/OpenFreeMap + validación inmutable hasta `finalizado` + CSV/GeoJSON + E2E completo |

## Estado de la Etapa 2 (Trazabilidad en el tiempo: Pavimento + Demarcación)

| Hito | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| **2.1** | Rutas, ejes y progresivas calibradas (GeoJSON/KML/GPX, mojones CSV, `ST_LineLocatePoint`, umbral 30 m) | Completado | 125 pgTAP (`05_routes_and_lrs.test.sql`), 35 worker pytest, 24 Vitest, Docker LRS E2E (`30/30` frames y `8/8` obs en confianza `B` y sentido `ascendente`) |
| **2.2** | Demarcación: trabajos y garantías (`marking_works`, `survey_marking_works`, triggers, panel 90 días) | Completado | 135 pgTAP (`06_marking_works_and_warranties.test.sql`), 35 pytest, 26 Vitest, E2E SQL de vinculación automática y filtro de vigencia |
| **2.3** | Segmentación de pintura (`PaintSegmenter`, `Mock`/`ONNX`, máscaras `zlib`, tramos de 100 m) | Completado | 141 pgTAP (`07_paint_segmentation.test.sql`), 38 pytest (`test_paint_segmenter.py`), 26 Vitest, Docker E2E (`50` filas en `frame_paint_metrics` y agregados en `paint_segment_aggregates` por 100 m, rotulados simulados) |
| **2.4** | Línea de tiempo y antes/después (perfil lineal 100 m × fechas, deslizador, cruce soporte↔pintura) | Completado | 149 pgTAP (`08_timeline.test.sql`), 38 pytest, 28 Vitest (`timeline.test.ts`), E2E SQL de 3 fechas (`get_route_timeline_data` + `find_nearest_frame_for_chainage`) |
| **2.5** | Herramientas de dataset (muestreo diverso, COCO cajas+polígonos, split por tramo, `evaluate-model.py`) | Completado | 157 pgTAP (`09_dataset_tools.test.sql`), 42 pytest (`test_dataset_tools.py`), 28 Vitest, E2E CLI `evaluate-model.py` (`mAP50 = 1.0`) persistido en `model_evaluations` |
| **2.6** | Informe defendible (PDF versionado `pdf-lib`, `/verificar` SHA-256 pública, rol `client_reader`) | Completado | 172 pgTAP (`10_reports_and_client_reader.test.sql`), 42 pytest, 31 Vitest (`report-pdf.test.ts`), E2E SQL (`emit_report` + bloqueo simulado + `client_reader` + `verify_evidence_hash`) |

- **E2E completo Etapa 2 ([scripts/e2e-etapa2.py](../scripts/e2e-etapa2.py)):** PASS (`3` mojones calibrados en confianza `B`, `3` relevamientos vinculados a garantía, `11` segmentos de pintura en `100 m`, `4` ítems COCO sin fuga entre tramos, evaluación ONNX guardada en `model_evaluations`, borrador PDF `8.845 B` con marca de agua verificada, bloqueo de emisión de simulado y `verify_evidence_hash` como `anon`).
- **Guía de pruebas locales actualizada:** [docs/PRUEBA_MANANA.md](PRUEBA_MANANA.md) (incluye Etapa 1 y Etapa 2 con exportación OSM y mojones CSV).

## Estado de Detección Real – Primera Versión

| Parte | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| **C + A.5** | Privacidad estricta de `/verificar` (`verify_evidence_hash`) y bloqueo de emisión `internal_review` | Completado | 188 pgTAP (`11_verify_privacy_and_internal_review.test.sql`), 42 pytest, 33 Vitest (`HashVerifier.test.tsx`, `report-pdf.test.ts`), RPC `set_run_license_status` |
| **B** | Segmentación de pintura por método clásico (`ClassicPaintSegmenter` HSV/Lab adaptativo) | Completado | Defecto en worker (`classic_color_threshold`, `is_simulated=false`, `verified`); 47 pytest (`8` en `test_paint_segmenter.py`); 10 fotogramas reales de `RP3404-1-km.mp4` en `16,33 ms/fotograma`; Docker E2E (`80` métricas reales en DB) |
| **A (prep)** | Preparación RDD2022 (`prepare-rdd2022.py`), notebook RF-DETR Colab, soporte ONNX RF-DETR y `ENTRENAMIENTO.md` | Completado (frenado hasta `.onnx`) | `OnnxDetector` soporta formato RF-DETR 2 salidas (`dets`+`labels`, sigmoid, ImageNet); `prepare-rdd2022.py` + test (`100%` pass); `training/rfdetr_rdd2022.ipynb`; `docs/ENTRENAMIENTO.md`. Queda pendiente A.4 al recibir el `.onnx` entrenado |

## Estado de Progresiva por Mojones de Referencia + Video Rotulado + Carga en Lote + Reproductor

| Parte | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| **DB + Motor** | Migración `20261209110000` (`survey_chainage_calibrations`, `survey_reference_milestones`, `frame_chainage_versions`, `video_derivatives`, `survey-derivatives`), cálculo 1 o 2 mojones en Python y TS | Completado | 12 archivos pgTAP (`204/204` PASS); `test_chainage.py` (`6/6` PASS); `chainage.test.ts` (`3/3` PASS); factor `f`, confianza `B`/`C`, advertencias, desfase sugerido sin autoaplicar |
| **Video rotulado** | `video_labeler.py` H.264 1080p CRF 22 en una sola pasada FFmpeg + rótulo ASS proporcional + descarga en `ProcessingRunsPanel` | Completado | `57/57` worker pytest PASS; original inmutable con SHA-256 intacto; cruce entero `KM XX` arriba a la derecha sin solapar HUD |
| **UI Mojones + Lote** | Paso 2c «Referencia de progresivas» en `/relevamientos/[id]` (mm:ss + «Usar este instante» + captura con SHA-256 + mapa secundario) y carga en lote `/relevamientos/lote` | Completado | `batch-pairing.test.ts` (`3/3` PASS) + `ChainageReferenceStep.test.tsx` PASS; emparejamiento por horario y por orden de nombre |
| **Reproductor HUD** | `VideoOverlayPlayer.tsx` en `/relevamientos/[id]/resultados`: superposición en vivo, barra clicable (km enteros, mojones, observaciones) y minimapa MapLibre | Completado | `VideoOverlayPlayer.test.tsx` (`3/3` PASS); `43/43` Vitest PASS y build de producción limpio |
| **E2E video real** | `scripts/e2e-real-milestones.py` sobre `/Users/gaspar/Downloads/RP3404-1-km.mp4` (`1,46 GiB`, sin `creation_time`) + `RP3404-1.gpx` | Completado | `219,1 s` de codificación FFmpeg 1080p para `456,97 s` (~`287,7 s` proyectados para 10 min); `1.414` frames en `C` (`km 12+022 → 16+510`) y `33` en `none`; versionado `v1 → v2` sin mutar `363` observaciones; 3 fotogramas validados |

## Decisiones tomadas

1. **Monorepo `/web`, `/worker`, `/supabase`, `/docs`:** separación limpia entre frontend Vercel, worker Docker y migraciones versionadas.
2. **Región Supabase `sa-east-1` (São Paulo):** prioriza velocidad de subida desde Córdoba para videos 4K de ~4,5 GB vía TUS.
3. **GPU bajo demanda en Modal (NVIDIA L4):** facturación por segundo y escalado a cero; se activa recién cuando el detector real esté listo (hasta entonces CPU local).
4. **Mapa base OpenFreeMap en Etapa 1:** vector tiles OSM con uso comercial permitido sin costo fijo ni API key.
5. **Cámara principal iPhone + GPX prioritario:** iPhone (app Cámara nativa, 4K 30 fps, HDR apagado, lente 1×) sincronizado con GPX grabado en el mismo teléfono por hora de inicio + ajuste manual en segundos (`gps_time_offset_seconds`); GPMF queda como opción secundaria y se mantiene soporte de capítulos GoPro.
6. **Desarrollo contra Supabase local:** `supabase start` con Docker (`file_size_limit = "10GiB"` y usuario semilla local), difiriendo los pasos de nube en `docs/PENDIENTES_NUBE.md`.
7. **Aislamiento estricto de simulaciones:** `model_name = 'mock'` queda marcado (`is_simulated = true`, `license_status = 'simulated'`) y nunca se mezcla con detecciones reales.
8. **Licencia y entrenamiento inicial (Hito 1.4b):** RF-DETR (Apache 2.0) entrenado en RDD2022 solo para evaluación interna (`internal_review`) sin redistribución mientras avanza la consulta legal CC BY-SA 4.0; clase `parche` fuera del primer modelo por escasez de etiquetas en RDD2022, pero habilitada para reclasificación humana y captura de dataset propio.
9. **Control de egreso y caché local:** el worker cachea cada video por `sha256` en disco local durante la corrida para descargar una sola vez (~5–7 GB de egreso total estimado por corrida de prueba vs. 250 GB/mes de Supabase Pro).
10. **Progresivas estimadas en Etapa 1:** `chainage_is_estimated = true` y confianza máxima `B` o `C` (nunca `A`) hasta incorporar ejes oficiales y calibración con mojones.
11. **Estado explícito para pasos no implementados:** los pasos aún sin implementar (como `detect_defects` antes de Hito 1.4) llaman a `mark_job_not_implemented` y dejan la corrida en `paso_no_implementado` (*«Paso no implementado todavía»*), nunca en `revision_pendiente`. `SIMULATE_STEP_DELAY_SECONDS` permanece apagada por defecto (`0`) y marcada en [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md) como estrictamente local.
12. **Diagnóstico GPX, caché local y retiro de NMEA (revisión Hito 1.3):**
    - Se retiró el soporte NMEA (`surveys.gps_source` admite solo `gpx`, `gpmf` y `none`).
    - El archivo GPX se descarga una sola vez por corrida (cacheado junto al video). Si los horarios de video y GPX no se solapan, o si el solapamiento es parcial / falta `creation_time` (caso `RP3404-1-km.mp4`), la UI muestra el diagnóstico, rangos y desfase sugerido.
    - Los fotogramas filtrados permanecen en caché local (`is_uploaded_evidence = false`); solo los fotogramas con detecciones subirán a `survey-frames` en Hito 1.4+. Los umbrales de desenfoque/exposición son configurables desde UI y env.
    - Errores 400/404 de Storage pasan directo a `error_no_recuperable`; caídas de conexión PostgreSQL reintentan con backoff de 2 s hasta 60 s sin inundar el log.

## Organización y equipo definidos para Etapa 1

- **Organización inicial:** `Organización Piloto`.
- **Cámara principal:** `iPhone (Cámara nativa, 4K 30 fps, HDR apagado, lente 1×)` + GPX paralelo.

## Notas técnicas para próximos hitos y escalabilidad

- **Seed solo local (`piloto@vial.local`):** `supabase/seed.sql` crea un usuario de desarrollo con contraseña conocida y **nunca** debe ejecutarse contra Supabase Cloud (`supabase db push` no corre seeds salvo que se pase `--include-seed`). Detalle completo en [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md).
- **Para probar Hito 1.3 con video real:** subir `.MOV` del iPhone y `.gpx` paralelo en el relevamiento para validar si la sincronización por `com.apple.quicktime.creationdate` coincide o requiere ajuste en `gps_time_offset_seconds`.
- **Para Etapa 4 – Escalabilidad (no implementar ahora):**
  - Soportar videos de hasta **25 minutos (~9 GB)** y subir el límite global de archivo a **25 GB**.
  - Procesar los tramos de 2 minutos en **paralelo** entre múltiples workers/GPUs.
  - Generar una **copia liviana (proxy)** del video para reproducción fluida en el visor web sin descargar el original de varios GB.
