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

### 2026-12-10 — Referencia lineal en UTM 20S (EPSG:32720) y sin progresiva inventada sin mojones
- **Decisión:** `project_point_on_route` y los triggers de `route_milestones.axis_fraction` calculan la fracción sobre el eje en **UTM zona 20 Sur (EPSG:32720)**. El largo del eje se sigue midiendo geodésico (`geography`). Fuera del rango de mojones, o con un solo mojón, la progresiva se **extrapola desde el mojón más cercano** con su km y la distancia métrica sobre el eje (confianza C). El signo sale del orden de los mojones; con uno solo se asume que el km crece en el sentido de digitalización del eje. **Sin mojones de ruta la confianza es `none`** y la progresiva queda nula.
- **Por qué:** `ST_LineLocatePoint` sobre geometría 4326 calcula la fracción en grados. En un eje quebrado eso da errores de decenas de metros: en una L de 1 km + 1 km en lat −34, la esquina caía 91 m antes. Además, medir desde el inicio del eje inventaba un km 0 que la tabla `routes` no tiene (auditoría A-05). UTM 20S cubre la provincia de Córdoba (−66° a −60°, con el meridiano central en −63°). El factor de escala ahí va de 0,9996 a 1,0007 (menos de 0,7 m por km), y se cancela en la interpolación entre mojones. POSGAR 2007 faja 4 (EPSG:5346) también serviría; se eligió UTM 20S por estar disponible en cualquier PostGIS sin configuración extra.
- **Alternativas descartadas:** fracción geodésica exacta por tramos (más costosa en SQL y sin ganancia práctica a esta escala) y seguir midiendo desde el inicio del eje (inventa progresivas).

### 2026-12-10 — Márgenes únicos del GPS entre worker y web y filtro de ruido detenido
- **Decisión:**
  - `GPS_EDGE_MARGIN_SECONDS = 1` antes del primer punto y después del último, igual en `gps.py`, `GpxTrackIndex` y `chainage.ts`.
  - `MILESTONE_EDGE_TOLERANCE_M = 0,01 m` para que un fotograma justo en el mojón no cuente como extrapolado.
  - La distancia acumulada solo suma desplazamientos de al menos `GPS_JITTER_THRESHOLD_M = 10 m` respecto del último punto aceptado. Los puntos intermedios reciben la distancia de su proyección sobre ese tramo.
  - La velocidad derivada sale de esa distancia filtrada.
  - Los casos compartidos están en `testdata/chainage_parity.json`, y pytest y Vitest los prueban, además de comparar las constantes.
- **Por qué:**
  - Cinco minutos detenido con ruido de 2 m sumaban unos 1046 m falsos y, de paso, desactivaban el filtro de detenido (auditoría M-08).
  - Los márgenes de 10 s contra 1 s y el redondeo de la distancia del mojón hacían discrepar a Python y TS (auditoría B-07).
- **Diferencia que se mantiene:** dentro de un hueco del GPS mayor a `max_gap`, el muestreo para ubicar mojones (`GpxTrackIndex` y web) admite instantes a `max_gap` o menos de un punto real. El muestreo de fotogramas (`interpolate_position`) no interpola a través del hueco. Cada criterio está fijado por tests existentes y la auditoría no lo objetaba.

### 2026-12-10 — Detector fijo por corrida y sin caída al simulado
- **Decisión:** el worker carga exactamente el modelo que pide la corrida (`processing_runs.model_name` y `model_version`). Si falta `MODEL_PATH`, no se puede cargar o sus metadatos traen otro nombre o versión, el trabajo falla como error **no recuperable**. Ya no se cae a `MockDetector` ni se reescribe `model_name` tramo por tramo. `MockDetector` solo corre en corridas creadas explícitamente con modelo `mock`, que la web no ofrece.
- **Por qué:** con varios workers configurados distinto, una corrida «real» podía terminar con tramos simulados o con otra versión del modelo (auditoría M-13). El usuario pidió que nada sea simulado: siempre real.

