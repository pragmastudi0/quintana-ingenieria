# Plataforma de inspección y trazabilidad vial — Estudio de factibilidad tecnológica

Dec 2, 2026 · @Pragmatico

## 1. Resumen ejecutivo

**Veredicto: el producto es viable y conviene construirlo propio.** Operar 500 km mensuales en el escenario equilibrado cuesta del orden de **USD 270–420 por mes en infraestructura** (sin horas de mantenimiento humano), y el costo lo domina el almacenamiento de video original, no la GPU. Ninguna plataforma internacional cubre el caso de negocio específico: demostrar la relación entre el estado del soporte y la durabilidad de la demarcación, con evidencia cronológica defendible ante el comitente.

Decisiones principales:

- **Construir** el núcleo: modelo de datos vial con progresivas, línea de tiempo por tramo, validación profesional, informes y trazabilidad de evidencia. Es el diferencial y ningún proveedor lo vende para este uso.
- **Reutilizar** open source maduro: PostgreSQL + PostGIS, FastAPI, Next.js + MapLibre, FFmpeg/PyAV, ONNX Runtime, Valhalla (map matching), GDAL, PMTiles.
- **Comprar como servicio** solo lo que es commodity: GPU por segundo (Modal, L4), almacenamiento de objetos (Cloudflare R2 + Backblaze B2), mapa satelital (MapTiler).
- **Modelos iniciales:** RF-DETR-Seg (Apache 2.0) para baches y fisuras, segmentación semántica entrenada desde cero para pintura, SAM 2 (Apache 2.0) solo como asistente de etiquetado. Se descarta Ultralytics YOLO salvo compra de licencia Enterprise, porque su AGPL-3.0 alcanza a los pesos entrenados.
- **Colas:** tabla de trabajos en PostgreSQL (sin Redis, RabbitMQ ni Temporal en el MVP). Un solo servidor de aplicación más GPU efímera.

Límites que el producto debe declarar desde el primer día: una cámara convencional **no reemplaza al retrorreflectómetro** (EN 1436) y **no mide profundidad de baches** con precisión útil. El sistema documenta, compara y estima; la medición reglamentaria sigue siendo instrumental.

Convenciones del documento: **\[H\]** hecho verificado con fuente enlazada · **\[E\]** estimación propia con supuestos explícitos · **\[Hip\]** hipótesis a validar en Fase 0. Precios en USD, consultados el 2 de diciembre de 2026.

## 2. Supuestos operativos y volumen de datos

**Un kilómetro de ruta no es un kilómetro de video: con dos sentidos y 10 % de repasadas, 500 km de ruta generan 1.100 km recorridos y unas 18 horas de video.** Relevar ambos sentidos es obligatorio para este negocio, porque la demarcación de borde de cada mano y el deterioro de cada carril se ven mejor desde su propio sentido. \[E\]

Supuestos de captura por escenario \[E\]:

| Parámetro | Económico | Equilibrado (recomendado) | Premium |
| --- | --- | --- | --- |
| Velocidad de relevamiento | 60 km/h | 60 km/h | 50 km/h |
| Sentidos | 2 | 2 | 2 |
| Repasadas / solapes | 10 % | 10 % | 15 % |
| Cámaras | 1 frontal | 1 frontal | 2 (frontal + inclinada al pavimento) |
| Resolución / FPS | 2,7K · 30 fps | 4K · 30 fps | 4K · 60 fps |
| Bitrate por cámara | 45 Mbps | 60 Mbps | 100 Mbps |
| Fotograma analizado cada | 5 m | 3 m | 2 m |
| Tiempo GPU por fotograma (L4, ONNX/TensorRT) | 0,05 s | 0,08 s | 0,20 s |
| Reprocesamientos (cambio de modelo) | +20 % | +30 % | +50 % |
| Evidencia guardada por fotograma | 0,6 MB | 1,0 MB | 1,5 MB |
| Retención de originales | 36 meses | 36 meses | 36 meses |

Volumen resultante por mes:

| km de ruta | km recorridos | Horas de video | GB de video (equilibrado) | Fotogramas analizados (equilibrado) |
| --- | --- | --- | --- | --- |
| 100 | 220 | 3,7 | 99 | 73.000 |
| 300 | 660 | 11,0 | 297 | 220.000 |
| 500 | 1.100 | 18,3 | 495 | 367.000 |
| 1.000 | 2.200 | 36,7 | 990 | 733.000 |

Dos consecuencias de diseño. Primero, el muestreo por distancia (no por tiempo) hace que el costo de inferencia escale con kilómetros, no con horas filmadas: un vehículo detenido no genera trabajo. Segundo, 36 meses de retención cubren la garantía típica de dos años más el período de reclamo; ese plazo multiplica el almacenamiento, y es la palanca de costo más importante (sección 12).

## 3. Benchmark internacional

**El mercado ya validó el modelo «celular o cámara en un vehículo común + IA + mapa», pero todos los actores venden gestión de red para el organismo vial, no evidencia contractual para el contratista de demarcación.** Ese es el hueco del producto.

