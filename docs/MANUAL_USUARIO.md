# Manual de Usuario

Guía operativa por rol y referencia completa de todas las pantallas de la plataforma.

---

## 1. Roles del sistema y credenciales locales

El acceso es por correo y contraseña (Supabase Auth) con aislamiento por organización mediante Row Level Security (RLS).

| Rol (`organization_members.role`) | Perfil habitual | Qué puede hacer |
| --- | --- | --- |
| **`operator`** | Operador de campo / carga | Crear relevamientos sobre rutas existentes, subir videos y `.gpx`, usar carga en lote (sin crear rutas), cargar mojones de referencia del relevamiento, disparar/cancelar/reprocesar corridas y descargar videos rotulados. |
| **`validator`** | Ingeniero validador | Todo lo del operador más validar observaciones (**Confirmar / Corregir / Rechazar**). Ve mapas, reproductor, línea de tiempo e informes, pero no crea ni edita borradores de informe. |
| **`admin`** | Administrador de la organización | Todo lo anterior más el catálogo (rutas, eje, mojones de ruta, obras de demarcación y garantías), **crear, editar y emitir informes inmutables**, compartir informes ya emitidos con comitentes y aprobar la licencia de modelo de una corrida en **`/admin/licencias`**, con motivo obligatorio que queda registrado con autor y fecha. |
| **`client_reader`** | Lector del comitente | **Solo lectura restringida:** únicamente ve el acceso acotado del panel, los informes emitidos compartidos con su email (`/informes`, `/informes/[id]`) y la verificación SHA-256 (`/verificar`). No accede a rutas, relevamientos ni videos internos. |
| **`viewer`** | Lector interno | Solo lectura dentro de la organización: no crea, sube, procesa ni valida. |

Si el usuario pertenece a varias organizaciones, elige la **organización activa** con el selector del encabezado de `/panel`. El rol y los datos de cada pantalla son los de esa organización. Los permisos los impone la base de datos (RLS y funciones), no solo la interfaz.

**Usuarios semilla en entorno local** *(nunca usar en la nube)*:
- **Administrador / piloto:** `piloto@vial.local` / `Piloto2026!`
- **Lector del comitente:** `comitente@vial.local` / `Comitente2026!`

---

## 2. Flujo paso a paso por rol

### 2.1 Operador que sube videos
1. Iniciar sesión en `/login` y verificar en `/panel` que la organización activa esté asignada.
2. Si se releva un solo video: entrar a **«+ Nuevo relevamiento»** (`/relevamientos/nuevo`). Es un asistente de 4 pasos, con **«Atrás»** y **«Siguiente»**:
   - **1 · Recorrido:** ruta, sentido y fecha.
   - **2 · Archivos:** arrastrar el video (o los capítulos) y el `.gpx` juntos en la misma zona. Cada archivo muestra su nombre original, la duración y un tilde verde al terminar de subir. Si se corta la red, **Reanudar** sigue desde donde quedó.
   - **3 · Mojones (opcional):** si se vio un cartel de km en el video, frenar el video frente al cartel, escribir el km y tocar **«Usar este instante»**; aparece una miniatura para confirmar. **«+ Agregar otro mojón»** suma un segundo cartel.
   - **4 · Procesar:** resumen de 3 líneas y botón **«Procesar»**.
   Si se relevan varios videos juntos: entrar a **«Carga en lote»** (`/relevamientos/lote`).
3. Mientras se analiza, una barra única muestra el porcentaje, el tiempo restante estimado y el estado (**Subido**, **Preparando**, **Analizando**, **Listo**). Se puede cerrar la página: el análisis sigue solo.
4. Al terminar aparece **«Listo: N deterioros para revisar»** con el botón **«Ver resultados»** (o «no se detectaron deterioros» si fueron 0). Los avisos que piden una acción aparecen ahí mismo, en lenguaje simple, con el botón de la acción.
5. El **video rotulado** (copia con la progresiva escrita en pantalla) ya no se genera siempre: se pide con **«Generar video rotulado»** y la ficha avisa cuando está listo para descargar.

