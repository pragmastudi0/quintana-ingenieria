# Guía de prueba completa — Etapa 1 (Entorno local)

Esta guía resume los comandos exactos para levantar el sistema completo en local y probarlo paso a paso con tu video real del iPhone y su archivo GPX.

---

## 1. Requisitos y comandos para levantar todo

Asegurate de tener abierto **Docker Desktop** y trabajá siempre dentro de `/Users/gaspar/quintana-ingenieria`.

1. **Terminal 1 — Base de datos Supabase local + Aplicación Web (`localhost:3000`):**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria
   ./scripts/dev-local.sh
   ```
   - Levanta PostgreSQL + PostGIS (`54522`), Storage/Auth (`54521`), Studio (`54523`) y Next.js en `http://localhost:3000`.
   - Aplica migraciones y seed local con usuario piloto listo para usar:
     - **Email:** `piloto@vial.local`
     - **Contraseña:** `Piloto2026!`

2. **Terminal 2 — Worker de procesamiento en Docker:**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria
   ./scripts/run-worker-docker.sh
   ```
   - Se conecta automáticamente al Supabase local (`host.docker.internal:54521` / `54522`).
   - Por defecto corre sin modelo ONNX configurado (`MODEL_PATH` vacío), por lo que usa **`MockDetector`** y marca todas las corridas como **«Resultado simulado – no es una detección real»**.
   - Si querés probar con un modelo ONNX exportado (`.onnx` + `.json`), exportá antes:
     ```zsh
     export MODEL_PATH=/ruta/dentro/del/contenedor/modelo.onnx
     ```

3. *(Opcional)* **Verificación automática E2E de punta a punta:**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria/worker
   uv run python ../scripts/e2e-etapa1.py
   ```

---

## 2. Paso a paso para probar con el video del iPhone + GPX

1. Ingresá a `http://localhost:3000/login` con `piloto@vial.local` / `Piloto2026!`.
2. En el panel tocá **«+ Nuevo relevamiento»**:
   - Elegí o creá la ruta (ej. `RP-34`).
   - Cargá progresivas estimadas desde/hasta (ej. `10.000` → `14.500`), sentido y fecha.
   - En fuente de GPS dejá **`GPX paralelo (iPhone / principal)`** y desfase **`0`**.
3. En la pantalla del relevamiento:
   - **Paso 2 (Videos):** seleccioná o arrastrá el `.MOV` o `.MP4` (si cortás el Wi-Fi / pausás y volvés a tocar **Reanudar**, TUS continúa desde el último fragmento de 6 MiB sin empezar de cero).
   - **Paso 2b (GPS y umbrales):** subí el `.gpx` grabado en paralelo. Si querés, abrí *«Configurar umbrales de desenfoque y exposición»* para ajustar el filtro de nitidez/brillo.
   - **Paso 3:** tocá **«Iniciar procesamiento»**.
4. Esperá el avance en vivo (polling cada 2 s) hasta que pase a **`Revisión pendiente`** (o **`Error no recuperable`** si faltara un archivo en Storage).
5. Tocá **«Ver resultados y mapa»** para abrir `/relevamientos/<id>/resultados`.
6. Revisá el mapa, filtrá por clase/estado/confianza, validá observaciones (**Confirmar**, **Corregir** o **Rechazar** con comentario) y descargá **CSV** y **GeoJSON**. Cuando todas estén validadas, la corrida pasará automáticamente a **`Finalizado`**.

---

## 3. Qué mirar en cada pantalla y valores normales

- **Pantalla de relevamiento (`/relevamientos/<id>`):**
  - *Corrida activa:* `En cola` → `Archivo validado` (verás SHA-256) → `Procesando` por tramos de 2 min → `Revisión pendiente`.
  - *Resumen de calidad GPS y fotogramas:*
    - Con video original de iPhone y GPX paralelo en movimiento (~50–80 km/h): **muestreo cada 3 m** (~330 fotogramas por km, ~3.300 en 10 km / 10 min), **cobertura GPS 90–100%**, cortes máximos típicos **1–3 s** (salvo túneles o pausas del tracker).
    - Descartes: es normal que descarte algunos fotogramas al inicio/semáforos (**detenido < 3 km/h**) o por sombras/desenfoque si los hay.
    - Espacio ocupado: mientras detecta, los fotogramas quedan en **caché local** (`~300–400 KB/fotograma` en 1080p, `~1,0–1,8 MB/fotograma` en 4K). Al terminar la detección, el bucket `survey-frames` contiene **únicamente los fotogramas de evidencia** de las observaciones agrupadas y la caché local queda limpia (`0 B`).
- **Pantalla de resultados (`/relevamientos/<id>/resultados`):**
  - Debe verse el banner **«Modelo en prueba – resultados no validados»** y, con detector simulado, **«Resultado simulado – no es una detección real»**.
  - Las progresivas siempre dicen `(estimada)` y la confianza espacial es `B`, `C` o `none` (nunca `A`).
  - Clic en un punto del mapa selecciona esa observación y abre su fotograma con el recuadro de detección dibujado.

---