| Solución | Situación actual verificada | Captura y proceso | Qué detecta | Precisión declarada | Modelo comercial y limitaciones |
| --- | --- | --- | --- | --- | --- |
| [Xweather RoadAI](https://www.xweather.com/roadai) (ex Vaisala RoadAI) | Se comercializa bajo la marca Xweather de Vaisala \[H\] | App de smartphone en cualquier vehículo; video geoespacial procesado en la nube ([TII Irlanda](https://tii.ie/media/1k2ban1n/vaisala-road-ai.pdf)) \[H\] | Fisuras (incl. cocodrilo), baches, estado general y de líneas, señales; índice de condición 0–100 ([TII](https://websitecms.tii.ie/en/news/press-releases/tii-s-new-transformative-approach-to-nrn-condition-data-collection/)) \[H\] | La Dirección de Rutas de Dinamarca lo contrastó contra LCMS y lo adoptó para 19 vehículos en 2026 ([caso DRD](https://www.xweather.com/customers/vejdirektoratet-roadai-smartphone-ai-versus-lcms)) \[H\] | Suscripción SaaS (precio no publicado). Usuarios reportan datos pobres con pavimento mojado y sombras ([piloto Louth](https://tii.ie/media/fygpezsc/louth-co-co-road-ai-pilot-in-county-louth.pdf)) \[H\] |
| RoadBotics | Adquirida por Michelin en julio de 2022; hoy integrada en Michelin Mobility Intelligence ([CMU](https://cs.cmu.edu/news/2022/michelin-acquires-roadbotics)) \[H\] | Smartphone + visión artificial | Calificación de pavimento por tramo | No publicada \[H\] | Foco EE. UU.; producto reorientado a seguridad y datos de conducción |
| [Blyncsy](https://www.bentley.com/news/bentley-systems-itwin-ventures-acquires-blyncsy-breakthrough-innovator-in-ai-services-for-transportation-operations-and-maintenance/) (Bentley) | Comprada por Bentley en agosto de 2023; desde 2025 usa imágenes de Google Street View vía Imagery Insights ([Bentley](https://www.bentley.com/news/bentley-systems-partners-with-google-to-improve-infrastructure-through-asset-analytics/)) \[H\] | Imágenes colaborativas y de terceros, sin flota propia | Más de 50 tipos de problemas, incluida la presencia y visibilidad de líneas pintadas \[H\] | No publicada | Venta a DOT; sin control sobre fecha de captura, inútil para un «antes/después» con fecha exacta |
| [Cyclomedia](https://www.cyclomedia.com/products/assets) | Activa; productos de pavimento y de demarcación \[H\] | Vehículo propio con imágenes 360° y LiDAR | Puntaje de condición de demarcación combinando RGB y intensidad LiDAR ([ficha](https://www.cyclomedia.com/sites/default/files/2024-03/US-%20Pavement%20Striping%20Condition%20Assessment%20Factsheet.pdf)) \[H\] | No publicada | Servicio de relevamiento a medida; costoso para un contratista |
| [iRAP / AiRAP](https://irap.org/airap-automation-for-australian-road-safety-final-results/) | Activo \[H\] | Video, 360° y LiDAR con extracción automática de atributos | Atributos de seguridad vial para Star Rating | Reducción de costo de recolección estimada en 50 % ([Main Roads WA](https://irap.org/?p=48275)) \[H\] | Fuera de alcance: evalúa riesgo de siniestros, objetivo excluido explícitamente |
| [Ramboll RST](https://www.ramboll.com/rst?la=en) | Activo \[H\] | Camión de medición láser | Ahuellamiento, rugosidad, geometría y fisuras | No publicada | Servicio de ingeniería; referencia de calidad, no competencia directa |
| Trimble, Bentley AssetWise, Esri | Activos | Plataformas de gestión de activos y GIS | Integran datos; no detectan por sí mismos | — | Licencias empresariales; referencia de UX, no de alcance |
| Mapillary | Activo; imágenes con licencia CC BY-SA ([ayuda Mapillary](https://help.mapillary.com/hc/en-us/articles/115001770409)) \[H\] | Colaborativa | Detecciones genéricas | — | Útil como contexto histórico, no como evidencia propia |
| QGIS, OpenStreetMap, OpenDroneMap | Activos, open source | — | — | — | Infraestructura reutilizable (secciones 8 y 9) |

Investigación pública relevante: Minnesota DOT probó tres sistemas comerciales (RoadAI, Blyncsy Payver y Enlite AI Detekt) para evaluar demarcación desde su VideoLog ([MnDOT](https://rosap.ntl.bts.gov/view/dot/87550/dot_87550_DS1.pdf)) \[H\], y el distrito Yoakum de TxDOT armó un prototipo diurno con cámaras GoPro ([TxDOT](https://www.txdot.gov/about/programs/innovative-transportation/innovative-transportation-in-texas/txdots-innovation-catalog/using-ai-machine-learning-assess-pavement-markings.html)) \[H\]. En Argentina, Vialidad Nacional evalúa pavimentos con su «Metodología de Evaluación de Estado de los Pavimentos» desde los años 80 ([Mezzelani, 2024](https://apcarreteras.org.py/wp-content/uploads/2024/10/14_Ing.-Gustavo-Mezzelani.pdf)) \[H\]; conviene alinear la nomenclatura de deterioros con ella para que los informes hablen el idioma del comitente.

**Conclusión:** no hay un producto para comprar que resuelva el caso. Sí hay evidencia de que la técnica funciona a escala nacional (Dinamarca, Irlanda) con celulares, lo que reduce el riesgo tecnológico del enfoque.

## 4. Visión artificial: fisuras, baches y pintura

**Ningún modelo preentrenado sirve tal cual para rutas de Córdoba: hay que ajustar con datos propios, y las métricas publicadas sobre COCO no predicen el desempeño sobre pavimento.** La referencia pública más sólida es el desafío CRDDC 2022, donde el mejor modelo alcanzó F1 = 76,9 % sobre seis países ([Geoscience Data Journal, 2024](https://doaj.org/article/e1eae055bd7b4891b7418b49890bcca2)) \[H\]. Ese es un techo realista de partida, no un piso.

### 4.1 Fisuras

Longitudinales, transversales y piel de cocodrilo son exactamente las clases D00, D10 y D20 de RDD2022 ([RDD2022](https://arxiv.org/abs/2209.08538)) \[H\], lo que permite preentrenar. Recomendación: **segmentación de instancias** (no solo cajas), porque la máscara permite calcular longitud de fisura y área afectada por tramo. La severidad se asigna por regla sobre la máscara (ancho aparente, densidad, ramificación) y queda como propuesta para el profesional; con una sola cámara el ancho en milímetros es una estimación, no una medición \[E\]. Las fisuras finas (< 3 mm aprox.) a 60 km/h y 4K son el límite de la técnica \[Hip\]: la cámara inclinada del escenario premium existe para eso.

### 4.2 Baches

Detección y área: viables con segmentación más una homografía a vista cenital calibrada por vehículo (área en m² con error estimado de ±20–30 %) \[E\]. Diferenciar bache, sombra, mancha y parche: se resuelve con clases explícitas («parche/reparación» y «mancha» como clases propias) y con consistencia entre fotogramas consecutivos \[E\]. **Profundidad: no prometerla.** La estimación monocular es un problema mal planteado por naturaleza ([revisión sistemática, 2025](https://arxiv.org/pdf/2501.05147)) \[H\]; incluso con cámara estéreo ZED 2i a 40 km/h un estudio reportó 12,5 % de error relativo en profundidad ([ISPRS 2025](https://isprs-archives.copernicus.org/articles/XLVIII-4-W14-2025/291/2025/isprs-archives-XLVIII-4-W14-2025-291-2025.pdf)) \[H\]. Si un cliente exige profundidad, es un módulo futuro con estéreo o LiDAR.

### 4.3 Pintura vial (indicador central del negocio)

Método propuesto \[E\]:

1. Segmentación semántica de píxeles de demarcación (blanca y amarilla) sobre la imagen rectificada a vista cenital.
2. Para cada línea, se reconstruye su geometría esperada (eje continuo o patrón de discontinuas) por ajuste a lo largo de 10 m.
3. **Índice de conservación (%)** = área de pintura visible ÷ área esperada de la línea, por tramo de 10 m y por línea (borde derecho, eje, borde izquierdo). Se reportan también continuidad (% de longitud con presencia) y contraste medio.
4. Flechas y símbolos: detección de instancias + comparación de máscara contra plantilla.

Comparación entre fechas: los tramos de 10 m se identifican por progresiva y sentido (sección 6), así que dos relevamientos se comparan celda contra celda. Para que la comparación sea válida hay que normalizar condiciones: relevar de día, pavimento seco, ángulo solar parecido, misma altura de cámara. El sistema guarda esas condiciones y marca como «no comparable» lo que no cumple \[E\].

**Lo que no hace:** medir retrorreflexión. El coeficiente RL de la norma EN 1436 se mide con retrorreflectómetro a geometría prescrita (observación de 30 m) ([3M, métodos EN 1436](https://multimedia.3m.com/mws/media/1907876O/3m-reflectivitytest-brochure-es.pdf)) \[H\]. La cámara mide presencia y desgaste visible; puede correlacionarse con mediciones puntuales de retrorreflectómetro que la empresa ya hace, y esa correlación es un experimento de la Fase 0 \[Hip\].

### 4.4 Matriz de modelos

| Modelo | Tarea | Licencia | Velocidad publicada | Veredicto |
| --- | --- | --- | --- | --- |
| [RF-DETR / RF-DETR-Seg](https://roboflow.com/model-licenses/rf-detr) (Roboflow) | Detección y segmentación de instancias | Apache 2.0 en tamaños N a L y en todos los de segmentación \[H\] | RF-DETR-M: 4,4 ms en T4 con TensorRT FP16, 54,7 AP COCO ([repo](https://github.com/yozer/rf-detr)) \[H\] | **Elegido** para baches, fisuras y símbolos |
| D-FINE / RT-DETR | Detección | Apache 2.0 \[H\] | D-FINE-M: 5,4 ms, 55,0 AP COCO \[H\] | Alternativa de respaldo |
| Ultralytics YOLO (v8, 11, 26) | Detección y segmentación | AGPL-3.0, que cubre también los modelos entrenados; uso cerrado exige licencia Enterprise ([Ultralytics](https://www.ultralytics.com/license)) \[H\] | YOLO26-L: 5,7 ms \[H\] | **Descartado** salvo compra de licencia (precio no publicado) |
| U-Net | Segmentación semántica | Arquitectura libre; se entrena desde cero | Rápida en 512–1024 px \[E\] | **Elegido** para pintura (clases pocas, bordes nítidos) |
| SegFormer | Segmentación semántica | Pesos oficiales de NVIDIA solo para uso no comercial ([detalle](https://huggingface.co/LibreYOLO/LibreSegformerb2-sem)) \[H\] | — | Solo si se entrena desde cero |
| Mask R-CNN | Segmentación de instancias | Implementaciones de código abierto \[Hip: verificar la elegida\] | Más lento que los DETR en tiempo real \[E\] | Descartado por velocidad |
| [SAM 2](https://ai.meta.com/blog/segment-anything-2/) | Segmentación por indicación | Apache 2.0 \[H\] | Pesado para producción \[E\] | **Asistente de etiquetado**, no de inferencia |
| SAM 3 | Segmentación por concepto | Licencia propia de Meta, con restricciones de uso ([resumen](https://roboflow.com/model-licenses/segment-anything-3)) \[H\] | — | Evaluar solo con revisión legal |

Precisión, recall, F1 y mAP sobre pavimento argentino: **no existen datos publicados**; se medirán en la Fase 0 con el protocolo de 4.6. Todos los elegidos corren localmente y exportan a ONNX.

### 4.5 Datasets

| Dataset | Contenido | Licencia | Uso comercial |
| --- | --- | --- | --- |
| [RDD2022](https://datasetninja.com/road-damage-detector) | 47.420 imágenes de 6 países; fisuras D00/D10/D20 y baches D40 \[H\] | CC BY-SA 4.0 \[H\] | Permitido con atribución; si los pesos entrenados son «obra derivada» está legalmente abierto \[Hip: consulta legal\] |
| [CeyMo](https://export.arxiv.org/abs/2110.11867) | 2.887 imágenes, 11 clases de demarcación \[H\] | Verificar en el repositorio | Pendiente |
| Mapillary | Imágenes a nivel calle | CC BY-SA; acceso comercial por suscripción \[H\] | Útil para contexto, no para entrenamiento principal |
| Crack500, DeepCrack, CFD | Fisuras a nivel píxel | Variable, a verificar por dataset | Solo investigación hasta confirmar |
| **Dataset propio Córdoba** | Videos de la empresa, etiquetados en Fase 0 | Propiedad de la empresa | **Es el activo principal** |

### 4.6 Estrategia de validación con rutas argentinas

1. Seleccionar 40–60 km de rutas cordobesas que cubran pavimento nuevo, fisurado, bacheado y con demarcación en distintos estados.
2. Etiquetar 3.000–5.000 fotogramas con ayuda de SAM 2; un ingeniero vial revisa 100 %.
3. Reservar 20 % de tramos completos (no fotogramas sueltos) como prueba ciega, para evitar fuga entre conjuntos.
4. Medir por clase y **a nivel de tramo de 100 m**, que es lo que importa al informe.
5. Criterios de aceptación propuestos \[Hip\]: recall de baches ≥ 0,85 por tramo; F1 de fisuras ≥ 0,70; error absoluto del índice de conservación de pintura ≤ 10 puntos frente a la evaluación del ingeniero.

## 5. Procesamiento de video, colas y workers

**Procesamiento asincrónico con una cola en PostgreSQL, un worker de CPU permanente en el servidor de aplicación y workers de GPU efímeros que se cobran por segundo.** A 500 km/mes el sistema necesita unas 17 horas de GPU al mes \[E\]: una GPU permanente estaría ociosa 97 % del tiempo.

### 5.1 Evaluación de tecnologías

| Opción | A favor | En contra | Decisión |
| --- | --- | --- | --- |
| Procesamiento sincrónico | Simple | Un video de 1 h bloquea la API durante minutos | Descartado |
| Cola en PostgreSQL (tabla de trabajos con `SELECT … FOR UPDATE SKIP LOCKED`, p. ej. Procrastinate) | Transaccional con los datos; cero servicios extra; reintentos e historial consultables con SQL | No apto para miles de trabajos por segundo (no hace falta) | **Elegido** |
| Celery + Redis / RabbitMQ | Ecosistema maduro | Un broker más que operar y respaldar; estado repartido entre dos sistemas | Descartado para el MVP |
| Temporal | Flujos durables de nivel empresarial | Cluster propio o servicio pago; sobredimensionado para 12 pasos | Descartado |
| AWS SQS | Gestionado | Ata a AWS sin otra razón para estar ahí | Descartado |
| [Modal](https://modal.com/pricing) | L4 a USD 0,000222/s (≈ 0,80/h), escala a cero, facturación por segundo \[H\] | GPU interrumpible; no hay región en Sudamérica \[Hip: verificar\] | **Elegido** para inferencia |
| [Cloud Run Jobs con GPU](https://docs.cloud.google.com/run/docs/configuring/jobs/gpu) | L4 a USD 0,0001867/s sin redundancia zonal (≈ 0,67/h) \[H\] | Regiones limitadas (EE. UU., Europa, Asia); más configuración de IAM | Alternativa equivalente; plan B |
| [RunPod Serverless](https://runpod.io/product/serverless) | Desde USD 0,58/h en clase 16 GB, por segundo \[H\] | Mayor variabilidad operativa | Plan C |
| PC local con GPU | Costo marginal casi cero | Disponibilidad, mantenimiento, depende de la oficina | Alternativa híbrida desde 1.000 km/mes (sección 12) |
| FFmpeg / PyAV | Decodificación con salto de fotogramas y aceleración NVDEC | — | **Elegido** |
| OpenCV | Rectificación, nitidez, exposición | — | **Elegido** |
| PyTorch → ONNX Runtime (TensorRT EP) | Entrenar en PyTorch, servir en ONNX sin atarse al framework | — | **Elegido** |

### 5.2 Flujo

1. El usuario crea el relevamiento (ruta, sentido, fecha, vehículo, cámara).
2. Carga uno o varios videos directo al almacenamiento con URL prefirmadas y subida multiparte, reanudable si se corta la conexión.
3. Al completar, se calcula SHA-256 del original y se marca inmutable.
4. Worker CPU: `ffprobe` valida formato, resolución, duración y FPS; extrae telemetría GPS (GPMF en GoPro) o la toma del archivo GPX/NMEA adjunto.
5. Se divide el video en segmentos de 2 minutos y se encola un trabajo por segmento.
6. Worker GPU: decodifica y elige fotogramas por distancia recorrida (cada 3 m), descarta los movidos (varianza del laplaciano), sobreexpuestos o con el vehículo detenido.
7. Inferencia: baches y fisuras (RF-DETR-Seg) y pintura (U-Net), en lote.
8. Cada detección recibe posición, progresiva y sentido (sección 6).
9. Se agregan resultados por celda de 10 m y tramo de 100 m.
10. Controles de calidad: cobertura de GPS, porcentaje de fotogramas descartados, saltos de progresiva, condiciones de luz.
11. Queda en «revisión pendiente» para el profesional.
12. Al validar, se actualiza el mapa y se habilitan los informes.

**Idempotencia:** cada trabajo tiene clave única (hash del video, segmento, versión del pipeline, versión del modelo). Reintentar nunca duplica resultados; reprocesar con un modelo nuevo crea una corrida nueva sin borrar la anterior. **Recuperación:** el worker renueva un «arrendamiento» del trabajo cada 30 s; si muere, el trabajo vuelve a la cola. Reintentos con espera exponencial, máximo 3; después pasa a «error recuperable» con el motivo visible.

### 5.3 Estados visibles para el usuario

| Estado | Qué significa | Acciones |
| --- | --- | --- |
| Video recibido | Archivo subido y con hash | Cancelar |
| Archivo validado | Formato y GPS correctos | Cancelar |
| En cola | Esperando worker | Cancelar |
| Procesando | Inferencia en curso, con % por segmento | Cancelar |
| Análisis geoespacial | Map matching, progresivas y agregación | — |
| Revisión pendiente | Resultados automáticos listos | Validar, corregir |
| Finalizado | Validado por profesional | Generar informe, reprocesar |
| Error recuperable | Falló un paso; motivo en texto claro | Reintentar, ver historial |

## 6. Geolocalización y referenciación kilométrica

**La ubicación que vale en un informe es la progresiva oficial y el sentido, no la coordenada GPS.** El sistema convierte GPS en progresiva mediante un eje de ruta de referencia, y corrige la escala con mojones observados.

Cadena de georreferenciación \[E\]:

1. **Fuente de posición**, en orden de preferencia: receptor GNSS externo → GPS de la cámara (las GoPro desde HERO5 graban telemetría GPMF dentro del MP4, legible con herramientas abiertas como [gpmf-parser](https://github.com/gopro/gpmf-parser)) \[H\] → GPS del teléfono (app propia que graba GPX sincronizado) → videos sin GPS, que solo se aceptan con dos mojones identificados y velocidad constante declarada, y quedan con confianza baja.
2. **Sincronización** de tiempo de video y GPS (marcas de la telemetría; en teléfonos, por destello o código QR filmado al inicio).
3. **Suavizado** con filtro de Kalman y relleno de cortes cortos de señal (≤ 30 s) por velocidad y rumbo; cortes mayores quedan marcados.
4. **Map matching** sobre el grafo vial con [Valhalla](https://github.com/Valhalla/valhalla) (licencia MIT; usa un modelo oculto de Markov para trazas ruidosas) \[H\], que resuelve también rutas paralelas o superpuestas.
5. **Referenciación lineal** en PostGIS (`ST_LineLocatePoint`) contra el eje oficial de la ruta, cargado una vez por ruta con sus progresivas de inicio y fin (DNV o Vialidad Provincial de Córdoba).
6. **Calibración con mojones:** un detector + lectura de texto identifica postes kilométricos; entre dos mojones confirmados se reescala la progresiva por tramos. Así se absorbe la diferencia entre kilometraje oficial y distancia GPS.
7. **Sentido:** se deduce del orden de progresivas crecientes o decrecientes y del lado de la calzada; cada observación guarda sentido y carril.

**Nivel de confianza de posición** (visible en mapa e informe):

| Nivel | Condición | Uso |
| --- | --- | --- |
| A · Confirmada | GNSS de buena calidad, map matching coherente y mojones a menos de 2 km | Informes contractuales |
| B · Estimada | GPS con cortes cortos interpolados o sin mojones cercanos | Informes con nota |
| C · Revisar | Cortes largos, saltos de progresiva o video sin GPS | Requiere validación manual antes de informar |

**¿Cuándo hace falta GNSS de precisión?** Para ubicar un tramo de 10 m y compararlo entre fechas, un GPS de cámara corregido con mojones alcanza en la mayoría de los casos \[Hip: medirlo en Fase 0\]. Un receptor RTK como el Emlid Reach RX2 (USD 2.399, [Drone Nerds](https://www.dronenerds.com/collections/best-sellers/products/emlid-reach-rx2-all-band-rtk-gnss-receiver)) \[H\] con correcciones NTRIP se justifica si el comitente exige ubicación submétrica o si se quiere distinguir carriles sin ambigüedad. Recomendación: comprar uno en la Fase 0 para medir el error real del GPS de cámara, y decidir con datos.

## 7. Segmentación por homogeneidad

**Los segmentos se calculan donde cambia el estado, no cada N metros:** el sistema propone cortes con un algoritmo de detección de cambios sobre indicadores cada 100 m, y el profesional los confirma o mueve.

Dos capas separadas \[E\]:

- **Homogeneidad constructiva** (lenta, documental): tipo de carpeta, año de construcción o repavimentación, intervenciones anteriores, ancho de calzada. Se carga a mano o se importa; cambia rara vez.
- **Homogeneidad funcional** (por relevamiento): densidad de fisuras (% de área), baches por km y m² afectados, reparaciones, índice de conservación de pintura, condiciones geométricas (curva/recta, pendiente desde el modelo de elevación).

Método propuesto \[E\]:

1. Vector de indicadores normalizados por celda de 100 m y sentido.
2. Detección de puntos de cambio multivariada con PELT (librería abierta `ruptures`), con penalización calibrada para que ningún segmento mida menos de 200 m.
3. Se fuerzan cortes en los límites de la capa constructiva (un cambio de carpeta siempre corta).
4. Validación cruzada con el método de diferencias acumuladas, el estándar clásico de la ingeniería de pavimentos para delimitar tramos homogéneos; se usa como contraste y para explicar los cortes al comitente.
5. Clustering (k-medias o jerárquico) **después** de segmentar, solo para agrupar segmentos parecidos en «clases de estado» a efectos de informe.

**Edición manual:** el profesional arrastra un límite sobre el mapa o el perfil lineal, une o divide segmentos. Cada cambio se guarda como una nueva versión de la segmentación con autor, fecha y motivo obligatorio; la propuesta automática original nunca se borra.

## 8. Arquitectura GIS y rol de QGIS

**QGIS queda como herramienta interna del analista, no como servidor del producto:** el usuario final ve un mapa propio en MapLibre, y la potencia geoespacial vive en PostGIS y GDAL.

| Componente | Rol | Decisión |
| --- | --- | --- |
| MapLibre GL JS | Mapa web vectorial, rápido, estilos propios, sin licencia por carga | **Elegido** |
| OpenLayers | Muy completo en OGC, menos fluido para UX moderna | Descartado |
| Leaflet | Simple, raster; queda corto con miles de observaciones | Descartado |
| CesiumJS | 3D y nubes de puntos | Solo Fase 5 si hay nubes de puntos de dron |
| PostgreSQL + PostGIS | Geometrías, referenciación lineal, consultas espaciales, vector tiles dinámicos (`ST_AsMVT`) | **Elegido** |
| [PMTiles](https://protomaps.com/faq) + mapa base Protomaps | Cartografía base OSM en un solo archivo servido desde almacenamiento; Protomaps recomienda R2 por no cobrar salida \[H\]; implementación BSD-3 \[H\] | **Elegido** |
| [MapTiler](https://maptiler.com/satellite/) satélite | Capa satelital comercial; el plan gratuito es solo no comercial ([términos](https://www.maptiler.com/terms/cloud/)) \[H\] | **Elegido** (plan pago) |
| GDAL | Importar y convertir GeoTIFF, COG, KML, Shapefile, GeoPackage | **Elegido** (en workers) |
| GeoParquet | Exportación analítica de observaciones | Exportación opcional |
| GeoServer / QGIS Server | Servicios WMS/WFS | Descartados en el MVP: otro servidor Java/C++ para un caso que PostGIS + PMTiles cubre |
| QGIS Desktop + Processing | Control de calidad, análisis ad hoc, prototipado de estilos | **Uso interno**; el sistema exporta GeoPackage listo para abrir |

Capas del mapa: base vial y satelital; eje de ruta con progresivas cada 1 km (etiquetas) y 100 m (marcas); segmentos homogéneos coloreados por estado; observaciones (baches, fisuras, celdas de pintura) con iconos por tipo y color por severidad; recorrido del vehículo; fotos y video anclados a la posición. Filtros por fecha, relevamiento, tipo, severidad, estado de validación y confianza de posición. Comparación histórica con deslizador entre dos fechas o vista dividida. Exportaciones: GeoPackage, GeoJSON, KML, CSV y GeoParquet.

## 9. Drones y ortofotografía por fases

**Los drones no entran en el MVP; en la Fase 5 el sistema importa ortomosaicos ya procesados, no hace fotogrametría propia.** Procesar fotogrametría es un producto entero en sí mismo y hay buenas herramientas afuera.

| Herramienta | Tipo | Licencia y costo | Integración |
| --- | --- | --- | --- |
| OpenDroneMap / [WebODM](https://github.com/WebODM/WebODM) | Fotogrametría: ortomosaico, modelo de superficie, nube de puntos | AGPL-3.0 \[H\]; WebODM se separó recientemente de OpenDroneMap \[H\] | Usable como servicio aparte (API NodeODM) sin contaminar el código propio, siempre que no se modifique ni se enlace \[Hip: validar con abogado\] |
| Pix4D, Agisoft Metashape, DJI Terra | Fotogrametría comercial | Licencias pagas (precios no verificados en este estudio) | Las usa el proveedor de vuelos; nosotros recibimos el resultado |

Flujo de la Fase 5 \[E\]:

1. El usuario sube un GeoTIFF; un worker con GDAL lo valida (sistema de referencia, resolución) y lo convierte a **COG** (Cloud Optimized GeoTIFF).
2. El COG se publica como capa XYZ desde el almacenamiento, con un servidor de tiles dinámico (p. ej. TiTiler) o pretileado a PMTiles ráster.
3. Se registra su huella y fecha; el usuario selecciona un tramo por progresivas y ve la ortofoto recortada junto a las observaciones del video más cercano en fecha.
4. Más adelante: correr el mismo modelo de pintura sobre ortofoto (vista cenital nativa, mejor para medir áreas). WMTS de terceros se consume directamente en MapLibre.

Modelos de superficie y nubes de puntos: guardar y descargar sí; visualizar en 3D (CesiumJS) solo si un cliente lo pide.

## 10. Informes, trazabilidad, seguridad y auditoría

**Todo es inmutable y versionado: un relevamiento, una detección o un informe nunca se sobrescriben, solo se superponen nuevas versiones.** Esa propiedad es la que convierte al sistema en evidencia.

### 10.1 Modelo de datos de trazabilidad

- **Ruta → Tramo (por progresivas y sentido) → Línea de tiempo** con eventos: relevamiento, intervención (pintura aplicada, material, fecha, cuadrilla), nuevo relevamiento. Es el «gemelo digital liviano»: estado + historia + evidencia por tramo, sin modelado BIM 3D.
- **Observación automática:** video original (hash), fotograma de evidencia (hash), marca de tiempo, coordenada, progresiva, sentido, modelo y versión, resultado, confianza, nivel de confianza de posición.
- **Validación profesional:** registro separado que acepta, corrige o rechaza una observación, con autor, fecha, motivo. Nunca modifica la observación original.
- En pantalla e informe se distingue siempre «Detectado por IA» de «Validado por ‹profesional›».

### 10.2 Integridad de evidencia

SHA-256 de cada original al ingreso; bucket con bloqueo de objetos/versionado para que ni la aplicación pueda borrar originales; registro de auditoría en tabla de solo inserción con encadenado de hashes (cada fila incluye el hash de la anterior) \[E\]. Cada PDF emitido guarda su hash y la lista de evidencias que cita; se puede verificar después que no fue alterado. Opcional en Fase 4: sello de tiempo de un tercero sobre el hash del informe.

### 10.3 Informes

Estructura: identificación de ruta, progresivas y fecha; metodología (equipo, condiciones, versión de modelos, límites declarados); segmentos homogéneos; estado de fisuras, baches y pintura por segmento; mapa temático; fotos georreferenciadas con progresiva; comparación antes/después; observaciones y conclusiones del profesional; anexo con código de verificación y enlace a la evidencia original.

Generación \[E\]: plantilla HTML + CSS de impresión renderizada a PDF con Chromium sin interfaz (Playwright); mapas estáticos renderizados en servidor con el mismo estilo MapLibre; gráficos en SVG. Entregables GIS: GeoPackage con segmentos, observaciones y fotos enlazadas. Los informes se versionan (v1, v2…) y una versión emitida queda congelada.

### 10.4 Seguridad

- Organizaciones separadas con `org_id` en cada tabla + Row Level Security de PostgreSQL.
- Roles: administrador, ingeniero validador, operador de campo, lector del comitente (acceso de solo lectura a informes compartidos).
- Archivos privados; acceso solo por URL firmada de corta duración.
- Cifrado en tránsito y en reposo (por defecto en R2/B2).
- Backups: volcado diario de PostgreSQL a un proveedor distinto (B2), retención 35 días, prueba de restauración mensual. Objetivo de recuperación: pérdida máxima 24 h de metadatos, cero de originales.
- **La IA nunca escribe sobre originales:** los workers tienen credenciales de solo lectura sobre el bucket de originales.

## 11. Arquitectura tecnológica recomendada

**Un monolito modular en Python más una web en TypeScript, una sola base PostgreSQL y GPU que se alquila por segundo:** cuatro piezas operables por un equipo chico, sin microservicios.

&#91;embedded content: arquitectura recomendada · 9 componentes\]

El navegador lee mapas y evidencia directamente de R2 con URL firmadas; el servidor de aplicación nunca transporta ni decodifica video.

| Capa | Elegido | Alternativas evaluadas y motivo del descarte |
| --- | --- | --- |
| Frontend | Next.js + React + TypeScript + MapLibre GL JS; PWA | SPA pura (pierde SSR de informes compartidos); OpenLayers y Leaflet (sección 8) |
| Backend | Python + FastAPI, monolito modular (rutas, relevamientos, observaciones, informes) | Node.js: el ecosistema geoespacial y de visión es Python; dos lenguajes en el backend no aportan |
| Procesamiento | Workers Python: FFmpeg/PyAV, OpenCV, ONNX Runtime; entrenamiento en PyTorch | TensorRT directo (más rápido, pero ata a NVIDIA; se usa como proveedor de ONNX Runtime) |
| Datos | PostgreSQL + PostGIS; cola y auditoría en la misma base | Supabase (cómodo, pero no aporta nada que falte y suma un proveedor); Redis solo si aparece necesidad de caché |
| Objetos | Cloudflare R2 (caliente) + Backblaze B2 (frío y backups) | S3 (USD 23/TB·mes y salida paga) |
| GPU | Modal L4 por segundo | Cloud Run Jobs (plan B), RunPod (plan C), GPU dedicada (cara a estos volúmenes) |
| Hosting de aplicación | VPS en proveedor con PostgreSQL gestionado | Vercel (no aloja workers ni PostGIS); AWS Local Zone Buenos Aires: existe desde 2022 con instancias T3, C5, R5, G4dn y M5 ([AWS](https://aws.amazon.com/about-aws/whats-new/2022/11/aws-local-zones-buenos-aires-copenhagen-helsinki-muscat)) \[H\], pero la latencia no es crítica para este producto y el costo es mayor \[E\] |

Latencia desde Argentina: la carga de video es asíncrona y el mapa se sirve desde la red de Cloudflare, así que un servidor en EE. UU. es aceptable \[E\]. Si un comitente exige datos alojados en el país, la arquitectura se muda tal cual a la Local Zone de Buenos Aires porque todo es contenedor estándar y almacenamiento S3-compatible.

## 12. Modelo económico

**En el escenario equilibrado, 500 km/mes cuestan USD 274/mes al cumplir el primer año y USD 418/mes en régimen (36 meses de originales guardados); la GPU es apenas USD 19 de eso.** El costo crece con lo que se guarda, no con lo que se procesa. \[E sobre precios publicados\]

### 12.1 Precios unitarios usados

| Recurso | Precio | Fuente |
| --- | --- | --- |
| GPU NVIDIA L4 serverless | USD 0,000222/s | [Modal](https://modal.com/pricing?trk=public_post-text) \[H\] |
| CPU / memoria del contenedor GPU (4 núcleos, 16 GiB) | USD 0,0000131/núcleo·s y 0,00000222/GiB·s → contenedor completo ≈ USD 1,12/h | Modal \[H\] |
| Almacenamiento caliente (últimos 3 meses) | USD 0,015/GB·mes, sin costo de salida | [Cloudflare R2](https://developers.cloudflare.com/r2/pricing) \[H\] |
| Almacenamiento frío (originales > 3 meses) | USD 6,95/TB·mes; salida gratis hasta 3× lo almacenado | [Backblaze B2](https://www.backblaze.com/pricing.md) \[H\] |
| Servidor de aplicación 4 vCPU / 8 GB | ≈ USD 48/mes | \[E\] extrapolado de DigitalOcean (2 vCPU / 4 GB a USD 24, [Better Stack](https://betterstack.com/community/guides/web-servers/digitalocean-review/)) |
| PostgreSQL gestionado | desde USD 15/mes; se presupuesta USD 60 para 4 GB | [DigitalOcean](https://digitalocean.com/pricing) \[H\] / \[E\] |
| Mapa satelital comercial | planes pagos desde USD 25/mes | [G2 sobre MapTiler](https://www.g2.com/products/maptiler/pricing) \[H, fuente secundaria\] |

### 12.2 Resultado mensual (infraestructura, USD)

| Escenario | km de ruta | GPU·h | Procesamiento | Almacenamiento mes 12 | Almacenamiento mes 36 | Fijos | **Total mes 12** | **Total mes 36** | USD/km relevado | USD/km recorrido |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Económico | 100 | 1,8 | 2 | 11 | 28 | 88 | **101** | 118 | 1,01 | 0,46 |
| Económico | 300 | 5,5 | 6 | 33 | 83 | 88 | **127** | 177 | 0,42 | 0,19 |
| Económico | 500 | 9,2 | 10 | 54 | 138 | 88 | **152** | 236 | 0,30 | 0,14 |
| Económico | 1.000 | 18,3 | 21 | 108 | 276 | 88 | **217** | 385 | 0,22 | 0,10 |
| Equilibrado | 100 | 3,3 | 4 | 19 | 47 | 163 | **185** | 214 | 1,85 | 0,84 |
| Equilibrado | 300 | 9,9 | 11 | 56 | 142 | 163 | **230** | 316 | 0,77 | 0,35 |
| Equilibrado | 500 | 16,6 | 19 | 93 | 236 | 163 | **274** | 418 | 0,55 | 0,25 |
| Equilibrado | 1.000 | 33,1 | 37 | 185 | 473 | 163 | **385** | 673 | 0,39 | 0,18 |
| Premium | 100 | 23,8 | 27 | 82 | 208 | 456 | **564** | 691 | 5,64 | 2,45 |
| Premium | 300 | 71,3 | 80 | 245 | 625 | 456 | **780** | 1.160 | 2,60 | 1,13 |
| Premium | 500 | 118,8 | 133 | 408 | 1.041 | 456 | **997** | 1.630 | 1,99 | 0,87 |
| Premium | 1.000 | 237,7 | 265 | 816 | 2.082 | 456 | **1.537** | 2.803 | 1,54 | 0,67 |

Fijos por escenario \[E\]: económico USD 88 (servidor con PostgreSQL propio, mapa satelital, monitoreo); equilibrado USD 163 (agrega PostgreSQL gestionado); premium USD 456 (dos servidores, base con réplica, plan de mapas superior). La generación de informes corre en el servidor de aplicación y no suma costo variable relevante. Mapas: el mapa base vectorial (PMTiles en R2) cuesta centavos; el costo de mapas es la capa satelital.

### 12.3 Lo que no está en la tabla

- **Mantenimiento humano** \[E\]: 10–20 h/mes de desarrollo y operación (actualizaciones, monitoreo, ajustes de modelo) ≈ USD 300–1.000/mes según tarifa. Es el costo operativo mayor y conviene incluirlo en un abono de soporte.
- **Etiquetado y reentrenamiento:** 40–80 h de ingeniero vial en Fase 0 y unas 8 h por trimestre después \[E\].
- **Equipamiento de campo (inversión):** cámara de acción con GPS y soporte por vehículo; opcional, un receptor RTK (USD 2.399, sección 6).
- **Alternativa híbrida:** una PC con GPU de consumo en la oficina reemplaza la GPU en la nube (USD 19–37/mes en equilibrado), así que **no se justifica por costo** en ningún volumen estudiado; solo tendría sentido para reprocesar todo el archivo histórico con cada modelo nuevo. Un servidor dedicado con GPU como el Hetzner GEX44 se anunció a € 184/mes en 2024 ([Hetzner](https://www.hetzner.com/press-release/new-gpu-server)) \[H\], y Hetzner subió precios dos veces en 2026 ([Northflank](https://northflank.com/blog/hetzner-cloud-server-price-increases)) \[H\]: más caro que serverless a estos volúmenes.

### 12.4 Qué hace crecer los costos

1. **Retención de originales** (factor principal): cada año extra de retención en equilibrado a 500 km suma ≈ USD 72/mes (unos 10 TB más en frío). Mitigación: originales a B2 a los 3 meses, y política de retención acordada por contrato (p. ej. 6 meses después del vencimiento de la garantía).
2. **Segunda cámara y 60 fps**: duplican o triplican almacenamiento (por eso premium cuesta 3–4 veces más).
3. **Reprocesar todo el histórico** con cada versión de modelo.
4. **Muestreo más denso** que 3 m: aumenta GPU y evidencia almacenada linealmente.
5. Aumentos de precios de proveedores (Hetzner 2026 es el ejemplo) → se elige stack portable (S3-compatible, contenedores estándar).

## 13. UX/UI

**La interfaz se organiza alrededor de la ruta y su línea de tiempo, no alrededor de capas GIS:** el usuario elige una ruta, ve su estado por tramo y entra a la evidencia con dos clics.

Referencias útiles: los visores de Bentley y Esri para el patrón «mapa + panel lateral + línea de tiempo»; Cyclomedia y RoadAI para el visor de imagen sincronizado con el mapa; plataformas de inspección industrial para la bandeja de validación tipo «aprobar / corregir / rechazar».

Pantallas \[E\]:

| Pantalla | Qué resuelve | Elemento clave |
| --- | --- | --- |
| Panel principal | Estado de la red de la empresa | Km relevados en el mes, tramos críticos, validaciones pendientes, garantías por vencer |
| Mapa | Dónde está cada problema | Capas por tipo, filtros por fecha y severidad, deslizador antes/después |
| Rutas | Catálogo de rutas y ejes con progresivas | Perfil lineal tipo «diagrama de barras» por progresiva |
| Relevamientos | Alta y seguimiento | Asistente de 3 pasos: ruta y sentido → videos → confirmar |
| Carga de videos | Subir horas de video sin miedo | Subida reanudable con progreso por archivo |
| Procesamiento | Qué está pasando | Estados de la sección 5.3 en lenguaje llano, con tiempo estimado |
| Visor sincronizado | Ver la evidencia | Video a la izquierda, mapa a la derecha, cursor compartido; clic en el mapa salta al instante del video |
| Observaciones | Validar rápido | Bandeja con atajos de teclado: aceptar, corregir severidad, rechazar |
| Comparación histórica | Demostrar evolución | Mismo tramo en dos fechas lado a lado, con índice de pintura y deterioros |
| Intervenciones | Registrar la pintura aplicada | Tramo, fecha, material, espesor, cuadrilla; dispara el «estado inicial» |
| Informes | Entregar | Plantilla, vista previa, emitir versión, descargar PDF y GeoPackage |

Principios: un botón primario por pantalla con verbo concreto («Procesar 3 videos», «Emitir informe v2»); estados vacíos que explican qué hacer; nada de jerga GIS en la interfaz (se dice «tramo» y «progresiva», no «feature» ni «layer»); diferencia visual permanente entre «Detectado por IA» y «Validado».

**PWA para campo:** instalable en el teléfono, con caché offline del mapa base de la zona (extracto PMTiles) y de los tramos asignados; permite registrar intervenciones y fotos sin señal y sincroniza al volver la conectividad. La carga de video pesado se hace desde Wi-Fi o desde la oficina, no desde la ruta.

## 14. Roadmap

**El MVP comercial (Fases 0 a 4) lleva unas 30 semanas con un equipo de dos desarrolladores y un ingeniero vial a tiempo parcial** \[E\]. Las fases se solapan: el núcleo geoespacial arranca mientras la Fase 0 termina de medir.

&#91;embedded content: roadmap · 6 fases con su compuerta de salida\]

Cada fase cierra con la compuerta escrita debajo del rombo; si la Fase 0 no la cumple, se redefine el alcance antes de invertir en las siguientes.

| Fase | Depende de | Riesgo técnico principal | Criterio de aceptación |
| --- | --- | --- | --- |
| 0 · Viabilidad | Acceso a videos reales y a un ingeniero para etiquetar | Que la pintura no se pueda medir con la cámara elegida | Criterios de 4.6 alcanzados en prueba ciega; error de GPS medido contra RTK; costo por km confirmado ± 30 % |
| 1 · Núcleo geoespacial | Ejes de ruta y progresivas oficiales | Ejes oficiales incompletos o desactualizados | Una ruta cordobesa cargada, con progresivas que coinciden con mojones a ± 20 m |
| 2 · Procesamiento | Fase 1 | Telemetría GPS distinta entre cámaras | 1 h de video procesada en < 30 min; reintentos sin duplicados; cancelación funcional |
| 3 · Inteligencia artificial | Fases 0 y 2 | Desempeño menor en rutas no vistas | Métricas de 4.6 en un tramo nuevo; validación de 1 km en < 10 min |
| 4 · Trazabilidad e informes | Fase 3 | Que el formato no convenza al comitente | Un informe antes/después revisado y aceptado por un comitente o asesor técnico en un piloto |
| 5 · Drones y expansión | Fase 4 y demanda real | Formatos heterogéneos de ortofotos | Ortofoto de un tramo importada y comparada con video de fecha cercana |

## 15. Riesgos y limitaciones

**El riesgo mayor no es tecnológico sino de aceptación: que el comitente no reconozca la evidencia de video como válida.** Por eso el método y sus límites van escritos en cada informe.

| Riesgo | Probabilidad | Impacto | Mitigación |
| --- | --- | --- | --- |
| El comitente no acepta la evidencia | Media | Alto | Metodología escrita, hashes verificables, validación firmada por ingeniero, nomenclatura alineada con DNV; presentar un piloto al organismo antes de usarlo en un reclamo |
| Precisión insuficiente en fisuras finas | Alta | Medio | Declarar umbral mínimo detectable; cámara inclinada (premium) en tramos críticos |
| Pavimento mojado, sombras, sol bajo | Alta | Medio | Protocolo de captura (seco, horario), detector de condiciones que marca «no comparable» |
| Confusión cámara vs. retrorreflectómetro | Media | Alto | El informe dice explícitamente que el índice de pintura no es RL; correlación medida en Fase 0 |
| Error de progresiva | Media | Alto | Mojones como anclas, niveles de confianza A/B/C, revisión obligatoria de C |
| Licencias de modelos y datasets | Media | Alto | Solo Apache/MIT en producción; consulta legal sobre CC BY-SA y AGPL antes de Fase 3 |
| Cambios de precio o cierre de proveedor | Media | Medio | Contenedores estándar, almacenamiento S3-compatible, tres proveedores GPU equivalentes |
| Volumen de etiquetado subestimado | Media | Medio | SAM 2 como asistente; aprendizaje activo (etiquetar solo lo que el modelo duda) |
| Dependencia de una persona clave | Alta | Alto | Documentación, infraestructura como código, contrato de soporte |

Limitaciones permanentes de la técnica: no mide profundidad de baches, no mide retrorreflexión, no mide IRI ni deflexiones, y el ancho de fisura es estimado. Son cosas que el producto debe decir, no esconder.

## 16. Criterio de decisión final

| Pregunta | Respuesta |
| --- | --- |
| ¿Qué tecnologías elegiría? | TypeScript + Next.js + React + MapLibre GL JS; Python 3 + FastAPI; PostgreSQL 16+ con PostGIS; cola Procrastinate sobre PostgreSQL; FFmpeg/PyAV + OpenCV; PyTorch para entrenar y ONNX Runtime para servir; Valhalla; GDAL; PMTiles; Playwright para PDF |
| ¿Qué descartaría? | Ultralytics YOLO sin licencia, pesos SegFormer de NVIDIA, Celery/RabbitMQ/Temporal en el MVP, GeoServer/QGIS Server, microservicios, Kubernetes, GPU permanente, cualquier API de IA que cobre por imagen |
| ¿Qué construiría desde cero? | Modelo de rutas/progresivas/tramos, línea de tiempo, pipeline de video, índice de conservación de pintura, segmentación homogénea, bandeja de validación, informes, auditoría y la UX completa |
| ¿Qué reutilizaría? | Arquitecturas RF-DETR y U-Net, RDD2022 para preentrenar, SAM 2 para etiquetar, Valhalla, PostGIS, GDAL, mapa base Protomaps, QGIS para control de calidad interno |
| ¿Qué compraría o integraría? | GPU serverless (Modal; Cloud Run Jobs como respaldo), almacenamiento R2 + B2, capa satelital MapTiler, un receptor RTK para la Fase 0 |
| ¿Cómo procesaría los videos? | Asíncrono, por segmentos de 2 minutos, muestreando por distancia (cada 3 m), descartando fotogramas inservibles, en lotes sobre GPU L4 efímera, con resultados idempotentes por versión de modelo |
| ¿Qué infraestructura contrataría? | Un servidor de aplicación (4 vCPU / 8 GB), PostgreSQL gestionado con backups, R2 para datos calientes, B2 para originales fríos y backups, GPU por segundo. Datos maestros en un único proveedor S3-compatible para poder mudarse |
| ¿Cómo manejaría las colas? | Tabla de trabajos en PostgreSQL con bloqueo `SKIP LOCKED`, arrendamientos con renovación, reintentos exponenciales, claves de idempotencia y estados visibles; un despachador envía los trabajos GPU a Modal |
| ¿Qué modelos de IA usaría al inicio? | RF-DETR-Seg Medium (baches, fisuras, parches, símbolos) y U-Net (pintura), ambos ajustados con datos de Córdoba; SAM 2 solo para etiquetar |
| ¿Cuánto cuesta operar 500 km/mes? | Equilibrado: ≈ USD 274/mes de infraestructura al año y ≈ USD 418/mes con 36 meses de originales; más USD 300–1.000/mes de mantenimiento humano \[E\] |
| ¿Cómo garantizar la escala a 1.000 km? | Todo lo variable es elástico: GPU escala a cero y en paralelo por segmento; almacenamiento sin límite práctico; el servidor de aplicación no procesa video. A 1.000 km el costo sube a ≈ USD 385–673/mes; el cuello de botella real serán las horas de validación del ingeniero, que se atacan con aprendizaje activo y validación por excepción |
| ¿Qué desarrollaría primero? | Fase 0 con videos reales y el índice de pintura (el indicador que vende), luego núcleo de rutas y progresivas, carga y procesamiento, y la comparación antes/después antes que cualquier función avanzada |

**Sobre el valor de USD 50.000:** se justifica por el diseño de un sistema de evidencia contractual (no un detector de baches genérico), por el dataset propio cordobés, que es un activo que la competencia no tiene, y por un costo de operación de centavos por kilómetro, que hace que el producto se pague con un solo reclamo evitado \[Hip: depende del monto típico de los reclamos\].

## 17. Fuentes

Todas consultadas el 2 de diciembre de 2026.

- Xweather RoadAI — https://www.xweather.com/roadai
- Caso Dirección de Rutas de Dinamarca — https://www.xweather.com/customers/vejdirektoratet-roadai-smartphone-ai-versus-lcms
- TII Irlanda, RoadAI y relevamiento nacional — https://tii.ie/media/1k2ban1n/vaisala-road-ai.pdf · https://websitecms.tii.ie/en/news/press-releases/tii-s-new-transformative-approach-to-nrn-condition-data-collection/
- Piloto RoadAI, Louth County Council — https://tii.ie/media/fygpezsc/louth-co-co-road-ai-pilot-in-county-louth.pdf
- Adquisición de RoadBotics por Michelin — https://cs.cmu.edu/news/2022/michelin-acquires-roadbotics
- Adquisición de Blyncsy por Bentley — https://www.bentley.com/news/bentley-systems-itwin-ventures-acquires-blyncsy-breakthrough-innovator-in-ai-services-for-transportation-operations-and-maintenance/
- Bentley y Google Imagery Insights — https://www.bentley.com/news/bentley-systems-partners-with-google-to-improve-infrastructure-through-asset-analytics/
- Cyclomedia, demarcación — https://www.cyclomedia.com/sites/default/files/2024-03/US-%20Pavement%20Striping%20Condition%20Assessment%20Factsheet.pdf
- iRAP AiRAP — https://irap.org/airap-automation-for-australian-road-safety-final-results/ · https://irap.org/?p=48275
- Ramboll RST — https://www.ramboll.com/rst?la=en
- MnDOT, demarcación con VideoLog — https://rosap.ntl.bts.gov/view/dot/87550/dot\_87550\_DS1.pdf
- TxDOT Yoakum — https://www.txdot.gov/about/programs/innovative-transportation/innovative-transportation-in-texas/txdots-innovation-catalog/using-ai-machine-learning-assess-pavement-markings.html
- Evaluación de pavimentos en Argentina (Mezzelani) — https://apcarreteras.org.py/wp-content/uploads/2024/10/14\_Ing.-Gustavo-Mezzelani.pdf
- RDD2022 — https://arxiv.org/abs/2209.08538 · https://datasetninja.com/road-damage-detector · https://doaj.org/article/e1eae055bd7b4891b7418b49890bcca2
- CeyMo — https://export.arxiv.org/abs/2110.11867
- Licencia Ultralytics — https://www.ultralytics.com/license
- RF-DETR, licencias y benchmarks — https://roboflow.com/model-licenses/rf-detr · https://github.com/yozer/rf-detr
- SegFormer, pesos no comerciales — https://huggingface.co/LibreYOLO/LibreSegformerb2-sem
- SAM 2 y SAM 3 — https://ai.meta.com/blog/segment-anything-2/ · https://roboflow.com/model-licenses/segment-anything-3
- Profundidad monocular — https://arxiv.org/pdf/2501.05147 · https://isprs-archives.copernicus.org/articles/XLVIII-4-W14-2025/291/2025/isprs-archives-XLVIII-4-W14-2025-291-2025.pdf
- EN 1436, métodos de retrorreflexión — https://multimedia.3m.com/mws/media/1907876O/3m-reflectivitytest-brochure-es.pdf
- Mapillary, licencias — https://help.mapillary.com/hc/en-us/articles/115001770409
- Modal, precios — https://modal.com/pricing
- Cloud Run Jobs con GPU — https://docs.cloud.google.com/run/docs/configuring/jobs/gpu
- RunPod Serverless — https://runpod.io/product/serverless
- Cloudflare R2, precios — https://developers.cloudflare.com/r2/pricing
- Backblaze B2, precios — https://www.backblaze.com/pricing.md
- DigitalOcean — https://digitalocean.com/pricing · https://betterstack.com/community/guides/web-servers/digitalocean-review/
- MapTiler — https://maptiler.com/satellite/ · https://www.maptiler.com/terms/cloud/ · https://www.g2.com/products/maptiler/pricing
- Protomaps / PMTiles — https://protomaps.com/faq
- Hetzner GPU y aumentos 2026 — https://www.hetzner.com/press-release/new-gpu-server · https://northflank.com/blog/hetzner-cloud-server-price-increases
- AWS Local Zone Buenos Aires — https://aws.amazon.com/about-aws/whats-new/2022/11/aws-local-zones-buenos-aires-copenhagen-helsinki-muscat
- GoPro GPMF — https://github.com/gopro/gpmf-parser
- Valhalla — https://github.com/Valhalla/valhalla
- Emlid Reach RX2 — https://www.dronenerds.com/collections/best-sellers/products/emlid-reach-rx2-all-band-rtk-gnss-receiver
- WebODM — https://github.com/WebODM/WebODM