### 2.2 Ingeniero que valida
1. Abrir el relevamiento en `/relevamientos/[id]` y verificar los banners de estado (resultado simulado o revisión legal `internal_review`) y el **Resumen de calidad GPS**.
2. Ingresar a **«Ver resultados y mapa»** (`/relevamientos/[id]/resultados`).
3. Revisar las detecciones junto al **Reproductor con superposición y minimapa** y el mapa MapLibre.
4. Usar el panel **«Revisión de deterioros»** (arriba de todo en resultados). Las detecciones pendientes están en tres bandejas según la confianza de la detección, cada una con su contador:
   - **Alta** (casi siempre correctas): grilla de miniaturas con la caja dibujada, todas premarcadas como confirmadas. Un clic desmarca las incorrectas y el doble clic abre el detalle. **«Confirmar las N marcadas»** se habilita recién al recorrer la grilla hasta el final. Las desmarcadas no se descartan: quedan pendientes para revisarlas de a una.
   - **Media** y **Baja**: revisión rápida de a una, con imagen grande (clic para acercar), clase, confianza, km y un video de 2 s alrededor del momento. Teclas: **C** confirma, **D** descarta, **1–4** cambian la clase (fisura longitudinal, transversal, piel de cocodrilo, bache) y las flechas navegan. En el celular: deslizar a la derecha confirma, a la izquierda descarta. Avanza sola a la siguiente.
   - **Zonas**: detecciones seguidas de la misma clase a menos de 15 m (configurable). Se decide mirando 4 fotos (inicio, medio, fin y la de mayor confianza) y la decisión se registra en cada detección.
   - **Por kilómetro**: tocando un km en el mapa o en la tira de colores, las bandejas se filtran a ese tramo.
   - **«¿Cómo se calcularon las bandejas?»** muestra los umbrales: Alta desde la confianza en que al menos el 90 % se confirmó; Baja por debajo de donde se confirma menos de la mitad (mínimo 30 validaciones; si no hay, 0,50 y 0,35).
   También se puede seguir validando de a una en la ficha (**Confirmar**, **Corregir** o **Rechazar**). Al validar el 100 %, la corrida pasa sola a **`Finalizado`**.
5. Si no se quiere revisar todo, **«Cerrar revisión»** pasa lo que falta a **«No revisado»** (no es «descartado»), pide confirmación, registra quién y cuándo, y la corrida pasa a **`Finalizado`**. Lo «No revisado» no entra en el informe ni en el dataset. Pueden hacerlo admin y validador.
6. Si hace falta corregir el kilometraje, volver al paso **3 · Mojones** de `/relevamientos/[id]` (o al editor completo en «Detalles técnicos») y guardar una nueva versión de calibración (`v2`, sin perder las observaciones ni validaciones).
7. Analizar el cruce soporte ↔ pintura en **Línea de tiempo y antes/después** (`/rutas/[id]/linea-tiempo`) y pedirle al administrador el **borrador de informe** del tramo (solo el admin crea borradores en `/informes`).

### 2.3 Administrador
1. Mantener el catálogo de rutas, ejes viales y mojones en `/rutas` y `/rutas/[id]`.
2. Registrar obras de pintura y sus fechas de garantía en `/demarcacion`.
3. Si las corridas del período usan un modelo en `internal_review`, aprobar su licencia en **`/admin/licencias`** escribiendo el motivo (por ejemplo, el dictamen legal). Queda registrado quién, cuándo y por qué.
4. Crear y revisar borradores en `/informes` y `/informes/[id]`. Cada página del borrador lleva la marca de agua «BORRADOR». Verificar que no haya resultados simulados ni modelos `internal_review` y presionar **«Emitir versión final (inmutable)»**.
5. Compartir cada informe **ya emitido** con el email del usuario `client_reader` del comitente (los borradores no se pueden compartir).

### 2.4 Lector del comitente (`client_reader`)
1. Iniciar sesión en `/login` con su cuenta de comitente.
2. En `/panel` verá únicamente las opciones **«Ver informes compartidos»** y **«Verificar SHA-256»**.
3. Abrir `/informes`, seleccionar el informe compartido y descargar el **PDF emitido**.
4. Para comprobar la integridad de cualquier video original, fotograma o PDF recibido, ingresar a `/verificar` (no requiere iniciar sesión), arrastrar el archivo o pegar su hash `SHA-256` y confirmar la coincidencia oficial.

