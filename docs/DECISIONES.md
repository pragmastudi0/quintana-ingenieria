# Registro de Decisiones del Proyecto

Registro cronológico de las decisiones técnicas, operativas y de producto tomadas durante el desarrollo, junto con su motivo.

---

### 2026-12-08 — Todo local en la Etapa 1 (nube diferida)
- **Decisión:** Desarrollar y probar toda la Etapa 1 contra **Supabase local** (Docker), Next.js en `localhost:3000` y worker Python en contenedor Docker en CPU, postergando la configuración de Supabase Cloud, Vercel y Modal GPU a [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md).
- **Motivo:** Iterar rápido sobre migraciones PostGIS, políticas RLS, subidas TUS pesadas y pipeline de video sin consumir cuota, tiempo de despliegue ni costos fijos de nube mientras se valida el producto.

### 2026-12-08 — Sin drones ni fotogrametría propia en el alcance inicial
- **Decisión:** Excluir drones y procesamiento fotogramétrico del alcance inicial del sistema, enfocándose exclusivamente en relevamientos vehiculares con video y GPS.
- **Motivo:** Procesar fotogrametría constituye un producto independiente de alta complejidad; la necesidad de la empresa de demarcación se resuelve con recorridos vehiculares repetibles del mismo tramo a lo largo de la garantía. La eventual importación de ortomosaicos ya procesados queda para fases futuras.

### 2026-12-08 — Monorepo y carga directa TUS al Storage (sin pasar por Vercel)
- **Decisión:** Estructurar el proyecto en monorepo (`/web`, `/worker`, `/supabase`, `/docs`) y subir los videos directamente desde el navegador a Supabase Storage mediante protocolo reanudable **TUS** en fragmentos de 6 MiB.
- **Motivo:** Vercel impone un límite de 4,5 MB por request y no soporta archivos 4K de varios gigabytes; TUS permite reanudar subidas ante cortes de conectividad manteniendo el servidor web liviano.

### 2026-12-08 — Videos de hasta 10 minutos (~4,5 GB) procesados en tramos de 2 minutos
- **Decisión:** Establecer como unidad operativa recomendada videos de hasta **10 minutos** (límite global de archivo configurado en `10 GiB` en Storage local) y dividir cada corrida en trabajos por tramos independientes de **2 minutos** (`120 s`) en la cola PostgreSQL (`FOR UPDATE SKIP LOCKED`, hasta 3 reintentos por tramo).
- **Motivo:** Acota el consumo de memoria, disco temporal y tiempo de procesamiento por corrida, aísla fallos de un tramo sin reprocesar todo el video y deja la arquitectura lista para paralelizar múltiples tramos/GPUs en etapas posteriores.

### 2026-12-08 — iPhone con Cámara nativa y GPX paralelo como fuente principal de GPS
- **Decisión:** Definir como equipamiento estándar de captura **iPhone con app Cámara nativa (4K, 30 fps, HDR apagado, lente 1×)** y usar un archivo **`.gpx` grabado en paralelo** como fuente principal de GPS, dejando GPMF (GoPro) como opción secundaria y retirando el soporte NMEA (`2026-12-09`).
- **Motivo:** El video del iPhone solo almacena la coordenada inicial y no el recorrido continuo; el `.gpx` paralelo garantiza cobertura completa sincronizada por `com.apple.quicktime.creationdate` y un ajuste manual opcional en segundos (`gps_time_offset_seconds`). Además, el iPhone puede grabar con tasa de cuadros variable (VFR) y rotación en *Display Matrix*, por lo que el worker extrae por timestamps reales (`pts_time` vía `ffprobe`).

### 2026-12-08 — Originales inmutables con SHA-256 y caché local de egreso cero
- **Decisión:** Calcular y registrar el `SHA-256` en streaming de cada video original al validarlo, impedir modificaciones o borrados mediante triggers SQL, y cachear el archivo localmente en `WORKER_CACHE_DIR/{sha256}.video` durante la corrida (subiendo a `survey-frames` únicamente los fotogramas vinculados a observaciones).
- **Motivo:** Garantizar la cadena de custodia probatoria del video original y evitar múltiples descargas del archivo de varios GB entre tramos de una misma corrida (protegiendo el presupuesto de egreso de Supabase Pro).

### 2026-12-08 — Observaciones y validaciones de solo inserción (append-only)
- **Decisión:** Separar las detecciones automáticas (`observations`) de las decisiones humanas (`observation_validations`), ambas en tablas estrictamente de solo inserción (*«IA propone, profesional valida»*), exponiendo el estado vigente mediante vista SQL (`observations_with_status`).
- **Motivo:** Preservar intacto el historial técnico ante auditorías o disputas de garantía: nunca se sobrescribe lo que detectó el modelo ni quien lo confirmó, corrigió o rechazó.

