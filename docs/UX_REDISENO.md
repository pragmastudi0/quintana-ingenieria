# Rediseño UX/UI

Estado: **Implementado (PR #1)**, mergeado a `main` el 2026-12-14; la prueba final y sus arreglos van en el PR #2. Propuesta aprobada el 2026-12-11 con las decisiones de §7; las 8 partes de §8 están hechas y la prueba final de antes y después está en §9.
Alcance: solo interfaz. No cambian la lógica, la base, las RPC ni la seguridad (RLS, roles, emisión por servidor). Todo lo que hoy funciona sigue funcionando, en otro lugar o con otro nombre.

Objetivo medible: un operador carga un recorrido y un ingeniero revisa y emite un informe **sin ayuda y sin ver un término técnico**.

---

## 1. Usuarios y tareas

| Usuario (rol en la base) | Tareas principales | Frecuencia | Dispositivo |
|---|---|---|---|
| **Operador** (`operator`) | Cargar un recorrido (video + GPX + mojones). Ver si se procesó bien o si tiene problemas. | Varias veces por semana | **Celular** en campo, a veces PC |
| **Ingeniero** (`validator`) | Revisar deterioros (confirmar/descartar/corregir, severidad). Ver la evolución de tramos y la demarcación. Armar borradores de informe. | Diaria | PC y **tablet** |
| **Administrador** (`admin`) | Todo lo del ingeniero, más: emitir y compartir informes, catálogo de rutas y obras, usuarios, modelos y licencias, verificación de archivos. | Semanal | PC |
| **Lector del comitente** (`client_reader`) | Ver y descargar los informes que le compartieron; verificar que un PDF es auténtico. | Ocasional | PC o celular |
| *(Lectura interna, `viewer`)* | Ver relevamientos, rutas e informes sin modificar. | Ocasional | PC |

Recordatorio de permisos vigentes (no cambian): solo admin emite/comparte informes y edita el catálogo; validar es de admin y validador; cargar y procesar es de admin, validador y operador.

---

## 2. Problemas de la interfaz actual

1. **Organizada por cómo se construyó:** el panel lista «Hitos de la Etapa 1», «Alcance del prototipo» y una grilla de botones técnicos.
2. **Sin navegación persistente:** cada pantalla tiene su propio «volver»; para pasar de Relevamientos a Informes hay que volver al panel.
3. **Funciones escondidas:** el video rotulado («Video con kilometraje») está dentro de la tarjeta técnica de la corrida (`ProcessingRunsPanel`); la revisión está en `/resultados`, una página distinta de la ficha del relevamiento.
4. **Términos internos en pantalla** (relevados en el código): SHA-256 (25 apariciones), mock (10), corrida (8), TUS, Supabase, worker, PostgreSQL, Hito, «append-only», «Detectado por IA».
5. **Avisos repetidos:** el texto de límites («no mide profundidad, IRI…») aparece en la ficha de cada observación, en la línea de tiempo y en otras pantallas.
6. **No hay una bandeja global de pendientes:** para revisar hay que entrar relevamiento por relevamiento.
7. **Responsive parcial:** las grillas de 12 columnas y tablas anchas no se adaptan bien al celular del operador.

---

## 3. Arquitectura de información nueva

### 3.1 Navegación

Barra lateral fija en escritorio (240 px, colapsable a íconos en tablet), y en celular una **barra inferior** con 4 íconos + «Más».

```
┌──────────────────────┐
│  QUINTANA · Vial     │  ← logo (token de marca)
│  [Org ▾]             │  ← solo si el usuario tiene más de una organización
├──────────────────────┤
│ ⌂  Inicio            │
│ ▶  Relevamientos     │
│ ✓  Revisión     (152)│  ← contador de pendientes de todas las corridas
│ ⟿  Rutas             │
│ ═  Demarcación       │
│ ▤  Informes          │
├──────────────────────┤
│ ⚙  Administración    │  ← solo admin
│     Usuarios         │
│     Modelos y licen. │
│     Verificar archivo│
├──────────────────────┤
│ ?  Acerca de         │
│ ◯  Nombre · Rol      │
│    Cerrar sesión     │
└──────────────────────┘
```

**Qué ve cada rol** (se oculta, no se deshabilita):

| Ítem | Operador | Ingeniero | Admin | Lector interno | Lector comitente |
|---|:-:|:-:|:-:|:-:|:-:|
| Inicio | ✓ | ✓ | ✓ | ✓ | — (entra directo a Informes) |
| Relevamientos | ✓ | ✓ | ✓ | ✓ | — |
| Revisión (contador) | — | ✓ | ✓ | — | — |
| Rutas | — | ✓ | ✓ | ✓ | — |
| Demarcación | — | ✓ | ✓ | ✓ | — |
| Informes | — | ✓ (borradores: solo ver) | ✓ | ✓ | ✓ (solo compartidos) |
| Administración | — | — | ✓ | — | — |
| Acerca de | ✓ | ✓ | ✓ | ✓ | ✓ |

Celular, barra inferior: operador → Inicio · Relevamientos · **＋ Nuevo** · Más; ingeniero → Inicio · Revisión · Relevamientos · Más.

### 3.2 Mapa de pantallas (actual → nueva)

| Pantalla actual | Ruta actual | Qué pasa | Pantalla nueva |
|---|---|---|---|
| Inicio redirige | `/` | Se mantiene | Redirige a Inicio o a Informes (comitente) |
| Login | `/login` | Se mantiene, rediseño visual | Ingresar |
| Panel | `/panel` | **Se reemplaza** | **Inicio** por rol. Hitos, alcance y botones técnicos se eliminan |
| Lista de relevamientos | `/relevamientos` | Se mantiene, rediseño | Relevamientos (lista con estado simple y filtros) |
| Nuevo relevamiento | `/relevamientos/nuevo` + pasos en `/relevamientos/[id]?paso=` | Se mantiene (asistente de 4 pasos ya hecho), rediseño visual | Nuevo relevamiento |
| Carga en lote | `/relevamientos/lote` | **Se fusiona** | Opción «Cargar varios a la vez» dentro de Nuevo relevamiento |
| Ficha del relevamiento (carga, mojones, corridas) | `/relevamientos/[id]` | **Se fusiona** con Resultados | **Ficha con pestañas** |
| Resultados (mapa, reproductor, revisión, ficha de evidencia) | `/relevamientos/[id]/resultados` | **Se fusiona** | Pestañas Video y mapa + Deterioros de la ficha. La ruta vieja redirige |
| Tarjeta de corrida (`ProcessingRunsPanel`) | dentro de la ficha | **Se parte** | Estado → Resumen; video rotulado → Archivos; modelo, umbral, licencia, eventos → Detalles técnicos |
| — | — | **Nueva** | **Revisión** (bandeja global de pendientes) |
| Rutas | `/rutas` | Se mantiene | Rutas |
| Detalle de ruta (eje, mojones) | `/rutas/[id]` | Se mantiene, en pestañas | Ruta → pestañas «Evolución» (por defecto) · «Eje y mojones» |
| Línea de tiempo + comparador | `/rutas/[id]/linea-tiempo` | **Se mueve** | Pestaña «Evolución» de la ruta. La ruta vieja redirige |
| Demarcación y garantías | `/demarcacion` | Se mantiene | Demarcación |
| Informes | `/informes`, `/informes/[id]` | Se mantiene, rediseño | Informes y detalle del informe |
| Licencias | `/admin/licencias` | **Se mueve** | Administración › Modelos y licencias |
| Verificación pública | `/verificar` | Se mantiene pública; también en menú | Verificar un archivo (pública y en Administración) |
| — | — | **Nueva** | Administración › Usuarios (ver nota en §7) |
| — | — | **Nueva** | Acerca de (límites técnicos, una sola vez) |

Las rutas viejas siguen funcionando con redirección, así no se rompen enlaces ni marcadores ni los PDF ya emitidos.

---

## 4. Bocetos en texto

Convenciones: `[Botón]`, `(chip)`, `▸` desplegable, `—` separador. Medidas para 1440 px; abajo de cada una, cómo se reacomoda en celular.

### 4.1 Ingresar
```
            QUINTANA · Gestión vial
   ┌────────────────────────────────┐
   │ Correo        [_____________]  │
   │ Contraseña    [_____________]  │
   │           [ Ingresar ]         │
   │ ¿Tenés un PDF para verificar?  │
   │ → Verificar un archivo         │
   └────────────────────────────────┘
```

### 4.2 Inicio — Operador
```
Hola, Juan
┌─────────────────────────────────────────────┐
│  [ ＋  Nuevo relevamiento ]   (botón grande) │
└─────────────────────────────────────────────┘
Tus últimos relevamientos                     Ver todos →
┌─────────────────────────────────────────────┐
│ E96 · km 3,9 → 5,6 · 10/12      (Procesando) │  barra de avance 60 %
│ E96 · km 0,0 → 3,9 · 08/12 (Listo para revisar)│
│ RP34 · km 12 → 18 · 05/12   (Con problemas)  │  «Falta el GPX → Completar»
└─────────────────────────────────────────────┘
Vacío: «Todavía no cargaste recorridos. [Nuevo relevamiento]»
```
Celular: el botón ocupa todo el ancho; tarjetas apiladas.

### 4.3 Inicio — Ingeniero / Admin
```
┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
│ 152              │ │ 3                │ │ 2                │
│ deterioros para  │ │ garantías vencen │ │ tramos empeoraron│
│ revisar          │ │ en 60 días       │ │ pavimento+pintura│
│ [Revisar →]      │ │ [Ver obras →]    │ │ [Ver tramos →]   │
└──────────────────┘ └──────────────────┘ └──────────────────┘
Últimos relevamientos                                  Ver todos →
 E96 · 10/12 · (Listo para revisar) · 152 pendientes   [Revisar]
 E96 · 08/12 · (Terminado)                              [Ver]
Informes en borrador (admin)                             Ver todos →
 Informe E96 diciembre · borrador · 186 deterioros      [Abrir]
```
Las tres tarjetas usan datos que ya existen: pendientes (`observations_with_status`), garantías (`marking_works`, misma lógica de `/demarcacion`), tramos críticos (misma comparación de la línea de tiempo entre las dos últimas fechas de cada ruta). Celular/tablet: tarjetas en una columna/dos columnas.

### 4.4 Relevamientos (lista)
```
Relevamientos                                [＋ Nuevo relevamiento]
[Buscar ruta…] [Estado ▾] [Desde–Hasta]
┌────────┬──────────┬────────────┬──────────────────┬─────────┐
│ Fecha  │ Ruta     │ Tramo      │ Estado           │         │
│ 10/12  │ E96      │ 3,9 → 5,6  │ (Listo p/revisar)│ Abrir → │
│ 08/12  │ E96      │ 0,0 → 3,9  │ (Terminado)      │ Abrir → │
└────────┴──────────┴────────────┴──────────────────┴─────────┘
```
Celular: cada fila se vuelve una tarjeta (fecha · ruta · chip de estado).

**Estado simple** (único, derivado de lo que ya existe; sin cambios en la base):

| Estado visible | Color | Viene de |
|---|---|---|
| Borrador | gris | relevamiento sin videos |
| Subiendo | ámbar | algún video `uploading` |
| Procesando | ámbar | corrida `pendiente`/`procesando` |
| Listo para revisar | ámbar | corrida `revision_pendiente` |
| Terminado | verde | corrida `finalizado` |
| Con problemas | rojo | video `failed`, corrida `error`/`cancelado`, o falta GPX/mojón requerido |

### 4.5 Nuevo relevamiento (asistente de 4 pasos, ya implementado)
```
① Recorrido ─ ② Archivos ─ ③ Mojones ─ ④ Procesar
───────────────────────────────────────────────
Paso 2 de 4 · Archivos
 Video          [Elegir video]  E96_ida.mp4 · 1,8 GB  ▓▓▓▓▓░░ 72 %
 Recorrido GPS  [Elegir GPX]    ✓ e96.gpx · 220 KB
 «Podés cerrar esta pantalla: la carga sigue cuando vuelvas.»
                         [← Atrás]   [Siguiente →]
───────────────────────────────────────────────
¿Varios videos y GPX de una vez? → Cargar varios a la vez
```
Cambios: solo visuales y de lenguaje («subida reanudable» en vez de TUS). Celular: pasos como «Paso 2 de 4» con barra; botones fijos abajo.

### 4.6 Ficha de un relevamiento (pestañas)
```
← Relevamientos
E96 · km 3,9 → 5,6 · 10/12/2026                     (Listo para revisar)
[Resumen] [Video y mapa] [Deterioros 152] [Archivos] [Detalles técnicos]
```

**Resumen**
```
Procesado el 10/12 a las 14:32. Falta revisar 152 de 186 deterioros.
┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐
│ 1,7 km  │ │ 186     │ │ 34      │ │ 152     │
│recorrido│ │detectados│ │revisados│ │pendientes│
└─────────┘ └─────────┘ └─────────┘ └─────────┘
Avisos
 ⚠ El GPS se cortó 40 s cerca del km 4,6. Los km ahí son aproximados.
 ⚠ No hay mojón de referencia: los km son estimados.  [Cargar mojón]
[ Revisar deterioros → ]
```
Avisos = solo los accionables (falta mojón, GPS con cortes, procesamiento con error → «Volver a procesar»). Operador ve Resumen y Archivos; sin pestaña Deterioros si no puede validar (la ve en solo lectura).

**Video y mapa** — reproductor sincronizado (`VideoOverlayPlayer`, copia liviana) + mapa con puntos y km; selector de capas (deterioros / pintura). Celular: video arriba, mapa abajo.

**Deterioros** — el `ReviewPanel` actual (bandejas Alta/Media/Baja/Zonas, grilla, de a una, cerrar revisión) + lista filtrable + ficha del deterioro al costado (en celular/tablet, la ficha abre como hoja inferior).

**Archivos**
```
 Video original      E96_ida.mp4 · 1,8 GB · 10/12 09:14    [Descargar]
 Recorrido GPS       e96.gpx · 220 KB · 10/12 09:15        [Descargar]
 Video con kilometraje  · 410 MB · 10/12 15:02             [Descargar]
                      (si no existe)  [Generar]  «Tarda unos minutos»
 Datos de deterioros  [Descargar planilla (CSV)] [Descargar mapa (GeoJSON)]
```

**Detalles técnicos** (cerrada por defecto ▸; abierta por defecto para admin)
```
▸ Huellas digitales de los archivos
▸ Modelo de detección: nombre, versión, umbral, licencia
▸ Calidad del GPS
▸ Calibración de kilómetros (versiones) y editor completo de mojones
▸ Historial del procesamiento (eventos, reintentos, cancelación)
```
Acá van, sin traducir del todo, los datos de auditoría; es el único lugar con hashes y versiones.

### 4.7 Revisión (bandeja global, nueva)
```
Revisión · 152 deterioros para revisar
[Ruta ▾] [Km desde–hasta] [Clase ▾] [Confianza: Alta/Media/Baja] [Relevamiento ▾]
[Alta 19] [Media 131] [Baja 2] [Zonas 38]          ← mismas bandejas
┌──────────────── grilla / de a una (mismo ReviewPanel) ─────────────┐
│ …                                                                   │
└─────────────────────────────────────────────────────────────────────┘
Vacío: «No hay deterioros para revisar. ¡Al día!»
```
Usa las mismas RPC de validación (`validate_observation`, `confirm_observations_grid`, `validate_zone`) y lee las vistas existentes filtrando por varias corridas. «Cerrar revisión» y «Zonas» siguen siendo por procesamiento: en la bandeja global aparecen cuando el filtro deja un solo relevamiento. Celular/tablet: modo de a una con deslizar.

### 4.8 Rutas y ruta
```
Rutas                                   [＋ Nueva ruta] (admin)
 E96 · Altas Cumbres · 42 km · 3 relevamientos · último 10/12   →

E96 · Altas Cumbres
[Evolución] [Eje y mojones]
Evolución: matriz tramos × fechas con índice y pintura (actual línea de tiempo),
           comparador antes/después, «Tramos que empeoraron».
Eje y mojones: mapa del eje + tabla de mojones (edición solo admin).
```
Celular: la matriz se desplaza en horizontal con la columna de fechas fija.

### 4.9 Demarcación
```
Demarcación                              [＋ Nueva obra] (admin)
(Por vencer 3) (Vigentes 8) (Vencidas 1)
 E96 km 2–6 · eje · pintura termoplástica · garantía hasta 03/2027 (Por vencer)
```

### 4.10 Informes y detalle
```
Informes                                 [＋ Nuevo informe] (admin)
(Borradores) (Emitidos) (Compartidos conmigo)
 Informe E96 diciembre · Borrador · editado 10/12      →
Detalle: encabezado · alcance (ruta, fechas) · vista previa ·
 [Descargar PDF] [Emitir] (admin) [Compartir] (admin, solo emitido)
 Al pie del PDF: los límites técnicos (lo que la plataforma no mide).
```
Comitente: solo «Compartidos conmigo», sin botones de edición.

### 4.11 Administración (solo admin)
```
Administración
 [Usuarios] [Modelos y licencias] [Verificar un archivo]
Modelos y licencias: procesamientos con licencia en revisión → [Aprobar] (motivo obligatorio)
Verificar un archivo: arrastrá un PDF o video → «Coincide con el informe X v2» / «No coincide»
Usuarios: ver §7.
```

### 4.12 Acerca de
Una página con: qué hace la plataforma, qué **no** mide (profundidad, IRI, retrorreflexión EN 1436; la demarcación es una estimación visual; medidas «estimadas» solo con referencia), licencias de terceros (FFmpeg) y versión. Este texto sale de todas las demás pantallas.

---

## 5. Glosario (término interno → palabra del usuario)

| Interno | En pantalla | Dónde puede aparecer el original |
|---|---|---|
| corrida (`processing_run`) | **procesamiento** | — |
| Detectado por IA (`detectado_por_ia`) | **Para revisar** | — |
| confirmado / corregido / rechazado | **Confirmado / Corregido / Descartado** | — |
| no_revisado | **No revisado** | — |
| revision_pendiente | **Listo para revisar** | — |
| finalizado | **Terminado** | — |
| error / error_recuperable / cancelado | **Con problemas** (+ motivo en palabras) | Detalles técnicos |
| append-only | *(no se muestra)* | — |
| SHA-256 / hash | **Huella digital** | Detalles técnicos e informe |
| Verificar SHA-256 | **Verificar un archivo** | — |
| TUS / subida reanudable | **La carga sigue aunque se corte la conexión** | — |
| worker / encolar / job | **procesar / en espera / procesando** | — |
| Supabase / PostgreSQL / Vercel / bucket / Storage | *(no se muestra)*; «archivos guardados» | — |
| pipeline | **procesamiento** | — |
| mock / simulado | **Datos de prueba** (solo si existen) | Detalles técnicos |
| Hito 1.x | *(no se muestra)* | — |
| progresiva / chainage | **km** en pantallas del operador; **Progresiva (km)** en pantallas del ingeniero y en los informes | — |
| mojón de referencia / calibración | **mojón** / **ajuste de kilómetros** | Detalles técnicos (versiones) |
| confianza del modelo | **confianza de la detección** | — |
| GPX / track | **recorrido GPS** (archivo GPX en Archivos) | — |
| derivado rotulado / overlay | **Video con kilometraje** | — |
| proxy de visualización | *(no se muestra)*; el reproductor lo usa solo | — |
| license_status internal_review / verified | **Licencia en revisión / aprobada** | Administración, Detalles técnicos |
| client_reader | **Lector del comitente** | — |
| org / organización | **empresa** (solo en el selector si hay varias) | — |
| clase D00/D10/D20/D40 | **Fisura longitudinal / transversal / Piel de cocodrilo / Bache** | guía de severidad (código entre paréntesis) |

**Prohibidos en pantallas de usuario** (fuera de Detalles técnicos y Administración): TUS, Supabase, Vercel, worker, PostgreSQL, encolar, Hito, mock, bucket, pipeline, append-only, SHA-256, corrida.
Se agrega un **test de lenguaje** que recorre los textos de `app/` y `components/` y falla si aparece uno de estos términos fuera de las zonas permitidas.

---

## 6. Sistema de diseño

**Tokens** (variables CSS en `globals.css` + `@theme` de Tailwind 4; los componentes solo usan tokens, así la marca de Quintana se aplica cambiando un archivo):

| Token | Valor provisorio (neutro) | Uso |
|---|---|---|
| `--color-bg` | `#F7F7F5` | fondo de página |
| `--color-surface` | `#FFFFFF` | tarjetas |
| `--color-border` | `#E2E2DE` | bordes |
| `--color-text` | `#1B1F22` | texto principal (contraste > 15:1) |
| `--color-text-muted` | `#5A6268` | secundario (≥ 4,5:1 sobre surface) |
| `--color-primary` / `-hover` | `#1F3A4A` / `#16303D` | acción principal, navegación activa |
| `--color-ok` (+ `-bg`) | `#1E7A46` / `#E6F4EC` | **solo** terminado / confirmado / bueno |
| `--color-warn` (+ `-bg`) | `#9A5B00` / `#FDF1DE` | **solo** pendiente / en proceso / regular |
| `--color-danger` (+ `-bg`) | `#B3261E` / `#FCE8E6` | **solo** con problema / descartado / malo |
| `--color-info` (+ `-bg`) | `#1D5E8C` / `#E7F0F7` | ayudas y medidas estimadas (nunca un estado) |
| `--radius-sm/md/lg` | 6 / 10 / 14 px | |
| `--space-*` | escala 4 px (4, 8, 12, 16, 24, 32, 48) | |
| `--font-sans` | system-ui (Inter si se aprueba) | 14 px base, 16 px en celular |

**Componentes base** (en `components/ui/`): `Button` (primario, secundario, peligro, fantasma; 44 px de alto mínimo en táctil), `Card`, `StatusChip` (un único mapa estado → color), `Tabs` (accesibles, con flechas), `EmptyState` (texto + una acción), `PageHeader`, `Sidebar`/`BottomNav`, `Sheet` (hoja inferior en celular), `Disclosure`, `Field`.

**Responsive:** escritorio ≥ 1024 (barra lateral), tablet 768–1023 (barra colapsada a íconos, ficha en hoja lateral), celular < 768 (barra inferior, tablas → tarjetas, botones fijos abajo).

**Accesibilidad:** contraste AA verificado por test sobre los tokens; foco visible (`outline` 2 px `--color-primary` + offset) en todo control; pestañas y diálogos con roles ARIA y teclado; los chips de estado llevan texto, no solo color; objetivos táctiles ≥ 44 px.

---

## 7. Puntos que necesito que decidas

1. **Administración › Usuarios.** Hoy no hay pantalla ni RPC para invitar usuarios o cambiar roles, y agregarlas tocaría la base y la seguridad (fuera de este alcance). Propuesta: en esta etapa, **lista de solo lectura** de miembros y roles de la empresa (con la consulta que ya permiten las políticas), y la gestión real queda para una tarea aparte. ¿De acuerdo?
2. **Modelos.** Hoy solo existe la aprobación de licencias. Propuesta: «Modelos y licencias» muestra el modelo en uso (nombre, versión, clases) en solo lectura + las aprobaciones. ¿De acuerdo?
3. **Rutas viejas** (`/panel`, `/relevamientos/[id]/resultados`, `/rutas/[id]/linea-tiempo`, `/admin/licencias`, `/relevamientos/lote`): propongo **redirigir** a la pantalla nueva en lugar de borrarlas. ¿De acuerdo?
4. **Ingeniero (validador) y borradores de informe:** hoy solo admin crea borradores. La tarea «armar informes» del ingeniero se cumple solo si es admin. ¿Lo dejamos así (el ingeniero ve los informes y el admin los arma) o es una decisión de permisos que querés revisar aparte?
5. **Tipografía:** ¿system-ui (cero dependencias) o Inter auto-alojada?

---

### Decisiones (2026-12-11)
1. **Usuarios:** lista de solo lectura. Invitar y cambiar roles queda como requisito previo al piloto en `ESTADO_Y_PROXIMOS_PASOS.md`.
2. **Modelos:** solo lectura, más las aprobaciones de licencia existentes.
3. **Direcciones viejas:** redirigen a las pantallas nuevas.
4. **Borradores:** los validadores pueden crear y editar borradores; emitir y compartir siguen siendo solo de admin. Va como parte propia, después de la 7, con migración, pgTAP y el mismo control en el route handler.
5. **Tipografías:** Inter (interfaz) e IBM Plex Mono (km, coordenadas y huellas digitales), auto-alojadas; ambas OFL, listadas en «Acerca de».
6. **Asistente, paso Archivos:** si el navegador informa conexión celular y el video pesa más de 500 MB, aviso «Este video pesa X GB. Te conviene subirlo con Wi-Fi.» sin bloquear.

## 8. Plan de implementación (Paso 3, después de tu aprobación)

Un commit por parte, compuerta completa en cada una y capturas en 1440×900, 1024×768 y 390×844:

1. Sistema de diseño (tokens, `components/ui/`) y navegación (barra lateral, barra inferior, visibilidad por rol, Acerca de).
2. Inicio por rol (reemplaza `/panel`).
3. Asistente de nuevo relevamiento (visual + lenguaje + «Cargar varios a la vez»).
4. Ficha con pestañas (fusiona ficha y resultados; parte `ProcessingRunsPanel`).
5. Revisión global.
6. Resto: Rutas (con Evolución), Demarcación, Informes, Administración, Verificar, Ingresar.
7. Lenguaje en toda la app + test de términos prohibidos.
8. Borradores de informe para validadores (§7.4).

Los tests existentes que verifican textos que el glosario cambia (por ejemplo «Detectado por IA») se adaptan solo en el texto esperado, manteniendo su intención, y se listan en cada commit.

**Prueba final (antes y después):** hecha el 2026-12-14, resultados en §9. Recorrer con Playwright, contando clics y pantallas,
- operador: «cargar un recorrido» (desde Inicio hasta «Procesando»);
- ingeniero: «revisar 10 deterioros y generar un borrador de informe».
La medición «antes» se toma sobre el estado actual al comenzar el Paso 3.

## 9. Estado de la implementación (PR #1)

### 9.1 Commits por parte

| Parte de §8 | Commit | Notas |
|---|---|---|
| 1. Sistema de diseño y navegación por rol | `c6b182d` | Incluye Acerca de, Administración › Usuarios y › Modelos (solo lectura, §7.1 y §7.2) y la redirección de `/admin/licencias`. |
| 2. Inicio por rol | `a336bce` | `/panel` es Inicio. |
| 3. Asistente de nuevo relevamiento | `78ff7a2` | Aviso de video pesado con datos móviles (§7.6) y «Cargar varios a la vez»; `/relevamientos/lote` redirige. |
| 4. Ficha con pestañas | `6765e49`, `c2f6a64` | El segundo arregla la ficha, que no abría (lo mostró una captura). `/resultados` redirige. |
| 5. Revisión global | `a4e5617` | |
| 6. Resto de las pantallas | `7d74919` | `/rutas/[id]/linea-tiempo` redirige a la pestaña Evolución. |
| 7. Lenguaje del usuario y test de términos prohibidos | `d6d460d` | |
| 8. Borradores de informe para el ingeniero (§7.4) | `661d947` | Migración, pgTAP y el mismo control en el route handler. |
| Prueba final y arreglos que encontró | `427a4b8`, `4448301`, `be01a92` (PR #2) | Ver §9.3. |

El PR #1 también trae el cierre de la auditoría (tandas 0 a 4), el asistente de 4 pasos (`5aafb76`), la grilla y las bandejas de revisión (`e33f4bf`) y la severidad visual (`2776e2e`), que son anteriores al rediseño.

### 9.2 Prueba final: antes y después

Pruebas E2E con Playwright (`web/e2e`, cómo correrlas en [GUIA_DE_PRUEBA.md](GUIA_DE_PRUEBA.md) §1.1). Se midieron tres versiones con los mismos datos y los mismos tres recorridos:

- **origin/main** (`b5e7469`): lo que está publicado hoy, antes de los 27 commits del PR.
- **Antes del rediseño** (`2776e2e`): el estado al empezar el Paso 3, como define §8. Ya tenía el asistente de 4 pasos y la grilla de revisión.
- **Después** (PR #1 más los arreglos del PR #2).

Cada celda es **clics / campos escritos / pantallas**. Clic: botón, enlace, pestaña, opción, archivo elegido o frenar el video. Pantalla: cada dirección distinta de la app por la que pasa el recorrido, incluida la de partida. Escritorio es 1440×900 y celular, 390×844.

| Recorrido | Dispositivo | origin/main | Antes del rediseño | Después |
|---|---|---|---|---|
| a) Operador: Inicio → cargar un recorrido (video + GPX + 1 mojón) → procesando | escritorio | 9 / 1 / 3 | 9 / 1 / 3 | 9 / 1 / 4 |
| | celular | 9 / 1 / 3 | 9 / 1 / 3 | 9 / 1 / 4 |
| b) Ingeniero: revisar 10 deterioros y armar un borrador de informe | escritorio | 35 / 2 / 6 ¹ | 11 / 2 / 6 ¹ | **9 / 2 / 4** |
| | celular | 35 / 2 / 6 ¹ | 11 / 2 / 6 ¹ | **10 / 2 / 4** |
| c) Ingeniero: encontrar y descargar el video con kilometraje | escritorio | 3 / 0 / 3 ² | 3 / 0 / 3 ² | 4 / 0 / 4 |
| | celular | 3 / 0 / 3 ² | 3 / 0 / 3 ² | 4 / 0 / 4 |