---

## 3. Referencia de pantallas

### 3.1 Inicio de sesión (`/login`) y Panel principal (`/panel`)
- **`/login`:** acceso con email y contraseña.
- **`/panel`:** muestra la organización y usuario activos, accesos directos a todos los módulos (o solo a informes y verificación si el usuario es `client_reader`), los últimos 5 relevamientos y los límites técnicos declarados.

### 3.2 Relevamientos (`/relevamientos`, `/relevamientos/nuevo`, `/relevamientos/[id]`)
- **`/relevamientos`:** listado histórico de relevamientos de la organización con ruta, sentido, fecha y rango de progresivas.
- **`/relevamientos/nuevo`:** paso 1 del asistente (ruta, sentido y fecha). Lo demás (progresivas estimadas, cámara, fuente GPS, desfase) toma valores por defecto y se ajusta en «Detalles técnicos».
- **`/relevamientos/[id]`:** asistente de 4 pasos (`?paso=1…4` abre un paso puntual) o, si ya se procesó, el estado del análisis con avisos accionables y el resultado.
  - **Avisos:** solo los que piden una acción: video sin hora de grabación (revisar el mapa y ajustar el desfase), GPX que no coincide con la hora del video (botón para usar el desfase sugerido y volver a procesar), cortes de GPS (ver el mapa), análisis interrumpido (Reintentar), falta el GPX, y video que no es el original del teléfono (nombre terminado en `_km`, o sin hora de grabación y recodificado): se sugiere subir el original sin procesar.
  - **Detalles técnicos** (plegable; cerrado por defecto, abierto para admin): `SHA-256`, modelo, versión, umbral, licencia, cobertura GPS, cortes, desfase, fotogramas por tramo, descartes, caché, bucket, historial de la corrida, umbrales de desenfoque/exposición, editor completo de mojones (factor `f`, confianza, ubicación por coordenada) y versiones de calibración.
  - **Volver a procesar** usa siempre el modelo real cargado y crea una corrida nueva con otra versión de proceso, sin borrar la anterior.

### 3.3 Carga en lote (`/relevamientos/lote`)
Permite procesar varios videos de una misma jornada en una sola operación:
1. Seleccionar múltiples archivos `.mp4`/`.mov` y `.gpx`.
2. El sistema los empareja automáticamente por solapamiento horario (leyendo `com.apple.quicktime.creationdate` o átomo `mvhd`) o, si no tienen fecha embebida, por orden alfabético.
3. Editar manualmente cualquier par si hace falta, marcar **«Usar el mismo sentido para todos»**, cargar **Mojón A** y **Mojón B** (opcionales) por cada par y revisar el **Resumen antes de procesar** antes de crear y encolar todos los relevamientos.

### 3.4 Mojones de referencia (paso 3 del asistente y editor completo en «Detalles técnicos» de `/relevamientos/[id]`)
Ubicado dentro de la ficha del relevamiento, entre el GPX y el disparo de procesamiento:
1. Elegir **sentido** (`ascendente` o `descendente`).
2. En **Mojón A**: ingresar el km del cartel, ubicar el instante en el video (`mm:ss`) y tocar **«Usar este instante»** (captura el fotograma de confirmación y registra su `SHA-256`) más los metros adelante del vehículo si aplica. Como alternativa secundaria se puede ubicar por lat/lon o clic en el mapa.
3. Opcionalmente activar **Mojón B** con el mismo procedimiento.
   - Con **1 mojón**: calcula `km(t)` con factor `f = 1` y asigna **Confianza `C`**.
   - Con **2 mojones**: calcula el factor de escala `f = |kmB − kmA| / |dB − dA|` y asigna **Confianza `B`** entre A y B (y `C` si se extrapola o si la hora del video fue supuesta por falta de `creation_time`).
   - Emite advertencias si `f` se aleja de `0,95–1,05` o si los mojones difieren más de `50 m` respecto a los mojones cargados en la ruta. Si detecta un desfase horario probable, lo muestra pero **nunca lo aplica solo** (requiere clic en **«Aplicar desfase sugerido»**).
