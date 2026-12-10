# Guía de Prueba Local — Sistema Completo

Esta guía concentra los comandos vigentes para levantar toda la plataforma en local, probar cada módulo con un video real (iPhone `.MOV` o `.MP4` + `.gpx`) y verificar qué valores son normales en cada pantalla.

---

## 1. Cómo levantar todo en local

Asegurate de tener abierto **Docker Desktop** y trabajá desde `/Users/gaspar/quintana-ingenieria`.

1. **Terminal 1 — Supabase local + Aplicación Web (`http://localhost:3000`):**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria
   ./scripts/dev-local.sh
   ```
   - Levanta Supabase Auth/Storage/REST (`54521`), PostgreSQL + PostGIS (`54522`), Studio (`54523`) y Next.js (`http://localhost:3000`).
   - Aplica migraciones y `supabase/seed.sql` con dos usuarios locales:
     - **Administrador piloto:** `piloto@vial.local` / `Piloto2026!`
     - **Lector del comitente (`client_reader`):** `comitente@vial.local` / `Comitente2026!`

2. **Terminal 2 — Worker de procesamiento en Docker (CPU local):**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria
   ./scripts/run-worker-docker.sh
   ```
   - Se conecta automáticamente a `host.docker.internal:54521` / `54522`.
   - Para pintura usa por defecto **`ClassicPaintSegmenter`** (método clásico HSV/Lab, real, sin simulación).
   - Para pavimento:
     - Sin `MODEL_PATH` (o si el nombre/versión del modelo no coincide con el que pide la corrida) la detección **falla** con error no recuperable: no se cae al detector simulado (auditoría M-13). `MockDetector` solo se usa si la corrida se crea explícitamente con modelo `mock` (pruebas).
     - Para probar el modelo **RF-DETR ONNX** descargado en `models/` (el directorio `models/` ya se monta en `/app/models:ro` dentro del contenedor), exportá antes:
       El directorio `models/` está ignorado en git (salvo `.gitkeep` y las plantillas `*.example.json`). Si no tenés el `.json` de metadata, copiá la plantilla versionada: `cp models/rfdetr_rdd2022.example.json models/rfdetr_rdd2022.json`.
       ```zsh
       export MODEL_PATH=/app/models/rfdetr_rdd2022.onnx
       export MODEL_METADATA_PATH=/app/models/rfdetr_rdd2022.json
       ./scripts/run-worker-docker.sh
       ```
       *(También podés probar `rfdetr_rdd2022_thr025.json` con umbral `0.25`. Ambos tienen `license_status = "internal_review"`, por lo que la emisión de informes finales queda bloqueada hasta aprobación.)*

3. *(Opcional)* **Scripts automáticos E2E de punta a punta:**
   ```zsh
   cd /Users/gaspar/quintana-ingenieria/worker
   uv run python ../scripts/e2e-etapa1.py
   uv run python ../scripts/e2e-etapa2.py
   uv run python ../scripts/e2e-real-milestones.py
   ```

---

## 2. Cómo probar cada función con un video real

### 2.1 Rutas, eje vial y mojones (`/rutas` y `/rutas/[id]`)
1. Ingresá a `http://localhost:3000/login` con `piloto@vial.local` / `Piloto2026!`.
2. Abrí **Rutas y mojones** (`/rutas`) y creá una ruta (ej. `RP 34`).
3. En `/rutas/<id>`, importá el eje vial en **GeoJSON, KML o GPX** (podés usar el mismo `.gpx` del recorrido o exportar la traza desde OpenStreetMap con Overpass Turbo):
   ```text
   [out:json][timeout:25];
   way["highway"]["ref"~"34"]({{bbox}});
   (._;>;);
   out body;
   ```
4. Cargá mojones conocidos manualmente o por **CSV**:
   ```csv
   km,lat,lon,label
   10.000,-31.42050,-64.18800,Mojón km 10
   12.000,-31.40500,-64.18800,Mojón km 12
   ```

