# Estado Actual y Próximos Pasos

> **Lectura obligatoria para retomar el proyecto** (para cualquier persona o nuevo chat). Resume qué funciona hoy, qué se está evaluando ahora mismo y el orden exacto de los próximos pasos.

---

## 1. Contexto rápido para retomar

- **Qué es:** Plataforma de inspección y trazabilidad vial para empresas de demarcación. Documenta pavimento (fisuras, baches, parches) y evolución visual de pintura en tramos en garantía con evidencia fechada, georreferenciada, validada por un ingeniero y protegida con hashes `SHA-256`.
- **Arquitectura vigente:**
  - `/web`: Next.js (App Router + TypeScript + PWA + MapLibre GL JS) → `http://localhost:3000`.
  - `/worker`: Python 3.12 en Docker (`FFmpeg`, `OpenCV`, `ONNX Runtime`) en CPU local.
  - `/supabase`: PostgreSQL + PostGIS (`EPSG:4326`), Auth, Storage TUS (`10 GiB` local) y RLS por organización.
  - `/scripts`: runners locales (`dev-local.sh`, `run-worker-docker.sh`) y scripts E2E/evaluación.
- **Levantar todo en local:**
  1. `./scripts/dev-local.sh` (Supabase local + Next.js en `http://localhost:3000`, usuario `piloto@vial.local` / `Piloto2026!`).
  2. `./scripts/run-worker-docker.sh` (en otra terminal, worker Docker en CPU).
- **Reglas no negociables:** originales inmutables con `SHA-256`; observaciones y validaciones append-only (*IA propone, profesional valida*); progresivas en confianza `B` o `C` (nunca `A`); sin retrorreflexión, profundidad de baches ni IRI; bloqueo de emisión de informes finales si hay resultados simulados (`mock`) o modelos en `internal_review`.
- **Referencias clave:** [OBJETIVO.md](OBJETIVO.md), [ARQUITECTURA.md](ARQUITECTURA.md), [DECISIONES.md](DECISIONES.md), [PROGRESO.md](PROGRESO.md).

---

## 2. Qué está hecho (al 2026-12-10)

### Etapa 1 — Prototipo funcional completo (Hitos 1.0 a 1.5)
- Base monorepo, PostgreSQL + PostGIS + RLS multi-tenant y roles (`admin`, `validator`, `operator`, `viewer`, `client_reader`).
- Alta de relevamientos, carga directa reanudable **TUS** (hasta 10 GiB local) y **carga en lote** (`/relevamientos/lote`) con emparejamiento automático video ↔ GPX.
- Cola transaccional por tramos de 2 minutos (`FOR UPDATE SKIP LOCKED`, leases, reintentos, cancelación y reprocesamiento).
- Extracción de fotogramas VFR-safe y con rotación real (`ffprobe`/`ffmpeg`), sincronización prioritaria con `.gpx` (y secundaria GPMF), muestreo cada `3 m` / `1 s`, filtros configurables de nitidez/brillo y caché local por `SHA-256`.
- Interfaz unificada `Detector` (`MockDetector` aislado y `OnnxDetector` con soporte para formato RF-DETR 2 salidas) y agrupamiento de detecciones consecutivas.
- Resultados en mapa MapLibre + OpenFreeMap, validación profesional append-only (`Confirmar / Corregir / Rechazar`) y exportación CSV/GeoJSON.

### Etapa 2 — Trazabilidad en garantía e informes (Hitos 2.1 a 2.6)
- Catálogo de rutas, importación de ejes (GeoJSON/KML/GPX), mojones CSV y proyección lineal PostGIS (`ST_LineLocatePoint`).
- Gestión de trabajos de demarcación y garantías (`/demarcacion`) con vinculación automática y filtro de vencimientos (`≤ 90 días`).
- Segmentación de pintura por método clásico adaptativo HSV/Lab (`ClassicPaintSegmenter` por defecto en worker, ~`16,33 ms/fotograma` en video real) y agregados por tramos de `100 m`.
- Línea de tiempo (`100 m × fechas`), cruce soporte ↔ pintura y comparador visual antes/después (`Lado a lado` / `Deslizador`).
- Herramientas de dataset COCO (exportación diversa, split por tramo sin fuga, `evaluate-model.py` persistiendo en `model_evaluations`).
- Informes PDF versionados (`pdf-lib`), bloqueo automático de simulados y `internal_review`, acceso aislado `client_reader` y verificación pública `SHA-256` en `/verificar`.

### Calibración por mojones, video rotulado y reproductor HUD
- Calibración por 1 o 2 mojones de referencia desde el relevamiento (`Paso 2c`) con captura `mm:ss` + `SHA-256`, factor `f`, confianza `B`/`C`, desfase sugerido sin autoaplicar y versionado inmutable (`v1 → v2`).
- Generación en una sola pasada FFmpeg de video derivado **1080p H.264** rotulado con subtítulos ASS y descarga directa preservando intacto el original.
- Reproductor en `/relevamientos/[id]/resultados` con HUD en vivo, barra clicable (km enteros, mojones, observaciones) y minimapa MapLibre sincronizado.