¹ En esas versiones el ingeniero no podía crear borradores: el recorrido se midió con el usuario admin. En origin/main tampoco había grilla: cada deterioro era elegirlo, decidir y guardar (3 clics). Las 6 pantallas incluyen volver al Panel para llegar a Informes.
² «Descargar video rotulado» no descargaba: abría el video en la misma pestaña y el usuario quedaba fuera de la app. Ese paso no se cuenta como pantalla.

**Lectura:**

- **a) Operador:** el esfuerzo es el mismo (9 clics y 1 campo). El asistente ya existía antes del rediseño. La pantalla de más del «después» es la ficha en «Resumen», donde el operador ve «Procesando» después de tocar Procesar.
- **b) Ingeniero:** con el rediseño pasa de 11 a 9 clics en escritorio (10 en celular, porque Informes está en «Más») y de 6 a 4 pantallas, y lo hace el ingeniero sin depender del admin. Contra origin/main (35 clics), casi toda la diferencia viene de la grilla, que es anterior al rediseño.
- **c) Video con kilometraje:** cuesta un clic y una pantalla más (la pestaña «Archivos»), pero ahora descarga de verdad y el usuario sigue en la app. El error de descarga estaba en todas las versiones y se arregló en `427a4b8`.
- **Objetivo de §1:** el operador carga un recorrido y el ingeniero revisa y arma el informe sin ver un término técnico. Los recorridos a) y b) lo cumplen en la interfaz nueva, verificado también por el test de lenguaje (parte 7).