### 2.2 Relevamiento individual, carga TUS, GPX y mojones de referencia
1. En `/panel`, tocá **«+ Nuevo relevamiento»** (`/relevamientos/nuevo`).
2. Elegí la ruta, cargá progresivas estimadas desde/hasta, sentido (`ascendente` / `descendente`), fecha y dejá **`GPX paralelo (iPhone / principal)`** con desfase `0`.
3. Dentro de `/relevamientos/<id>`:
   - **Paso 2 · Carga directa reanudable (TUS):** seleccioná o arrastrá el `.MOV` o `.MP4` (si pausás o cortás red, **Reanudar** sigue desde el último fragmento de 6 MiB).
   - **Paso 2b · GPS externo (GPX) y umbrales:** subí el `.gpx` paralelo y, si querés, ajustá umbrales de nitidez/brillo o el desfase en segundos.
   - **Paso 2c · Referencia de progresivas (opcional):** elegí el sentido, ubicá **Mojón A** (km del cartel, instante `mm:ss` en el reproductor + **«Usar este instante»**, o coordenada/clic en mapa) y opcionalmente **Mojón B**. Tocá **«Guardar referencia de progresivas»**.
   - **Paso 3 · Iniciar procesamiento:** dispará la corrida y seguí en vivo los tramos de 2 minutos y la pasada paralela de `render_labeled_video`.
4. Al pasar a **`Revisión pendiente`**, verificá la tarjeta **«Video rotulado descargable»** (copia MP4 1080p con subtítulos y `SHA-256` del derivado y del original intacto).

### 2.3 Carga en lote (`/relevamientos/lote`)
1. Desde `/panel` o `/relevamientos/nuevo`, entrá a **Carga en lote** (`/relevamientos/lote`).
2. Seleccioná varios `.mp4`/`.mov` y varios `.gpx` juntos: se emparejan automáticamente por horario de grabación (o por orden alfabético si falta fecha embebida).
3. Ajustá pares si hace falta, usá **«Usar el mismo sentido para todos»**, cargá Mojón A/B por par, revisá el resumen y encolá todos los relevamientos.

### 2.4 Resultados, reproductor HUD, mapa y validación (`/relevamientos/[id]/resultados`)
1. Abrí **«Ver resultados y mapa»** (`/relevamientos/<id>/resultados`).
2. Probá el **Reproductor con superposición y minimapa**: verificá el HUD (`km XX+XXX`, ruta, sentido, confianza, hora o *«Sin posición GPS»*), la barra clicable (km enteros, Mojón A/B, observaciones) y el minimapa MapLibre sincronizado.
3. Filtrá por **clase**, **estado** o **confianza mínima**, seleccioná observaciones en el mapa o lista, validalas con **Confirmar**, **Corregir** (incluyendo reclasificación a `parche` o `demarcacion_desgaste`) o **Rechazar** con nota técnica hasta llegar a **`Finalizado`**, y descargá **CSV** y **GeoJSON**.

### 2.5 Demarcación, garantías, línea de tiempo y antes/después
1. En `/demarcacion`, cargá un trabajo de demarcación (`ruta`, `sentido`, `km_from–km_to`, tipo `borde`/`eje`/`otras`, material, ejecución, fin de garantía, responsable) y comprobá la vinculación automática de relevamientos y los filtros **Vigentes**, **Por vencer (≤ 90 días)** y **Sin relevamiento posterior**.
2. En `/rutas/<id>/linea-tiempo`, explorá la matriz **tramos de 100 m × fechas**, hacé clic en una celda para ver observaciones + **continuidad visible estimada** de pintura (`Método clásico (umbral de color) – estimación visual`), compará dos fechas detectando tramos críticos soporte ↔ pintura y usá **Lado a lado / Deslizador**.

### 2.6 Informes defendibles (`/informes`), comitente y `/verificar`
1. En `/informes`, creá un borrador para la ruta y período probados y abrí `/informes/<id>`.
2. Descargá el PDF borrador y verificá los límites técnicos declarados, los `SHA-256` y las reglas de bloqueo:
   - Si incluye resultados `mock`, lleva marca de agua **`CONTIENE RESULTADOS SIMULADOS - NO VALIDO COMO EVIDENCIA`** y bloquea emitir.
   - Si incluye detecciones `internal_review` (como `rfdetr_rdd2022`), también bloquea emitir versión final hasta aprobación administrativa.