### Verificación automatizada vigente
- `204/204` tests pgTAP (`supabase test db`), `57/57` pytest del worker, `43/43` Vitest del frontend y pruebas E2E reproducibles (`scripts/e2e-etapa1.py`, `scripts/e2e-etapa2.py` y `scripts/e2e-real-milestones.py` sobre video real `RP3404-1-km.mp4`).

---

## 3. Qué está en prueba ahora mismo

- **Primer modelo real RF-DETR entrenado en Google Colab:**
  - En `models/` ya se encuentran descargados los artefactos del primer entrenamiento sobre RDD2022 vehicular (`4` clases: `D00`, `D10`, `D20`, `D40`, marcado como `license_status = "internal_review"`):
    - `models/rfdetr_rdd2022.onnx` (~`122 MB`)
    - `models/rfdetr_rdd2022.json` (`confidence_threshold: 0.35`)
    - `models/rfdetr_rdd2022_thr025.json` (`confidence_threshold: 0.25`)
    - `models/rdd2022_test_coco.zip` (split `test` para evaluación offline)
  - Está pendiente completar la **Parte A.4** de `docs/ENTRENAMIENTO.md`: ejecutar la evaluación formal en `model_evaluations` y validar el comportamiento del modelo sobre el video real en el worker.

---

## 4. Qué sigue (en este orden exacto)

### 1. Evaluación del modelo con video real
- Descomprimir `models/rdd2022_test_coco.zip` en `data/rdd2022/test` y correr `scripts/evaluate-model.py` sobre `models/rfdetr_rdd2022.onnx` comparando umbrales `0.35` y `0.25` (registrar precisión, recall y mAP por clase `D00/D10/D20/D40` en `model_evaluations`).
- Activar `MODEL_PATH` / `MODEL_METADATA_PATH` en el worker local y procesar `RP3404-1-km.mp4` + `RP3404-1.gpx` midiendo `ms/fotograma` en CPU, cantidad de observaciones reales agrupadas, falsos positivos/negativos visuales y confirmación del bloqueo `internal_review` al intentar emitir un informe.

### 2. Prueba con video original del iPhone
- Salir a ruta y capturar un recorrido real siguiendo exactamente [`docs/PROTOCOLO_CAPTURA.md`](PROTOCOLO_CAPTURA.md) (`.MOV` 4K 30 fps HDR apagado lente 1× transferido con Captura de Imagen + `.gpx` encendido antes y apagado después + al menos 2 carteles de km anotados).
- Subir el `.MOV` original vía TUS y verificar: lectura automática de `com.apple.quicktime.creationdate` sin desfase artificial, manejo de VFR y rotación, calibración con 2 mojones alcanzando **Confianza `B`**, tiempos de procesamiento en 4K y calidad del video rotulado 1080p.

### 3. Dataset propio de Córdoba
- Usar las herramientas de Hito 2.5 para muestrear fotogramas diversos de rutas locales de Córdoba (con split estricto por tramo sin fuga entre train/valid/test).
- Etiquetar deterioros propios de la geografía y tipología vial local, incorporando explícitamente la clase **`parche`** (excluida del modelo RDD2022 inicial) y corrigiendo sesgos de pavimento/iluminación argentina.
- Reentrenar RF-DETR exclusivamente con datos propios (o fuentes con licencia comercial limpia) para reemplazar el modelo `internal_review`.

### 4. Mejora continua con las validaciones
- Aprovechar el trabajo diario de los ingenieros en `observation_validations` (confirmaciones, correcciones de clase/severidad y rechazos de falsos positivos) para curar ejemplos difíciles y ampliar `dataset_versions`.
- Reentrenar periódicamente y comparar cada nueva versión contra las anteriores en `model_evaluations` antes de promoverla.

### 5. Piloto con la empresa
- Operar en campo junto a la empresa de demarcación sobre tramos reales con garantía activa (operador cargando relevamientos en lote, ingeniero validando observaciones y seguimiento multi-fecha en línea de tiempo).
- Emitir informes piloto internos/controlados para ajustar usabilidad, tiempos de revisión por kilómetro y formato del PDF entregado.

### 6. Consulta legal
- Definir con asesoría legal el alcance de **CC BY-SA 4.0** (RDD2022) respecto a pesos entrenados y resultados comerciales, determinando si el modelo inicial puede aprobarse o debe retirarse definitivamente en favor del dataset propio de Córdoba.
- Revisar el encuadre probatorio de los informes defendibles (redacción de límites técnicos, valor de la cadena de custodia `SHA-256` y conveniencia de incorporar sello de tiempo de tercero en etapas posteriores).

### 7. Paso a la nube
- Ejecutar el checklist completo de [`docs/PENDIENTES_NUBE.md`](PENDIENTES_NUBE.md):
  - **Supabase Cloud Pro** en región `sa-east-1` (São Paulo), límite de archivo en `10 GB`, aplicando solo migraciones (`supabase db push` **sin** `seed.sql`) y creando usuarios reales.
  - **Vercel** para `/web` con variables de entorno públicas configuradas.
  - **Modal GPU (NVIDIA L4)** para `/worker` con escalado a cero cuando el detector real entre en operación continua.