### 2026-12-10 — Agrupamiento de detecciones por corrida y por posición de la caja
- **Decisión:**
  - Cada tramo guarda sus detecciones crudas en `frame_detections`.
  - El último tramo en terminar agrupa la corrida entera, una sola vez. Lo elige `finish_detection_segment` con la corrida bloqueada.
  - Una detección se asocia al grupo de su clase cuya última caja queda donde se espera tras el avance del vehículo: el centro baja hasta 0,40 del alto del cuadro y sube a lo sumo 0,03; el corrimiento lateral tolerado es 0,10 más 0,6 veces lo que bajó.
  - Puede haber varios grupos activos por clase.
  - Ningún grupo supera `GROUP_MAX_LENGTH_METERS` (25 m, configurable) desde su primer fotograma.
  - Cada observación guarda `chainage_start_km` y `chainage_end_km`.
- **Por qué:** con un único grupo por clase, dos baches lado a lado quedaban como uno y 26 baches cada 8 m como uno (auditoría A-07). Agrupar por tramo duplicaba un deterioro en el corte entre tramos (B-06).

### 2026-12-10 — Pintura por lado y «no evaluable»
- **Decisión:**
  - El método clásico ubica cada línea blanca por su posición relativa a las demás. Con eje amarillo, lo de su izquierda es borde izquierdo y lo de su derecha, borde derecho. Sin amarillo, las líneas de los extremos son los bordes y las del medio, el eje.
  - Se informa `edge_left_pct` y `edge_right_pct` por separado, y `edge_line_continuity_pct` es el promedio de los lados evaluables.
  - Asfalto visible sin línea cuenta 0 %. `null` solo cuando la zona no se puede leer: luminancia mediana menor a 20 o mayor a 240 en más de la mitad de las filas.
  - Los agregados de 100 m ignoran los `null` y suman `borde_izquierdo` y `borde_derecho`.
- **Por qué:** con cortes fijos en x, un solo borde daba 100 % y el eje en curva daba 0 % (auditoría M-12). El criterio de 0 % contra `null` lo definió el usuario: una línea borrada es justamente el deterioro a informar.

### 2026-12-10 — Cierre de corrida dentro de `complete_job` y caché del worker
- **Decisión:**
  - `complete_job(..., p_settle_run => true)` decide con la corrida bloqueada si era el último trabajo: pasa a `revision_pendiente` o sigue en `procesando`. Nunca pisa un error ni una corrida finalizada.
  - Los fotogramas locales solo se borran cuando la corrida termina o se cancela de verdad. Ante un SIGTERM, el trabajo vuelve a la cola con sus fotogramas.
  - Después de cada trabajo corre un recolector de caché por antigüedad (`CACHE_MAX_AGE_HOURS`, 72 h) y por tamaño (`CACHE_MAX_BYTES`, 50 GiB).
  - El video rotulado se sube a una ruta por intento y sin `x-upsert`. Si ya existe su fila en `video_derivatives`, no se vuelve a generar.
- **Por qué:** auditoría M-14 (la corrida podía quedar en `procesando` para siempre), A-06 (falsos negativos silenciosos tras reiniciar), M-09 (disco lleno) y M-15 (hash registrado distinto del archivo).

### 2026-12-10 — FFmpeg GPL en la imagen del worker
- **Decisión:** se mantiene el `ffmpeg` de Debian (GPL, con `libx264`) en la imagen del worker. Se usa solo como proceso externo (`subprocess`) para extraer fotogramas y generar el video rotulado; el código propio no lo enlaza.
- **Consecuencia:** mientras la imagen se use solo internamente, no hay obligación adicional. Si se distribuye a terceros (un cliente que la corre en su infraestructura, por ejemplo), hay que entregar la licencia GPL de FFmpeg y ofrecer su código fuente correspondiente. La alternativa es una compilación LGPL sin `libx264` con otro codificador H.264 o AV1.
- **Por qué:** auditoría B-12.

