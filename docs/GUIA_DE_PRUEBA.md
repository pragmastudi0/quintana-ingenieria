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
   - Aplica migraciones y `supabase/seed.sql` con cuatro usuarios locales (uno por rol):
     - **Administrador piloto:** `piloto@vial.local` / `Piloto2026!`
     - **Ingeniero (`validator`):** `ingeniero@vial.local` / `Ingeniero2026!`
     - **Operador (`operator`):** `operador@vial.local` / `Operador2026!`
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

## 1.1 Pruebas E2E de la interfaz (Playwright, `web/e2e`)

Recorren la app como un usuario, en escritorio (1440×900) y en celular (390×844), y miden el esfuerzo de cada recorrido.

| Recorrido | Qué hace | Qué verifica además de la pantalla |
|---|---|---|
| a) Operador | Inicio → asistente: ruta, video + GPX (subida real por TUS), 1 mojón frenando el video, Procesar → «Procesando» | el mojón quedó guardado en la base |
| b) Ingeniero | Inicio → Revisar: 6 de confianza alta con la grilla (un clic), 4 uno por uno (3 ✓ y 1 ✗) → Informes → borrador | 9 confirmados y 1 descartado en la base; el contador del menú coincide con la bandeja |
| c) Ingeniero | Relevamientos → relevamiento → Archivos → «Descargar Video con kilometraje» | se descarga el archivo (no se abre en la pestaña) y es idéntico al original |

**Requisitos:** Supabase local levantado (`supabase start` en la raíz) y nada más. El worker no hace falta: el análisis de b) y c) lo arma el test en la base. Playwright levanta su propio Next en el puerto **3210**, así que no choca con `pnpm dev` en el 3000.

```zsh
cd /Users/gaspar/quintana-ingenieria/web
pnpm exec playwright install chromium   # solo la primera vez
pnpm e2e                                 # los 3 recorridos en escritorio y celular (~1 min)
pnpm e2e:capturas                        # capturas en docs/ux/capturas/<ancho>x<alto>/ (~3 min)
```

**Datos que usa:** los usuarios del seed (el test vuelve a ejecutar `supabase/seed.sql`, que es idempotente), la ruta `E2E-RN9` con eje y dos mojones, y por cada recorrido b) y c) un relevamiento nuevo analizado por el modelo de prueba `rfdetr-e2e` con 10 deterioros, sus fotogramas y un video con kilometraje (archivos chicos en `web/e2e/fixtures/`, 45 KB). Al empezar, saca de la bandeja los escenarios E2E anteriores y borra sus validaciones, para que las bandejas Alta/Media/Baja partan de los valores por defecto. Si en tu base local hay análisis reales en revisión, los conteos de b) no coinciden: corré con la base recién reseteada.

**Medición:** cada recorrido guarda `clics` (botones, enlaces, pestañas, opciones, archivos elegidos y frenar el video), `campos` (textos escritos) y `pantallas` (direcciones distintas de la app, en orden) en `$TMPDIR/vial-e2e-mediciones/` (o en `E2E_MEDICIONES_DIR`). Los resultados y artefactos van fuera de `web/` a propósito: si Next en modo desarrollo ve archivos nuevos en `web/`, recompila en medio del recorrido.

### Medir una versión anterior

Las mediciones «antes» de [UX_REDISENO.md](UX_REDISENO.md) §9 se hicieron con `web/e2e/antes/` contra la versión vieja, con su propio esquema de base. Para repetirlas (borra los datos locales):