## 4. Cómo diagnosticar y ajustar el desfase del GPS

El worker compara el rango horario real del video contra el rango UTC del `.gpx` y muestra una alerta automática en la tarjeta de la corrida cuando detecta un problema:

1. **«El GPX no coincide con el horario del video» (alerta roja):**
   - Los relojes o las fechas del video y del GPX no se solapan; el worker usa 1 fotograma/s sin inventar coordenadas (`0%` cobertura).
   - Mirá **Rango del video**, **Rango del GPX** y **Desfase sugerido para alinearlos (en segundos)** en la alerta.
   - Copiá ese valor (o afiná en pasos de pocos segundos) en **Desfase (s)** dentro de **Paso 2b**, tocá **Guardar desfase** y luego **Reprocesar** en la corrida.
2. **Video sin fecha embebida (`creation_time` ausente, p. ej. `.MP4` recodificado como `RP3404-1-km.mp4`):**
   - El worker avisa explícitamente que alineó `t = 0` del video con el inicio del GPX (+ capítulos previos + desfase aplicado) y marca confianza espacial `C`.
   - Si notás en el mapa que el vehículo arrancó grabar N segundos después que el tracker GPX, ingresá **`+N`** en **Desfase (s)**, guardá y reprocesá. Si el GPX empezó después que el video, usá **`-N`**.
3. **«Solapamiento parcial» (alerta amarilla):**
   - Parte del video quedó sin cobertura GPX (el tracker se apagó antes o se prendió después). Los tramos cubiertos muestrean cada 3 m y los no cubiertos caen a 1 s sin mapa.

---

## 5. Limitaciones conocidas de la Etapa 1

- **Detector simulado por defecto (`MockDetector`):** mientras no se entrene/cargue un modelo real en `MODEL_PATH`, las detecciones son deterministas y simuladas para validar el flujo completo (nunca se mezclan con resultados reales).
- **Sin clase `parche` automática:** el primer modelo real cubre `D00` (fisura longitudinal), `D10` (fisura transversal), `D20` (piel de cocodrilo) y `D40` (bache). Podés reclasificar manualmente a `parche` o `demarcacion_desgaste` durante la validación.
- **Métricas físicas excluidas:** la plataforma **no** mide profundidad de baches, IRI ni retrorreflexión reglamentaria (EN 1436).
- **Progresivas estimadas:** las progresivas se interpolan por distancia GPS (`chainage_is_estimated = true`), sin calibración por mojones ni ejes oficiales (Etapa 2/3).
- **Entorno local:** todo corre contra Supabase local, Docker y `localhost:3000`; la lista de pasos para publicar en Supabase Cloud, Vercel y Modal GPU está en [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md).

---

## 6. Etapa 2 — Trazabilidad en el tiempo, rutas, garantías e informes

### Qué podés probar en Etapa 2

1. **Rutas, eje y mojones (`/rutas`):**
   - Creá una ruta (ej. `RP 34`) e importá su eje en **GeoJSON, KML o GPX** (ver sección 6.1 para bajar una ruta real desde OpenStreetMap).
   - Cargá mojones conocidos a mano o mediante **CSV** con formato:
     ```csv
     km,lat,lon,label
     10.000,-31.42050,-64.18800,Mojón km 10
     12.000,-31.40500,-64.18800,Mojón km 12
     ```
   - Cuando proceses un relevamiento con GPS sobre esa ruta, las progresivas calibradas entre ≥ 2 mojones quedan con confianza **B** (nunca A), sin mojones con confianza **C**, se detecta el sentido (`ascendente` / `descendente`) y los puntos a más de 30 m (configurable) quedan marcados fuera de ruta sin progresiva.
2. **Trabajos de demarcación y garantías (`/demarcacion`):**
   - Cargá una obra (`ruta`, `sentido`, `km_from–km_to`, tipo `borde`/`eje`/`otras`, material, `ejecución`, `fin de garantía`, responsable).
   - Todo relevamiento cuyo tramo, sentido y fecha caigan dentro de la garantía se vincula automáticamente; en el panel podés filtrar **Vigentes**, **Por vencer (≤ 90 días configurable)** y **Sin relevamiento posterior**.
3. **Línea de tiempo y antes/después (`/rutas/<id>/linea-tiempo`):**
   - Visualizá el perfil lineal (**tramos de 100 m × fechas**), hacé clic en una celda para abrir el detalle (observaciones por clase/validación + **continuidad visible estimada** de pintura), compará dos fechas detectando los tramos críticos donde la **pintura empeoró y hay deterioro de pavimento**, y usá el comparador **Lado a lado / Deslizador** con alerta si los fotogramas están separados más de `10 m` (configurable).
4. **Informes defendibles (`/informes`) y rol lector del comitente (`client_reader`):**
   - Creá un borrador, descargá el PDF y verificá los límites técnicos declarados y los SHA-256 de videos/fotogramas.
   - Si el período incluye resultados simulados (`mock`), el PDF lleva marca de agua diagonal **`CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA`** y el sistema bloquea emitirlo como versión final.
   - Compartí un informe por email con `comitente@vial.local` (contraseña local: `Comitente2026!`), iniciá sesión con ese usuario y comprobá que ve únicamente los informes compartidos y **no** accede a rutas, videos ni relevamientos internos.