### 2026-12-10 — Aprobación de licencias con motivo y organización activa
- **Decisión:**
  - `set_run_license_status(corrida, estado, motivo)` exige un motivo de al menos 10 caracteres y que quien llama sea admin de la organización de la corrida.
  - Cada cambio deja un evento en `processing_events` con `kind = license_status_change`, estado anterior y nuevo, motivo, `actor_id` y `actor_email`, y su fecha.
  - La pantalla `/admin/licencias` lista las corridas en `internal_review` de la organización activa y el historial.
  - La organización activa se guarda en la cookie `vial_active_org`. Solo elige entre organizaciones de las que el usuario ya es miembro; si la cookie no coincide con ninguna, se usa la primera. Los datos los sigue protegiendo RLS.
- **Por qué:** auditoría B-05 (aprobar licencias solo era posible por SQL y sin registro) y B-10 (el rol mostrado era el de la primera membresía).

### 2026-12-10 — Cabeceras de seguridad y hash por bloques
- **Decisión:** todas las rutas llevan CSP con `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` y `Permissions-Policy`. La CSP permite Supabase, las teselas de OpenFreeMap y `blob:`. Next.js sin nonces necesita `'unsafe-inline'` en scripts. `/verificar` calcula el SHA-256 por bloques de 8 MiB con una implementación propia en TypeScript, sin dependencias, así que no carga el archivo entero en memoria.
- **Por qué:** auditoría B-08 (clickjacking sobre emitir y compartir) y B-09 (videos de varios GB).

### 2026-12-10 — Corridas simuladas solo por service_role
- **Decisión:** las corridas `mock` no se eliminan: las siguen usando los tests y los scripts. Pero un trigger en `processing_runs` (`guard_simulated_runs`) rechaza toda corrida con `model_name = 'mock'` o `license_status = 'simulated'` si la sesión es de un usuario autenticado o anónimo. Lo rechaza aunque la inserte una función `SECURITY DEFINER`, porque `current_setting('role')` conserva el rol de la sesión.
  - Pueden crearlas service_role (la API con la service key) y las conexiones directas del backend (worker, scripts y tests como `postgres`).
  - `start_survey_processing` usa por defecto el modelo real (`rfdetr-small-rdd2022` / `0.1.0-rdd2022`), en vez de `mock`. service_role puede llamarla sin usuario.
- **Por qué:** pedido del usuario al cerrar la auditoría: ningún usuario autenticado puede crear corridas simuladas, ni por la API ni por la base.

### 2026-12-10 — Severidad sugerida por el modelo (M-11) — *reemplazada el 2026-12-11, ver «Severidad visual»*
- **Decisión:** se mantiene la severidad que propone el modelo según su confianza, pero solo como ayuda para validar.
  - **Interfaz y exportación:** va siempre con el rótulo «Sugerida por el modelo según su confianza – no es una medición».
  - **CSV:** columnas separadas `severidad_sugerida_modelo`, `aviso_severidad_sugerida` y `severidad_validada`. La validada solo existe si la observación fue confirmada o corregida. Se quita `severidad_efectiva`, que mezclaba ambas.
  - **GeoJSON:** propiedades `suggested_severity`, `suggested_severity_note` y `validated_severity`.
  - **PDF del informe:** no lleva severidad.
- **Por qué:** decisión del usuario. La severidad derivada de la confianza no es una medición del deterioro.

### 2026-12-10 — Sin aviso fijo «Modelo en prueba»
- **Decisión:** se quita el aviso fijo «Modelo en prueba – resultados no validados» de todas las pantallas (incluido el login) y la constante `PILOT_WARNING_BANNER`. Se mantienen el aviso de resultado simulado y el estado de licencia `internal_review` de cada corrida.
- **Por qué:** decisión del usuario (ingeniero responsable). El aviso era fijo, no dependía de ningún estado, y la validación profesional ya la registra el flujo de validación.
- **Tests adaptados:** `web/src/__tests__/domain.test.ts` y `LoginForm.test.tsx` dejaron de exigir el aviso (sacada esa aserción, el resto igual). Nuevo `no-pilot-banner.test.tsx`.

