# Protocolo de Captura en Ruta (iPhone + GPX)

Este instructivo define cómo grabar videos en ruta para asegurar máxima nitidez, trazabilidad horaria y alineación confiable con el trazado GPS.

---

## 1. Configuración obligatoria del iPhone

Antes de salir a relevar, verificar en el iPhone:

- **Aplicación:** usar exclusivamente la app **Cámara** nativa de iOS (no usar apps de terceros ni filtros).
- **Resolución y cuadros por segundo:** **4K a 30 fps** (*Ajustes → Cámara → Grabar video → 4K a 30 cps*).
- **HDR apagado:** desactivar **Video HDR** (*Ajustes → Cámara → Grabar video → Video HDR: Desactivado*). El HDR complica la exposición constante y altera colores de la demarcación.
- **Lente:** **1×** (cámara principal estándar). No usar gran angular `0,5×` (deforma bordes y líneas) ni zoom digital.
- **Soporte firme:** montar el teléfono en un soporte rígido sobre parabrisas o tablero, en orientación **horizontal fija**, sin vibraciones y apuntando al frente de la calzada (que se vean claramente el carril, las líneas de borde/eje y los carteles de kilómetro laterales).
- **Duración recomendada por archivo:** **hasta 10 minutos** por video (~4 a 4,5 GB en 4K). Para recorridos largos, cortar cada 10 minutos o al cambiar de tramo y usar la **Carga en lote** al volver.

---

## 2. Secuencia de grabación: GPX primero, video después

El video del iPhone únicamente guarda la ubicación inicial y no graba el track continuo. Por eso el archivo `.gpx` paralelo es la **fuente principal de GPS**.

1. **ANTES de empezar a filmar:** abrir la aplicación registradora de GPX en el mismo teléfono (o equipo sincronizado), verificar que haya tomado señal satelital estable e **iniciar la grabación del track `.gpx`**.
2. **Iniciar el video:** abrir la app Cámara nativa en modo Video (`4K · 30 fps · 1×`) y empezar a filmar.
3. **Durante el recorrido:** circular a velocidad pareja (típicamente 50–80 km/h) evitando maniobras bruscas. El worker muestrea 1 fotograma cada 3 metros y descarta tramos detenidos (`< 3 km/h`).
4. **DESPUÉS de terminar de filmar:** detener primero la grabación de video en la Cámara y **recién después** detener y guardar el track `.gpx`.

> **Por qué este orden es obligatorio:** si el GPX empieza antes y termina después que el video, todo el rango horario del `.MOV` queda cubierto (`90–100 %` de cobertura) y el sistema alinea automáticamente `com.apple.quicktime.creationdate` contra las marcas UTC del GPX.

---

## 3. Registro de carteles de kilómetro (mojones)

Durante el recorrido, llevar una planilla simple o nota de voz registrando cada cartel de kilómetro visible:

- **Minuto y segundo aproximado del video (`mm:ss`)** al pasar frente al cartel.
- **Número de kilómetro** indicado en el mojón (por ejemplo, `km 12` y `km 16`).
- **Sentido de circulación** (`ascendente` o `descendente`).

Conviene registrar **al menos 2 mojones** (idealmente uno cerca del inicio y otro cerca del final del video): eso permite calibrar el factor de escala `f` y elevar la precisión espacial de los puntos intermedios a **Confianza `B`** (con 1 solo mojón o por extrapolación queda en **Confianza `C`**).

---

## 4. Transferencia del original a la Mac (NO usar WhatsApp)

Para conservar el archivo original intacto y sus metadatos de fecha/rotación:

1. Conectar el iPhone a la Mac mediante **cable USB**.
2. Abrir la aplicación **Captura de Imagen** (*Image Capture*) de macOS.
3. Seleccionar los archivos `.MOV` originales y importarlos a una carpeta de trabajo local junto con los `.gpx` exportados.
4. Respaldar los originales antes de borrarlos del teléfono.

**Qué NO hacer nunca al transferir:**
- **NO enviar por WhatsApp, Telegram ni correo:** recomprimen el video, destruyen resolución y eliminan el metadato `com.apple.quicktime.creationdate`.
- **NO exportar versiones editadas o recortadas** desde la app Fotos ni editores de video: pierden la hora real de grabación (obligando a alinear `t = 0` manualmente con confianza `C`) y alteran el hash `SHA-256` del original.

---

## 5. Qué evitar en campo

- **Sol de frente:** evitar grabar con el sol bajo directamente sobre el parabrisas (encandilamiento, destellos y sombras muy largas que confunden fisuras y pintura).
- **Parabrisas sucio o con reflejos:** limpiar bien el vidrio por dentro y por fuera antes de salir; evitar papeles u objetos claros sobre el tablero que se reflejen en el vidrio y no activar el limpiaparabrisas durante la toma útil.
- **Lluvia, calzada mojada o niebla:** el agua en la calzada genera brillos especulares que ocultan fisuras y distorsionan el análisis visual de pintura; suspender la captura hasta que la superficie esté seca y con buena luz diurna.
- **Grabación nocturna:** la iluminación de faros no alcanza para evaluar fisuras ni contraste de demarcación.
- **Cambiar de lente o girar el teléfono** en medio de una toma.

---

## 6. Checklist rápido de campo

- [ ] Parabrisas limpio por dentro y por fuera; tablero despejado (sin reflejos).
- [ ] iPhone en soporte firme horizontal, app Cámara nativa, `4K / 30 fps`, `HDR apagado`, lente `1×`.
- [ ] Tracker GPX encendido **antes** de tocar Grabar en la Cámara.
- [ ] Anotados los `mm:ss` y números de al menos 2 carteles de km (`Mojón A` y `Mojón B`) y el sentido.
- [ ] Video detenido **antes** de finalizar y guardar el `.gpx`.
- [ ] Originales `.MOV` descargados a la Mac por cable con **Captura de Imagen** (sin recomprimir).