5. **Verificación pública SHA-256 (`/verificar`):**
   - Sin iniciar sesión, arrastrá cualquier archivo o pegá un hash SHA-256 para comprobar localmente (sin subir el archivo) si coincide con un video original inmutable, un fotograma de evidencia o un informe emitido.
6. **Herramientas de dataset COCO y evaluación (`worker`):**
   - Script de evaluación:
     ```zsh
     cd /Users/gaspar/quintana-ingenieria/worker
     uv run python ../scripts/evaluate-model.py --task pavement --model <ruta.onnx> --dataset-dir <dir_coco>
     ```
   - E2E reproducible completo de la Etapa 2:
     ```zsh
     cd /Users/gaspar/quintana-ingenieria/worker
     uv run python ../scripts/e2e-etapa2.py
     ```

### 6.1 Cómo exportar el eje de una ruta real desde OpenStreetMap

1. Ingresá a **Overpass Turbo** (`https://overpass-turbo.eu/`) y encuadrá el tramo de ruta de Córdoba que querés inspeccionar (ej. RP 34 o RP E-53).
2. En el editor izquierdo pegá una consulta por código o nombre de ruta:
   ```text
   [out:json][timeout:25];
   way["highway"]["ref"~"34"]({{bbox}});
   (._;>;);
   out body;
   ```
   *(Podés cambiar `"34"` por el código de la ruta o usar `["name"~"Altas Cumbres"]`).*
3. Tocá **Ejecutar (Run)** y luego **Exportar → descargar como GeoJSON** (`export.geojson`).
4. También podés usar un `.gpx` grabado durante el primer recorrido en `/rutas` → **Eje de ruta**: el importador acepta `.geojson`, `.kml` y `.gpx` directamente.

---

## 7. Progresiva por mojones de referencia, video rotulado, carga en lote y reproductor HUD

1. **Referencia de progresivas (opcional, en `/relevamientos/<id>` · Paso 2c):**
   - Después de subir el video y el `.gpx`, desplegá **Paso 2c · Referencia de progresivas**.
   - Elegí el **sentido** (`ascendente` o `descendente`).
   - En **Mojón A**: escribí el km del cartel, buscá el instante exacto en el reproductor y tocá **«Usar este instante»** (se captura la imagen de confirmación y su SHA-256), más los **metros adelante del vehículo** si aplica (por defecto `0`). También podés desplegar *«Alternativa secundaria: ubicar mojón por coordenada»* para pegar lat/lon o hacer clic en el mapa.
   - Opcionalmente activá **Mojón B**: el sistema calcula el factor `f`, eleva a **Confianza B** entre A y B (si el video tiene hora de grabación) o mantiene **Confianza C** si la sincronización fue supuesta, muestra advertencias si `f` se aleja de `0,95–1,05` o si difiere > 50 m de los mojones de ruta, y puede sugerir un desfase de reloj (nunca se aplica solo: requiere clic en **«Aplicar desfase sugerido»**).
   - Tocá **«Guardar referencia de progresivas»** antes de **«Iniciar procesamiento»** (o cambialos luego para generar una nueva versión `v2` y recalcular progresivas sin perder observaciones).

2. **Video rotulado 1080p descargable:**
   - Al procesar el relevamiento, el worker corre en paralelo `render_labeled_video` en una sola pasada FFmpeg 1080p H.264 (para `RP3404-1-km.mp4` de ~7,5 min tarda ~3 min 40 s en CPU local; ~4 min 50 s proyectados para 10 min).
   - Al terminar, en la ficha del relevamiento aparece la tarjeta **«Video rotulado descargable»** con botón de descarga y los SHA-256 del derivado y del original intacto.

3. **Carga en lote (`/relevamientos/lote`):**
   - Desde el panel principal o desde «Nuevo relevamiento», abrí **Carga en lote**.
   - Seleccioná varios `.mp4`/`.mov` y varios `.gpx` juntos: se emparejan automáticamente por horario de grabación (o por orden de nombre si falta hora), podés ajustar cada par a mano, marcar **«Usar el mismo sentido para todos»**, cargar mojones A/B por par, revisar el **Resumen antes de procesar** y encolar todos los relevamientos.

4. **Reproductor con superposición y minimapa (`/relevamientos/<id>/resultados`):**
   - En la parte superior de Resultados verás el reproductor con la capa en vivo (`km XX+XXX`, ruta, sentido, confianza y hora local o «Sin posición GPS» en huecos), la barra interactiva para saltar a cada **km entero**, **Mojón A/B** o **observación**, y el **minimapa MapLibre** sincronizado con la posición del vehículo.
   - Para correr la prueba automática E2E con tu video y GPX reales (`RP3404-1-km.mp4` + `RP3404-1.gpx`):
     ```zsh
     cd /Users/gaspar/quintana-ingenieria/worker
     uv run python ../scripts/e2e-real-milestones.py
     ```