Datos crudos de cada medición, con la lista de pantallas: `docs/ux/mediciones/<versión>__<dispositivo>__<recorrido>.json`.

### 9.3 Lo que encontró la prueba final

Arreglado en el PR #2 (`427a4b8`):

- **«Descargar» del video con kilometraje no descargaba:** abría el video en la misma pestaña. El atributo `download` no funciona con URLs de otro dominio, y el Storage siempre está en otro. Ahora la URL firmada se pide como adjunto.
- **El contador de Revisión no coincidía con la bandeja:** el menú, Inicio y Relevamientos sumaban deterioros de análisis cancelados, reprocesados o simulados (en la prueba, 170 en el menú contra 10 en la bandeja). Ahora usan la misma regla que la bandeja.

Observaciones menores, sin arreglar (para decidir):

- El contador del menú no se actualiza mientras se revisa en la misma pantalla: se pone al día al cambiar de pantalla.
- En la ficha, el título del Resumen dice «Listo: N deterioros para revisar» con el total detectado, aunque ya se hayan revisado algunos. Es el texto del diseño (§4.5) y tiene su propio test.
- En el asistente, la dirección queda en `?paso=2` durante los pasos 3 y 4: si se recarga la página, vuelve al paso 2.
- En el formulario de Informes, los desplegables (trabajo, ruta y sentido) y las fechas no tienen nombre accesible: un lector de pantalla los anuncia sin etiqueta.

### 9.4 Capturas

En `docs/ux/capturas/<ancho>x<alto>/`, en 1440×900, 1024×768 y 390×844 (JPEG, 2,7 MB en total), generadas con `pnpm e2e:capturas` sobre los datos de prueba:

`01-ingresar`, `02-inicio-operador`, `03-nuevo-relevamiento`, `04-inicio-ingeniero`, `05-relevamientos`, `06-ficha-resumen`, `07-ficha-video-y-mapa`, `08-ficha-deterioros`, `09-ficha-archivos`, `10-revision`, `11-rutas`, `12-ruta-evolucion`, `13-demarcacion`, `14-informes`, `15-informe-borrador`, `16-admin-usuarios`, `17-admin-modelos`, `18-acerca-de`, `19-verificar`.

### 9.5 Pendiente

- **Invitar usuarios y cambiar o quitar roles** (decisión §7.1): hoy Administración › Usuarios es de solo lectura. Es requisito previo al piloto; está detallado en [ESTADO_Y_PROXIMOS_PASOS.md](ESTADO_Y_PROXIMOS_PASOS.md).
- Las observaciones menores de §9.3.
