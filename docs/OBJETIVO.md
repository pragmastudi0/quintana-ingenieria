# Objetivo del Producto y Límites Técnicos

## 1. El problema que resuelve

Las empresas de demarcación vial suelen asumir compromisos de garantía sobre la pintura horizontal aplicada en rutas y caminos. Cuando la pintura se descascara, fisura o pierde continuidad antes del vencimiento de la garantía, el comitente tiende a atribuir la falla a la calidad del material o a una aplicación defectuosa.

En la práctica, gran parte de los deterioros prematuros de la demarcación tienen su origen en el **soporte (pavimento)**: fisuras longitudinales o transversales que se reflejan hacia la superficie, piel de cocodrilo por fatiga estructural, baches incipientes o parches mal consolidados que terminan desprendiendo la película de pintura.

Sin un registro ordenado, georreferenciado y fechado desde antes o desde el inicio de la obra, resulta muy difícil demostrar técnicamente ante el comitente la causa real del problema.

---

## 2. Objetivo del producto

Construir **evidencia técnica cronológica, trazable y defendible del mismo tramo vial** durante toda la vigencia de la garantía, vinculando el estado del pavimento (soporte) con la evolución visual de la demarcación.

El sistema busca que, frente a un reclamo de garantía o una auditoría de obra, el equipo técnico de la empresa pueda presentar un historial verificable del tramo que muestre:

1. **Dónde ocurrió exactamente** cada observación (ubicación `EPSG:4326` y progresiva calibrada sobre la ruta).
2. **Cuándo se registró** (fecha del relevamiento, recorrido previo o posterior a la aplicación de pintura, y vigencia de la garantía asociada).
3. **Qué se observó en imagen** (fotogramas de evidencia vinculados a videos originales intactos).
4. **Quién lo validó** (criterio explícito de un ingeniero, separado de la sugerencia automática).
5. **Que nadie alteró la prueba** (cadena de custodia mediante hashes criptográficos `SHA-256` y registros inmutables).

---

## 3. Cómo construye evidencia defendible

| Pilar | Implementación concreta en el sistema |
| --- | --- |
| **Evidencia cronológica del mismo tramo** | Proyección lineal sobre eje de ruta (PostGIS `ST_LineLocatePoint`), calibración por mojones de referencia y matriz lineal en tramos de `100 m × fechas` con comparador visual antes/después. |
| **Progresiva y ubicación trazables** | Sincronización de video con trazas `.gpx` y calibración por 1 o 2 mojones de referencia con factor de escala `f` y nivel de confianza explícito (`B` o `C`, nunca `A`), versionando recalibraciones sin mutar observaciones. |
| **Originales inmutables con `SHA-256`** | Al ingresar un video original, el worker calcula y registra su `SHA-256`; solo el worker puede escribir ese hash. Un trigger impide borrar el registro del original, cambiar su archivo o su hash, y en Storage los usuarios no pueden sobrescribir ni borrar originales. Los fotogramas de evidencia y los informes emitidos también quedan identificados por `SHA-256`. Detalle y límites en `ARQUITECTURA.md` §3. |
| **IA propone, profesional valida** | Las detecciones automáticas se guardan en una tabla de solo inserción (`observations`). Las decisiones humanas se registran aparte en `observation_validations` (también append-only) con usuario, fecha, decisión, clase/severidad corregida y nota técnica. |
| **Cruce soporte ↔ pintura en garantía** | Los trabajos de demarcación y sus vencimientos se vinculan automáticamente con los relevamientos coincidentes en ruta, sentido, progresivas y fechas, destacando los tramos de `100 m` donde empeoró la pintura en presencia de deterioro del pavimento. |
| **Informes defendibles y verificación pública** | Emisión de informes PDF versionados e inmutables (con marca de agua en borradores), acceso aislado para el comitente (`client_reader`) y portal público `/verificar` para comprobar localmente si un archivo coincide con un `SHA-256` registrado. |

---

## 4. Qué NO hace el sistema (límites técnicos declarados)

Estos límites se muestran de forma explícita en la interfaz y en todo informe PDF emitido para evitar interpretaciones fuera de alcance:

- **No mide retrorreflexión:** no reemplaza un retrorreflectómetro ni realiza mediciones reglamentarias bajo norma EN 1436 o equivalentes.
- **No mide profundidad de baches:** detecta y ubica visualmente deterioros en fotogramas; no realiza perfilometría láser ni reconstrucción 3D de profundidad.
- **No mide IRI (Índice de Rugosidad Internacional):** no evalúa confort ni regularidad longitudinal mediante perfilómetros inerciales.
- **La pintura es únicamente estimación visual:** el análisis de demarcación estima continuidad visible y contraste de color (método clásico adaptativo HSV/Lab) sobre fotogramas; no mide espesor seco/húmedo, adherencia ni dosificación de microesferas.
- **No produce progresivas topográficas:** toda progresiva es estimada o calibrada sobre GPX y mojones visibles, con confianza máxima `B` o `C` (nunca `A`).
- **No emite diagnósticos automáticos sin validación humana:** todo resultado automático queda pendiente hasta que un validador lo confirma o corrige (el aviso fijo «Modelo en prueba» se quitó por decisión del usuario, 2026-12-10).
- **No permite emitir informes finales con evidencia simulada o sin aprobación legal:** el sistema bloquea la emisión definitiva (`emit_report`) si el período incluye corridas simuladas (`mock`) o modelos marcados en revisión de licencia (`internal_review`).
- **No procesa vuelos de drones ni fotogrametría propia en esta etapa:** el alcance operativo actual se basa en relevamiento vehicular por video y GPX paralelo.