4. Al presionar **«Guardar referencia de progresivas»** luego de haber procesado, crea una nueva versión inmutable (`v2`, `v3`…) y recalcula `frame_chainage_versions` en segundo plano sin alterar las observaciones ya registradas.

### 3.5 Resultados y mapa (`/relevamientos/[id]/resultados`)
- Muestra avisos visibles según la corrida: *«Resultado simulado – no es una detección real»* (cuando usó `MockDetector`) o estado de licencia `internal_review`.
- **Mapa MapLibre GL JS** sobre mapa base OpenFreeMap con la traza `track_geom` y todas las observaciones coloreadas por clase.
- **Filtros** por clase, estado de validación y confianza mínima, más lista ordenada por progresiva estimada.
- Botones **«Exportar CSV»** y **«Exportar GeoJSON»** para llevar los datos a QGIS u otras herramientas GIS.

### 3.6 Reproductor con superposición y minimapa (`VideoOverlayPlayer` en `/relevamientos/[id]/resultados`)
En la cabecera de la pantalla de resultados:
- Reproduce el video con una **capa en vivo (HUD)** sincronizada que muestra la progresiva actual (`km XX+XXX`), ruta, sentido, nivel de confianza y hora local (o *«Sin posición GPS»* en tramos sin cobertura).
- Incluye una **barra temporal interactiva** con marcadores clicables para saltar directo a cada **km entero**, a **Mojón A / B** o a cualquier **observación**.
- Sincroniza en paralelo un **minimapa MapLibre** que sigue la posición del vehículo cuadro a cuadro.

### 3.7 Validación profesional (ficha de observación en `/relevamientos/[id]/resultados`)
Al seleccionar un punto en el mapa, en la lista o en la barra del reproductor se abre su tarjeta de evidencia:
- Muestra el fotograma firmado del bucket privado `survey-frames` con el **recuadro SVG de detección** superpuesto, la **confianza de la detección** (no es severidad), coordenadas, progresiva y `SHA-256`.
- **Medidas estimadas de apoyo** (recuadro celeste): solo aparecen si en ese fotograma se ven las dos líneas del carril (eje y borde). Bache: diámetro aproximado; fisuras: largo aproximado; piel de cocodrilo: área y % del carril. Todas dicen «estimado ± N %». Nunca se estima profundidad ni ancho de fisura.
- Botones de decisión profesional (append-only en `observation_validations`):
  - **Confirmar:** aprueba la clase propuesta por la IA. La **severidad visual** (baja, media o alta) es opcional y empieza en «Sin asignar»: el sistema ya no la deduce de la confianza. Debajo está la **Guía de severidad** de la clase (desplegable), con los criterios y lugar para fotos de ejemplo. El PDF del informe no incluye severidad.
  - **Corregir:** permite reasignar la clase entre las 6 categorías del catálogo (`fisura_longitudinal`, `fisura_transversal`, `piel_de_cocodrilo`, `bache`, `parche`, `demarcacion_desgaste`), cambiar severidad y documentar el motivo.
  - **Rechazar:** descarta un falso positivo dejando nota técnica obligatoria.
- Conserva el historial completo de decisiones, con el **método** de cada una (Individual, Grilla, Zona o Cierre de revisión), y pasa automáticamente la corrida a **`Finalizado`** al validar el 100% de las observaciones.
- En el informe, las zonas validadas en bloque aparecen como **tramos** (km de inicio y fin) y el anexo lista el método de cada validación.

### 3.8 Rutas, ejes y mojones (`/rutas` y `/rutas/[id]`)
- **`/rutas`:** catálogo de rutas de la organización (código, nombre, jurisdicción) y alta de nuevas rutas.
- **`/rutas/[id]`:**
  - Importación del eje vial en formato **GeoJSON, KML o GPX** (por ejemplo exportado desde Overpass Turbo / OpenStreetMap) y visualización en mapa.
  - Carga de mojones conocidos manualmente o por **CSV** (`km,lat,lon,label`).
  - Permite que PostGIS proyecte los puntos del relevamiento sobre el eje (`ST_LineLocatePoint`), detecte el sentido (`ascendente` / `descendente`) y marque puntos fuera de eje (> `30 m`, configurable).