```zsh
cd /Users/gaspar/quintana-ingenieria
git worktree add /tmp/qi-antes origin/main            # o 2776e2e para pre-rediseno
cp web/.env.local /tmp/qi-antes/web/ && (cd /tmp/qi-antes/web && pnpm install)
(cd /tmp/qi-antes && supabase db reset)               # esquema de esa versión
(cd /tmp/qi-antes/web && pnpm exec next dev --port 3211) &
cd web && E2E_VERSION=origin-main E2E_BASE_URL=http://localhost:3211 pnpm e2e   # o pre-rediseno
# al terminar: cortar el servidor, `git worktree remove /tmp/qi-antes` y `supabase db reset` en la raíz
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
2. Paso 1 · Recorrido: elegí la ruta, el sentido y la fecha, y tocá **«Siguiente»**.
3. Paso 2 · Archivos: arrastrá el `.MOV`/`.MP4` y el `.gpx` juntos. Esperá el tilde verde de cada uno.
4. Paso 3 · Mojones (opcional): frená el video frente a un cartel de km, escribí el km y tocá **«Usar este instante»**. El editor completo (coordenada, factor `f`, versiones) está en **«Detalles técnicos»**.
5. Paso 4 · Procesar: revisá el resumen y tocá **«Procesar»**. Seguí la barra (Subido → Preparando → Analizando → Listo).
6. Al terminar: **«Ver resultados»**. Si necesitás el video rotulado, tocá **«Generar video rotulado»**: ya no se genera solo.

Cuando la cobertura no coincide, el worker registra el diagnóstico en la tarjeta de la corrida (`/relevamientos/<id>`):

1. **«El GPX no coincide con el horario del video» (alerta roja):** los rangos horarios no se solapan; el worker cae a `1 fotograma/s` (`0 %` cobertura). El aviso ofrece **«Usar el desfase sugerido y volver a procesar»**; también se puede cargar a mano en **Detalles técnicos → Desfase video ↔ GPX (s)**.
2. **Video sin fecha embebida (`creation_time` ausente, caso `RP3404-1-km.mp4`):** alinea `t = 0` del video con el inicio del GPX (+ capítulos previos + desfase) en **Confianza `C`**. Si el video arrancó `N` segundos después que el GPX, cargá `+N`; si el GPX empezó después, `-N`. En **Detalles técnicos → mojones**, si los mojones detectan un desfase horario probable, la UI lo sugiere pero requiere clic explícito en **«Aplicar desfase sugerido»**.
3. **«Solapamiento parcial» (alerta amarilla):** parte del video quedó sin track GPX; los tramos cubiertos muestrean cada `3 m` y los descubiertos caen a `1 s` sin mapa.

---

### 2.x Validación de muchos deterioros (`/relevamientos/<id>/resultados`)
1. Entrá como validador o admin. Arriba aparece **«Revisión de deterioros»** con las bandejas Alta, Media, Baja y Zonas y sus contadores.
2. **Alta:** recorré la grilla hasta el final, desmarcá las que estén mal y tocá **«Confirmar las N marcadas»**. Las desmarcadas aparecen en **«Revisar de a una las N desmarcadas»**.
3. **Media/Baja:** usá C, D, 1–4 y las flechas; la barra muestra el avance de la bandeja.
4. **Zonas:** elegí una zona, mirá las 4 fotos y confirmá o descartá toda la zona.
5. Tocá un km en el mapa: las bandejas se filtran a ese km.
6. **«Cerrar revisión»**: confirmá y verificá que la corrida pasa a `Finalizado` y que lo pendiente figura como «No revisado» (filtro de estado).
7. En la ficha, el historial muestra el método de cada validación; en el PDF del informe, las zonas salen como tramos y el anexo lista los métodos.

### 2.y Severidad visual, medidas e índice
1. En la ficha de una detección: la severidad empieza en «Sin asignar». Elegí Media y guardá; el historial la muestra. Abrí **«Guía de severidad»** y verificá los criterios de la clase.
2. En la grilla (Alta) elegí **«Severidad para las marcadas»** antes de confirmar; en la revisión rápida, tocá Baja/Media/Alta antes de C.
3. En una detección donde se vean el eje y el borde del carril aparece **«Medidas estimadas de apoyo»**; donde falta una línea, no aparece nada.
4. Exportá el CSV: tiene `severidad_asignada` y `confianza_deteccion`, y ya no tiene columnas de severidad sugerida.
5. En `/rutas/<id>/linea-tiempo`, las celdas con observaciones validadas muestran **«Índice N»**; al tocarla, el detalle explica la categoría y si es parcial.
6. Para cargar fotos de ejemplo: copialas a `web/public/severidad/<RDD>/` y listalas en `web/src/config/severity-guide.json`.

## 5. Límites técnicos y estado vigente

- **Métricas excluidas:** no mide retrorreflexión reglamentaria (EN 1436), profundidad de baches ni IRI; la demarcación es estimación visual (`ClassicPaintSegmenter`).
- **Modelo de pavimento inicial (`rfdetr_rdd2022`):** cubre `D00`, `D10`, `D20` y `D40` (`parche` queda para reclasificación manual y dataset propio de Córdoba) y corre en estado `internal_review` (bloquea emisión de informes finales).
- **Entorno actual:** ejecución local contra Supabase Docker, Next.js y worker CPU (ver [PENDIENTES_NUBE.md](PENDIENTES_NUBE.md) para despliegue en nube).
