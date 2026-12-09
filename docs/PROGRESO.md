# Progreso del Proyecto — Plataforma de Inspección y Trazabilidad Vial

## Estado de la Etapa 1 (Prototipo funcional)

| Hito | Descripción | Estado | Notas |
| --- | --- | --- | --- |
| **1.0** | Base (monorepo, Supabase + PostGIS + RLS, Next.js PWA + Auth, worker skeleton, CI) | Completado | Pendiente de conexión de Supabase + Vercel y aprobación del usuario |
| **1.1** | Relevamiento y carga (formulario + subida TUS reanudable + disparo) | Pendiente | — |
| **1.2** | Cola y worker (`FOR UPDATE SKIP LOCKED`, leases, reintentos, idempotencia, SHA-256) | Pendiente | — |
| **1.3** | Fotogramas y GPS (`ffprobe`, GPMF/GPX/NMEA, capítulos GoPro, muestreo 3 m / 1 s, calidad) | Pendiente | — |
| **1.4** | Detección inicial (`Detector` + `MockDetector` + propuesta/entrenamiento RF-DETR) | Pendiente | Requiere aprobación previa para 1.4(b) |
| **1.5** | Resultados, mapa y validación (galería, MapLibre, bandeja, prueba 10 min e informe) | Pendiente | — |

## Decisiones tomadas

1. **Monorepo `/web`, `/worker`, `/supabase`, `/docs`:** separación limpia entre frontend Vercel, worker Docker y migraciones versionadas.
2. **Región Supabase `sa-east-1` (São Paulo):** prioriza velocidad de subida desde Córdoba para videos 4K de ~4,5 GB vía TUS.
3. **GPU bajo demanda en Modal (NVIDIA L4):** facturación por segundo y escalado a cero; se activa recién cuando el detector real esté listo (hasta entonces CPU local).
4. **Mapa base OpenFreeMap en Etapa 1:** vector tiles OSM con uso comercial permitido sin costo fijo ni API key.
5. **Grabaciones divididas GoPro y GPS externo:** soporte desde el esquema (`chapter_index`, `time_offset_seconds`, `gps_source`) para capítulos continuos y cámaras sin GPS (ej. GoPro HERO12 Black + GPX del teléfono).
6. **Aislamiento estricto de simulaciones:** `model_name = 'mock'` queda marcado (`is_simulated = true`, `license_status = 'simulated'`) y nunca se mezcla con detecciones reales.
7. **Licencia y entrenamiento inicial (Hito 1.4b):** RF-DETR (Apache 2.0) entrenado en RDD2022 solo para evaluación interna (`internal_review`) sin redistribución mientras avanza la consulta legal CC BY-SA 4.0; clase `parche` fuera del primer modelo por escasez de etiquetas en RDD2022, pero habilitada para reclasificación humana y captura de dataset propio.
8. **Control de egreso y caché local:** el worker cachea cada video por `sha256` en disco local durante la corrida para descargar una sola vez (~5–7 GB de egreso total estimado por corrida de prueba vs. 250 GB/mes de Supabase Pro).
9. **Progresivas estimadas en Etapa 1:** `chainage_is_estimated = true` y confianza máxima `B` o `C` (nunca `A`) hasta incorporar ejes oficiales y calibración con mojones.

## Pendientes por confirmar del usuario (placeholders)

- Nombre exacto de la cámara a utilizar en la prueba de 10 minutos (`[modelo exacto]`).
- Nombre definitivo de la organización inicial (`[nombre]`, actualmente sembrada como `Organización Piloto`).