### 2026-12-08 — Progresivas con confianza máxima B o C, nunca A
- **Decisión:** Toda progresiva calculada en el sistema lleva confianza espacial **`B`**, **`C`** o **`none`**, y **nunca `A`** (`chainage_is_estimated = true` cuando corresponde a estimación GPS sin eje oficial).
- **Motivo:** Al trabajar con GPS de teléfono/cámara y referencias visuales sin topografía ni GNSS RTK submétrico, declarar confianza `A` sería técnicamente falso e indefendible ante un comitente.

### 2026-12-08 — RF-DETR (Apache 2.0) en ONNX y prohibición de Ultralytics (AGPL)
- **Decisión:** Adoptar **RF-DETR** (licencia **Apache 2.0**) exportado a **ONNX** para la detección de deterioros de pavimento, prohibiendo explícitamente Ultralytics YOLO o librerías AGPL / no comerciales sin aprobación expresa.
- **Motivo:** Evitar obligaciones copyleft (AGPL-3.0) incompatibles con la distribución y explotación comercial de la plataforma.

### 2026-12-08 — Aislamiento estricto del `MockDetector` y estados explícitos de cola
- **Decisión:** Etiquetar toda corrida simulada con `model_name = 'mock'`, `is_simulated = true` y `license_status = 'simulated'`, mostrar banner visible en UI, prohibir mezclarla con datos reales o emitir informes finales con ella, y usar el estado explícito `paso_no_implementado` para pasos aún en stub.
- **Motivo:** Impedir que datos de prueba o simulación se confundan con evidencia real de obra.

### 2026-12-08 — OpenFreeMap + MapLibre GL JS y GPU bajo demanda en Modal (NVIDIA L4)
- **Decisión:** Utilizar **MapLibre GL JS** con tiles vectoriales **OpenFreeMap** para los mapas y seleccionar **Modal (NVIDIA L4)** con escalado a cero como GPU bajo demanda para el worker cuando entre en producción.
- **Motivo:** Reducir costos fijos iniciales (sin API keys pagas de mapas ni instancias GPU encendidas 24/7) manteniendo libertad para cambiar luego a Protomaps o capas satelitales comerciales cambiando solo la URL de estilo.

### 2026-12-09 — RDD2022 en `internal_review` hasta consulta legal y `parche` fuera del primer modelo
- **Decisión:** Entrenar el primer detector RF-DETR sobre **RDD2022** (`CC BY-SA 4.0`) marcando el modelo con `license_status = 'internal_review'` (bloqueando `emit_report` hasta aprobación administrativa), excluyendo `China_Drone` y dejando fuera la clase `parche` del detector automático inicial (aunque habilitada en UI/DB para reclasificación manual).
- **Motivo:** RDD2022 tiene licencia viral `CC BY-SA 4.0` cuyo alcance sobre pesos entrenados requiere validación legal antes de emitir entregables comerciales, y casi no cuenta con etiquetas de parches. Al mismo tiempo, permitir reclasificar manualmente a `parche` habilita ir armando el dataset propio de Córdoba.

### 2026-12-09 — Segmentación de pintura con método clásico HSV/Lab como primera versión
- **Decisión:** Implementar `ClassicPaintSegmenter` (`classic_color_threshold` v1.0.0: ROI trapezoidal + CLAHE/Top-Hat + umbrales adaptativos HSV/Lab para blanco y amarillo + morfología) como detector de pintura por defecto en el worker, rotulado siempre como *«Método clásico (umbral de color) – estimación visual»*.
- **Motivo:** No requiere entrenamiento previo ni licencias de datasets externos, corre en CPU a ~16 ms/fotograma y entrega una métrica reproducible de continuidad visual de bordes y eje desde el día 1.

### 2026-12-09 — Privacidad estricta en `/verificar` y rol aislado `client_reader`
- **Decisión:** Crear el rol `client_reader` (que solo accede a informes compartidos explícitamente vía `report_shares`) y restringir la RPC pública `verify_evidence_hash` para que únicamente devuelva si el `SHA-256` existe, su tipo de evidencia y la fecha de registro.
- **Motivo:** Permitir que un tercero verifique la autenticidad de un archivo recibido sin filtrar coordenadas, trazas, nombres de obra ni información interna de la empresa.

### 2026-12-09 — Calibración por 1 o 2 mojones de referencia y copia derivada rotulada 1080p
- **Decisión:** Permitir calibrar progresivas desde el relevamiento (`Paso 2c`) marcando **Mojón A** (y opcionalmente **Mojón B**) directamente sobre fotogramas del video con factor `f` y versionado inmutable (`v1`, `v2`…), y generar automáticamente en una sola pasada FFmpeg una copia derivada **MP4 H.264 1080p** con rótulo de progresiva y `SHA-256` del original intacto.
- **Motivo:** Permite obtener progresivas útiles (Confianza `B` entre mojones con hora real, o `C`) incluso cuando no se dispone aún del eje oficial de la ruta en PostGIS, y facilita la revisión operativa sin descargar archivos 4K originales ni tocar su inmutabilidad.