### 2026-12-10 — Pantalla de relevamiento para el operador
- **Decisión:** la ficha del relevamiento es un asistente de 4 pasos (Recorrido, Archivos, Mojones opcional, Procesar) con una barra única de avance, avisos accionables en lenguaje simple y «Detalles técnicos» plegable (cerrado por defecto, abierto para admin). Pedido del usuario: el que sale a relevar no es técnico.
- **Lo que sí tocó lógica, porque el pedido lo requiere:**
  - **Video rotulado a pedido:** `validate_video` ya no encola `render_labeled_video`. La función nueva `request_labeled_video(run_id)` (admin, validador u operador; corrida en revisión o finalizada) lo encola, y `claim_next_job` lo toma también sobre corridas finalizadas. Terminarlo no cambia el estado de la corrida.
  - **Volver a procesar** usa siempre el modelo real cargado y cambia la versión de proceso (`1.1`, `1.2`…). Antes sugería otra versión de modelo, que el análisis rechaza por no coincidir (auditoría M-13), así que reprocesar fallaba.
  - **GPX en el servidor:** leer el GPX durante el render inicial tiraba «DOMParser is not defined» (HTTP 500 en `/relevamientos/[id]`, ya pasaba antes con el editor de mojones). `parseGpxText` usa un lector propio cuando no hay `DOMParser`; un test verifica que ambos dan lo mismo.
- **Umbral:** antes de analizar el primer tramo se muestra «se registra al empezar a analizar» en vez de «—»; después, el valor real usado (0.25).
- **Tests adaptados:** `SurveyUploadWorkspace.test.tsx` («encola el modelo real…») ahora abre el paso 4 y toca «Procesar» en vez de «Iniciar procesamiento»; verifica lo mismo (modelo real).

### 2026-12-11 — Validación de muchos deterioros (bandejas, grilla, zonas, «No revisado»)
- **Pedido:** con 186 detecciones, validar de a una no es viable; cada validación tiene que seguir siendo individual y trazable.
- **Método guardado:** `observation_validations.method` (`individual`, `grilla`, `zona`, `cierre`) y `zone_id`. La grilla y la zona llaman a `validate_observation` por cada detección: una fila por detección, con autor y hora del servidor.
- **Bandejas (decisión del usuario):** Alta = menor confianza *t* con ≥ 90 % confirmadas entre las validadas con confianza ≥ *t*; Media/Baja = igual con 50 %. Mínimo 30 validaciones; si no, 0,50 y 0,35. Se calculan con `get_confidence_tiers(org)`, solo con corridas reales y sin «No revisado». «Confirmado» cuenta como acierto; «corregido» no, porque la clase era otra.
- **Zonas:** se proponen en el navegador (misma clase, consecutivas a menos de 15 m, configurable). La base vuelve a verificar la clase, la corrida y los huecos (`validate_zone`) y guarda la zona (`observation_zones`, inmutable) con sus km y fotos representativas. En el informe, las zonas se presentan como tramos.
- **Cerrar revisión (decisión del usuario):** admin y validador; lo pendiente pasa a `no_revisado` con método `cierre` y la corrida a `Finalizado`. «No revisado» no es «rechazado»: no cuenta como deterioro activo en la línea de tiempo y no entra en el informe. El dataset no usa validaciones, así que tampoco entra ahí.
- **Grilla:** el botón se habilita recién cuando el final de la grilla estuvo a la vista (IntersectionObserver), para no confirmar sin mirar. Las desmarcadas no se descartan: quedan pendientes y se ofrecen para revisar de a una.

### 2026-12-11 — Severidad visual (reemplaza M-11)
- **Decisión:** el sistema deja de derivar severidad de la confianza del modelo.
  - **Worker:** `proposed_severity` queda vacío (`None`) en toda detección nueva. La columna se conserva solo como dato histórico de corridas anteriores; la interfaz, la exportación y el informe no la muestran.
  - **Vista `observations_with_status`:** `effective_severity` es solo la severidad asignada por el validador (sin caer en la propuesta).
  - **Confianza:** se muestra como «confianza de la detección», nunca como severidad. CSV: `confianza_deteccion`; GeoJSON: `detection_confidence`.
