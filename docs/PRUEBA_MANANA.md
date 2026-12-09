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