3. Para probar un informe emitido con datos validados/reales aprobados, usá **Emitir versión final (inmutable)**, compartilo por email con `comitente@vial.local` e iniciá sesión como comitente para confirmar que solo ve informes compartidos.
4. Sin iniciar sesión, abrí `http://localhost:3000/verificar`, arrastrá un archivo original/evidencia/PDF o pegá su `SHA-256` y verificá que responde coincidencia, tipo y fecha sin exponer datos sensibles.

---

## 3. Valores normales en cada pantalla

| Concepto | Valor normal esperado |
| --- | --- |
| **Muestreo con GPS (~50–80 km/h)** | `1` fotograma cada `3 m` (~`330` fotogramas/km; ~`3.300` en 10 km / 10 min). |
| **Cobertura GPS con iPhone + GPX paralelo** | `90–100 %`; cortes típicos `1–3 s`; descarte normal en detenciones (`< 3 km/h`) o sombras/desenfoque. |
| **Caché local vs Storage** | Caché temporal `~300–400 KB/frame` en 1080p o `~1,0–1,8 MB/frame` en 4K; al finalizar queda en **`0 B`** y `survey-frames` conserva solo evidencias agrupadas. |
| **Segmentación clásica de pintura** | ~`16 ms/fotograma` en CPU (`16,33 ms/fotograma` medidos sobre `RP3404-1-km.mp4`). |
| **Video rotulado 1080p H.264** | ~`3 min 40 s` (`219,1 s`) para un video de `7,5 min` (`RP3404-1-km.mp4`); ~`4 min 50 s` proyectados para `10 min`. |
| **Factor de escala `f` (2 mojones)** | Entre `0,95` y `1,05` (fuera de ese rango aparece advertencia). |
| **Desvío vs mojones de ruta** | `≤ 50 m` (si supera `50 m`, la UI avisa). |
| **Confianza espacial** | **`B`** entre 2 mojones con hora real (o LRS ≥ 2 mojones); **`C`** con 1 mojón, extrapolación o video sin `creation_time`; **`none`** sin GPS; **nunca `A`**. |
| **Banners visibles** | Siempre *«Modelo en prueba – resultados no validados»*; además *«Resultado simulado – no es una detección real»* si usó `MockDetector`. |

---

## 4. Diagnóstico y ajuste del desfase GPS

Cuando la cobertura no coincide, el worker registra el diagnóstico en la tarjeta de la corrida (`/relevamientos/<id>`):

1. **«El GPX no coincide con el horario del video» (alerta roja):** los rangos horarios no se solapan; el worker cae a `1 fotograma/s` (`0 %` cobertura). Copiá el **Desfase sugerido (s)** en **Paso 2b → Desfase (s)**, tocá **Guardar desfase** y luego **Reprocesar**.
2. **Video sin fecha embebida (`creation_time` ausente, caso `RP3404-1-km.mp4`):** alinea `t = 0` del video con el inicio del GPX (+ capítulos previos + desfase) en **Confianza `C`**. Si el video arrancó `N` segundos después que el GPX, cargá `+N`; si el GPX empezó después, `-N`. En **Paso 2c**, si los mojones detectan un desfase horario probable, la UI lo sugiere pero requiere clic explícito en **«Aplicar desfase sugerido»**.
3. **«Solapamiento parcial» (alerta amarilla):** parte del video quedó sin track GPX; los tramos cubiertos muestrean cada `3 m` y los descubiertos caen a `1 s` sin mapa.

---

## 5. Límites técnicos y estado vigente

- **Métricas excluidas:** no mide retrorreflexión reglamentaria (EN 1436), profundidad de baches ni IRI; la demarcación es estimación visual (`ClassicPaintSegmenter`).
- **Modelo de pavimento inicial (`rfdetr_rdd2022`):** cubre `D00`, `D10`, `D20` y `D40` (`parche` queda para reclasificación manual y dataset propio de Córdoba) y corre en estado `internal_review` (bloquea emisión de informes finales).
- **Entorno actual:** ejecución local contra Supabase Docker, Next.js y worker CPU (ver [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md) para despliegue en nube).