- **Severidad asignada por el ingeniero:** baja, media o alta, **opcional** («Sin asignar» por defecto). Se elige en la ficha, en la revisión rápida (Media/Baja), para toda la selección de la grilla (Alta) y para una zona.
  - CSV `severidad_asignada`; GeoJSON `assigned_severity`. Se quitaron `severidad_sugerida_modelo`, `aviso_severidad_sugerida` y `severidad_validada` (renombrada).
  - **Guía visual desplegable** por clase (D00, D10, D20, D40) con criterios escritos y 3 lugares para fotos de ejemplo por nivel. Criterios en `web/src/config/severity-guide.json` (editable); fotos en `web/public/severidad/<RDD>/`.
  - **Etiquetas para un futuro modelo de severidad:** vista `severity_labels` (fotograma, caja, clase efectiva, severidad, quién y cuándo), solo validadas con severidad y corridas reales. No se entrena nada todavía.
- **Medidas estimadas de apoyo** (`web/src/lib/measures.ts`, parámetros en `web/src/config/medidas.json`):
  - **Referencia:** las dos líneas del carril (eje y borde) detectadas por el segmentador de pintura en el **mismo fotograma** (máscara 160×90). Se ajusta una recta a cada línea con al menos 6 filas que tengan ambas y error de ajuste ≤ 1,5 px. El ancho del carril en píxeles crece lineal hacia abajo (plano de la calzada) y se anula en el punto de fuga.
  - **Escala lateral** en la fila de la caja: px/m = ancho_carril_px / 3,5 m (configurable).
  - **Distancia a lo largo de la calzada:** Z(fila) = f · 3,5 / ancho_carril_px(fila), con f = (ancho_imagen / 2) / tan(campo_visual / 2), campo visual horizontal 70° (configurable).
  - **Por clase:** bache → diámetro aproximado (ancho de la caja); fisura transversal → largo (ancho de la caja); fisura longitudinal → largo (Z arriba − Z abajo); piel de cocodrilo → área (ancho × largo) y % del ancho del carril. Fisuras → metros de fisura cada 100 m en la línea de tiempo.
  - **Margen:** suma cuadrática de la incertidumbre del ancho de carril (±0,25 m), el error de ajuste, la cuantización de la máscara y, para lo longitudinal, el campo visual (±10 %).
  - **Sin referencia confiable no se muestra nada.** Nunca se estima profundidad ni ancho de fisura. Todo va rotulado «estimado».
  - **Límite conocido:** en los videos actuales el eje aparece casi siempre, pero el borde solo en algunos fotogramas; por eso muchas detecciones no tienen medida.
- **Índice de condición por tramo de 100 m** (`web/src/lib/condition-index.ts`, pesos en `web/src/config/indice-condicion.json`):
  - 0–100 por deducción: índice = max(0, 100 − Σ deducciones), con deducción = peso_clase × peso_severidad × factor_extensión.
  - peso_clase: bache 10, piel de cocodrilo 8, fisura transversal 4, fisura longitudinal 3, parche 2, desgaste de demarcación 0. peso_severidad: baja 1, media 2, alta 3; sin asignar 1 y el tramo se marca «parcial».
  - factor_extensión = min(3, 1 + extensión_m / 10), extensión = largo agrupado a lo largo de la ruta (mínimo 1 m).
  - Categorías: Bueno ≥ 70, Regular 40–70, Malo < 40.
  - Solo cuentan observaciones **confirmadas o corregidas**; rechazadas, «No revisado» y pendientes no. Se muestra en la línea de tiempo junto a la continuidad de pintura. Los datos salen de `get_route_timeline_data.validated_observations`.
- **Por qué:** la severidad derivada de la confianza no tiene base técnica. La asigna quien conoce la ruta, con criterios escritos y ejemplos; las medidas solo apoyan cuando hay una escala verificable en la imagen.
- **Tests:** el test `web/src/__tests__/audit-m11-suggested-severity.test.tsx` se **retiró** porque verificaba el requisito anterior (mostrar la severidad sugerida), que el usuario cambió. En `worker/tests/test_detector_and_grouping.py` se **adaptaron** dos aserciones de `proposed_severity == "alta"` a `is None` por el mismo cambio de requisito; el resto del test no cambió.