### 3.9 Demarcación y garantías (`/demarcacion`)
- Alta y listado de obras de demarcación horizontal: ruta, sentido, tramo `km_from`–`km_to`, tipo (`borde`, `eje`, `otras`), material, fecha de ejecución, fecha de fin de garantía y responsable.
- **Vinculación automática:** cada relevamiento coincidente en ruta, sentido, rango de progresivas y fecha dentro de vigencia queda enlazado automáticamente a la garantía.
- Filtros rápidos en el panel: **Todas**, **Vigentes**, **Por vencer (≤ 90 días)** y **Sin relevamiento posterior**.

### 3.10 Línea de tiempo (`/rutas/[id]/linea-tiempo`)
- Matriz lineal de **tramos de 100 metros × fechas** de relevamiento sobre la ruta seleccionada.
- Al hacer clic en una celda se abre el detalle del tramo en esa fecha: conteo de observaciones por clase y estado de validación, más la **continuidad visible estimada de pintura** generada por el segmentador clásico (`Método clásico (umbral de color) – estimación visual`).
- **Índice de condición** (0–100, 100 = sin deterioros) en cada celda, junto a la continuidad de pintura: verde Bueno (≥ 70), ámbar Regular (40–70), rojo Malo (< 40). Solo usa observaciones validadas; cada una descuenta según clase × severidad asignada × extensión. «Parcial» indica observaciones sin severidad asignada. Si hay medidas de fisuras, el detalle muestra los metros de fisura cada 100 m (estimado).
- Modo de comparación entre dos fechas que destaca automáticamente los **tramos críticos donde la pintura empeoró y existe deterioro del soporte (pavimento)**.

### 3.11 Comparador antes/después (en `/rutas/[id]/linea-tiempo`)
- Dentro de la vista de línea de tiempo, permite seleccionar un tramo de `100 m` y dos fechas distintas para comparar visualmente sus fotogramas más cercanos a la misma progresiva.
- Ofrece dos modos de visualización: **Lado a lado** y **Deslizador** superpuesto.
- Muestra una alerta automática cuando la distancia geográfica entre ambos fotogramas supera los `10 m` (configurable).

### 3.12 Informes defendibles (`/informes` y `/informes/[id]`)
- **`/informes`:** (solo admin) creación de borradores eligiendo ruta, rango de km, período y trabajo de demarcación asociado; listado de informes emitidos y borradores.
- **`/informes/[id]`:**
  - Descarga del **PDF** generado con `pdf-lib`, que incluye resumen del tramo, límites técnicos declarados, observaciones validadas, análisis de pintura y tabla de hashes `SHA-256` de videos originales y fotogramas citados.
  - Los borradores llevan marca de agua; si el período incluye corridas simuladas (`mock`) muestra marca de agua diagonal **`CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA`** y el sistema **bloquea emitirlo** como versión final. También bloquea la emisión si existen detecciones de modelos en estado `internal_review`.
  - Botón **«Emitir versión final (inmutable)»** (solo administrador): congela el contenido, asigna número de versión (`v1`, `v2`…) y guarda el `SHA-256` del PDF emitido.
  - Sección **«Compartir con lector del comitente (solo lectura)»**: habilita por email el acceso restringido del informe al usuario `client_reader`.

### 3.13 Verificación pública (`/verificar`)
- Pantalla pública accesible **sin iniciar sesión**.
- Permite **arrastrar o seleccionar un archivo** (su `SHA-256` se calcula localmente en el navegador, sin subir el archivo) o **pegar un hash SHA-256** de 64 caracteres hexadecimales y presionar **«Verificar hash»**.
- Consulta la función pública `verify_evidence_hash` manteniendo privacidad estricta: confirma si el hash está registrado como video original inmutable, fotograma de evidencia o informe emitido y muestra su fecha de registro, **sin exponer nunca** coordenadas, nombre de ruta, organización ni contenido del documento.
