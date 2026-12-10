# Auditoría independiente — 2026-12-10

Alcance: repositorio completo (`supabase/`, `worker/`, `web/`, `scripts/`, `docs/`), base local con PostGIS y API de Storage local. Modo **solo lectura**: no se modificó código, migraciones, tests ni configuración. Las demostraciones que escriben en la base se hicieron dentro de `BEGIN … ROLLBACK`. Las de Storage usaron un objeto de prueba propio que luego se borró con service role.

> **Nota de contexto:** durante la auditoría, otra persona o sesión (ni este auditor ni sus subagentes) hizo tres cosas:
> - commiteó los cambios que estaban pendientes como `b5e7469` («feat(detector): conectar rfdetr_rdd2022.onnx…»);
> - reinició el contenedor `supabase_db`;
> - detuvo el contenedor `worker-worker-1`.
>
> Lo auditado coincide con `b5e7469`, salvo `models/.gitkeep` y los archivos sin seguimiento en `models/` y `docs/VideoGPX_scripts_recuperados/`.

---

## 1. Resumen ejecutivo

1. La compuerta está **verde**:
   - pgTAP 204/204;
   - pytest 59/59 (50 unitarios + 9 de integración con `DATABASE_URL`);
   - ruff limpio;
   - Vitest 45/45;
   - lint, typecheck y build OK.

   Pero los tests **no cubren los caminos de ataque ni los casos geoespaciales reales**.
2. La base tiene RLS en las 26 tablas y las 3 vistas usan `security_invoker`. El aislamiento entre organizaciones y el de `client_reader` funcionan para lectura. El problema está en **qué puede escribir un miembro legítimo**.
3. **Problema 1 (Crítica):** cualquier miembro puede marcar un informe como `emitido` con un `UPDATE` o `INSERT` directo sobre `reports`, sin pasar por `emit_report`. Así se saltean los bloqueos `mock` e `internal_review`, y `/verificar` confirma como «informe emitido» cualquier hash inventado.
4. **Problema 2 (Crítica):** las políticas de Storage permiten **sobrescribir (upsert/PUT) videos originales, GPX y PDF emitidos**. Lo demostré por la API real: el contenido cambió de `ORIGINAL` a `ADULTERADO` con un usuario común.
5. **Problema 3 (Alta):** `survey_videos` solo protege 4 columnas y el sha ya registrado. Un miembro puede mover un original a otro relevamiento y cambiar `recorded_at`, duración, capítulo, desfase y estado, y también puede fijar `sha256` antes que el worker.
6. **Problema 4 (Alta):** los roles no se aplican en la base. `viewer` y `operator` pueden validar observaciones, emitir y compartir informes. Además, se pueden insertar validaciones directas con fecha futura que **ganan para siempre** sobre las validaciones reales.
7. **Problema 5 (Alta):** hay errores de progresiva con impacto de kilómetros:
   - con varios capítulos, el mojón se resuelve con la hora del capítulo equivocado (12 km de error en el caso de prueba);
   - la referencia lineal multiplica una fracción planar por un largo geodésico (−9 % en una L de 2 km);
   - fuera de los mojones, la progresiva se mide desde el inicio del eje (unos 98 km de salto).
8. En IA:
   - el decodificado de RF-DETR es **correcto** (contrastado contra las anotaciones reales);
   - el **agrupamiento** une deterioros distintos de la misma clase (26 baches a lo largo de 200 m quedan como 1 observación);
   - `evaluate-model.py` puede registrar un mAP de 0 sin avisar y además recorta el mAP por el umbral (0,570 contra 0,631).
9. Lo que está bien:
   - nunca aparece confianza «A»;
   - no hay dependencias AGPL/GPL en Python ni en la web (FFmpeg GPL va en la imagen Docker; ver B-12);
   - la service role key no llega al navegador;
   - no hay secretos en el historial;
   - no hay XSS;
   - los triggers de solo inserción cubren UPDATE y DELETE, **pero no TRUNCATE**, y `anon` y `authenticated` tienen el privilegio TRUNCATE.
10. **Recomendación:** antes de cualquier piloto con evidencia real, cerrar C-01, C-02, A-01, A-02 y A-03 (son cambios de políticas y triggers, acotados) y corregir A-04 a A-06 en el cálculo de progresivas.

---

## 2. Hallazgos

Convenciones:
- Las rutas de migración se abrevian con su prefijo numérico (`…213000_initial_schema.sql` = `supabase/migrations/20261208213000_initial_schema.sql`).
- «Demo SQL Dn» se refiere a `/private/tmp/claude-502/s/331779276861/scratchpad/demo/demo.sql`, ejecutado en transacción con ROLLBACK.
- Los scripts de los revisores están en `/private/tmp/claude-502/s/331779276861/scratchpad/agentA|agentB|agentC/`.

### Crítica

| ID | Área | Archivo:línea | Qué está mal | Cómo se demuestra | Impacto | Corrección propuesta | Estado |
|---|---|---|---|---|---|---|---|
| C-01 | Integridad / informes | `…090000_hito_2_6_defensible_reports.sql:95-135` (triggers), `:155-178` (políticas INSERT/UPDATE), `:212` (grant) | Los triggers de `reports` solo bloquean `contains_simulated=true`, un campo que **pone el propio usuario**. `authenticated` tiene INSERT y UPDATE sobre todas las columnas, así que se puede pasar un borrador a `emitido` (o insertarlo ya emitido) con cualquier `pdf_sha256` y `version_number` sin llamar a `emit_report`. | Demo SQL D1: `emit_report` falla correctamente («contiene resultados simulados»). Con el mismo usuario, `UPDATE reports SET status='emitido'…` devuelve `emitido`, y un `INSERT … status='emitido', pdf_sha256=repeat('d',64)` también. Después `verify_evidence_hash` como `anon` devuelve `informe_emitido` para ambos hashes. Es el mismo camino que un PATCH o POST de PostgREST con la anon key y una sesión. | Se pueden emitir informes «finales e inmutables» con resultados simulados o de modelos en `internal_review`, y el portal público certifica hashes falsos. Destruye la defendibilidad del producto. | Revocar INSERT y UPDATE de `status`, `version_number`, `pdf_sha256`, `pdf_storage_path`, `emitted_*` y `snapshot` para `authenticated` (grants por columna). Agregar un trigger que rechace `status='emitido'` salvo que venga de `emit_report` (por ejemplo, con un flag de sesión `set_config` local dentro de la RPC). Calcular `contains_simulated` en el servidor. | confirmado · **corregido en `3d5768b`** |
| C-02 | Integridad / Storage | `…220000_hito_1_1_storage_gps_and_rls_hardening.sql:151-163` (`survey_storage_update_org` en survey-videos y survey-gps); `…090000_…reports.sql:270-281` (`survey_reports_update`) | Las políticas UPDATE en `storage.objects` permiten **sobrescribir** objetos existentes (upsert/PUT) y, probablemente, renombrarlos o moverlos. | Con la API real como `piloto@vial.local`: POST `survey-videos/<org>/auditoria/prueba.mp4` con «ORIGINAL» devuelve 200. Luego POST con `x-upsert: true` y «ADULTERADO» devuelve 200, y la descarga da `ADULTERADO`. PUT devuelve 200. En `survey-reports` pasa lo mismo. DELETE de usuario se rechaza (403), así que solo falta cerrar UPDATE. | Se pierde de forma irreversible el original o el PDF emitido, y la fila de la base sigue «verificando» el hash viejo. Contradice «originales inmutables» (`docs/OBJETIVO.md` §2.5, `ARQUITECTURA.md` §3.2). | Eliminar las políticas UPDATE de `survey-videos` y `survey-reports`. Para reanudar subidas TUS alcanza con INSERT. Para el GPX, usar rutas únicas y `upsert:false` (ver B-03). Para los PDF, escribir desde el servidor con una ruta por versión. | confirmado (sobrescritura); «mover» es probable (usa el mismo permiso UPDATE y no lo probé) · **corregido en `3d5768b`** |

### Alta

| ID | Área | Archivo:línea | Qué está mal | Cómo se demuestra | Impacto | Corrección propuesta | Estado |
|---|---|---|---|---|---|---|---|
| A-01 | Integridad / originales | `…213000_initial_schema.sql:258-284` (trigger), `…220000_…:46-57` (política UPDATE) | `prevent_survey_video_mutation` solo protege bucket, path, nombre, tamaño y un sha ya cargado. El resto (`survey_id`, `recorded_at`, `duration_seconds`, `chapter_index`, `time_offset_seconds`, `upload_status`) lo puede editar cualquier miembro, y también puede fijar `sha256` mientras está en null. | Demo SQL D2: el UPDATE devuelve `survey_id` nuevo, `recorded_at=2000-01-01`, duración 1, `failed`, capítulo 7. Con `information_schema.column_privileges` se confirma INSERT y UPDATE sobre `sha256` para `authenticated`. | Se puede reasignar un original a otro relevamiento o fecha y alterar la base horaria de la sincronización GPS en reprocesos. Ver también A-10. | Grants por columna: el usuario solo crea la fila y marca el fin de la subida. Lo que sale del probe (`sha256`, `recorded_at`, duración, rotación) lo escribe solo service_role. El trigger debe congelar `survey_id`, `org_id` y `chapter_index` una vez `uploaded`. | confirmado · **corregido en `3d5768b`** |
| A-02 | Validación humana | `…220000_…:71-81` (política INSERT directa), `…213000_initial_schema.sql:355` (la vista ordena por `validated_at`) | `observation_validations` acepta INSERT directo vía PostgREST con `validated_at`, `decision` y clase libres. Eso se saltea las reglas de `validate_observation` (por ejemplo, «corregido» exige una clase) y el pase a `finalizado`. | Demo SQL D3: el INSERT de `corregido` sin clase y con `validated_at='2099-01-01'` se acepta. Después, una validación legítima por RPC (`rechazado`) **no cambia** el estado vigente, que sigue en `corregido @2099`. | Se puede falsificar o bloquear para siempre el «quién y cuándo validó», que es el pilar 4 del producto. | Quitar el INSERT directo (solo vía RPC) o forzar `validated_at = now()` y `validated_by = auth.uid()` con un trigger. Ordenar la vista por `id` o por `created_at` del servidor. | confirmado · **corregido en `3d5768b`** |
| A-03 | Autorización por rol | `validate_observation` (`…030000_…:80`), `emit_report` (`…100000_…:299`), `share_report_with_email` (`…090000_…:554`), todas las políticas basadas en `user_org_ids()`; `web/src/app/api/reports/[id]/pdf/route.ts:104-201` | Solo `set_run_license_status` verifica el rol. `viewer` y `operator` pueden validar, crear relevamientos, emitir y compartir. Contradice `docs/MANUAL_USUARIO.md:13-17` (emitir y compartir es de admin; viewer es de solo lectura; valida el validator). | Demo SQL D4: un `viewer` ejecuta `validate_observation` (resultado `confirmado`) e inserta un relevamiento. `demo2.sql`: un `operator` emite (`emitido v1`) y comparte. | La validación «por un ingeniero» y la emisión pierden valor probatorio. | Función `user_has_role(org, roles[])` y chequeos en RPC y políticas: validar con `validator` o `admin`; emitir, compartir y licencias con `admin`; `viewer` solo SELECT. Replicarlo en el route handler. | confirmado · **corregido en `3d5768b`** |
| A-04 | Progresivas / multicapítulo | `worker/src/vial_worker/handlers.py:468-478, 1184`; `chainage.py:249`; `web/src/components/SurveyUploadWorkspace.tsx:1118` | La web guarda el instante del mojón relativo al **primer** video (`p_video_id`). El worker lo resuelve con el inicio del capítulo que está procesando e ignora `cal_row["video_id"]`. | `agentA/t3.py`: mojón A en km 10 a las 02:00; capítulo 1 a las 13:00 y capítulo 2 a las 13:10. Para las 13:11:40, el capítulo 1 da km 21,6 y el capítulo 2 da km 9,6, es decir, **12 km de diferencia**. | Progresivas falsas en todo relevamiento de varios capítulos (GoPro, o iPhone si se corta), o `CalibrationError` y la corrida en error. | Convertir el instante del mojón a UTC absoluto con el `video_id` de la calibración y usarlo en todos los capítulos. Agregar un test de varios capítulos. | confirmado · **corregido en `64bf44b`** |
| A-05 | Referencia lineal PostGIS | `…040000_hito_2_1_routes_milestones_lrs.sql:386-387, 413-428` | (a) `ST_LineLocatePoint` sobre geometry 4326 devuelve una fracción en espacio planar (grados), y se multiplica por `ST_Length(geography)`. (b) Sin 2 mojones, o fuera de `[min_frac, max_frac]`, devuelve `frac*len/1000` medido desde el **inicio del eje** (la tabla `routes` no tiene km de origen) y lo marca C. | (a) SQL con literales: una L de 1 km al norte y 1 km al este en lat −34 da `frac=0,4534`, que calcula 905,4 m cuando lo real es 996,4 m (**−91 m, 9 %**). (b) Mojones km 100 en frac 0,10 y km 101 en frac 0,15, eje de 20 km: un punto en 0,0999 da km ≈ 2,0 en vez de ≈ 100. | Progresivas con error de decenas de metros en ejes con quiebres, y de decenas de km fuera del rango de mojones. | Proyectar en un SRID métrico local (UTM 20S/EPSG:32720 o POSGAR Faja) o calcular la fracción geodésica. Extrapolar desde el mojón más cercano con su km. Devolver `none` sin referencia. Agregar un test con un eje quebrado. | confirmado · **corregido en `64bf44b`** |
| A-06 | Worker / pérdida de datos | `worker/src/vial_worker/runner.py:83-85, 123`; `handlers.py:899-901` | Ante un SIGTERM (o un `JobCancelledError` sin cancelación real), `_cleanup_for_job` borra `frames/<run>` si cree que es el último `detect_defects`, aunque el trabajo vaya a reintentarse. Al reintentar, los JPEG faltantes se saltean **en silencio**. | `agentA/t4.py` con la cola simulada: «antes: [frame_0000001000.jpg] / después: frames dir existe? False». | La corrida llega a `revision_pendiente` «sin observaciones», es decir, falsos negativos silenciosos tras reiniciar el worker. | Limpiar solo si `run.status='cancelado'`. Si falta algún JPEG, `detect_defects` debe fallar. | confirmado · **corregido en `2aa5a40`** |
| A-07 | IA / agrupamiento | `worker/src/vial_worker/grouping.py:74, 94-106` | Un solo grupo activo por clase y sin mirar la posición de la caja. La distancia se mide contra el **último** fotograma del grupo, así que se encadena sin límite. | `agentB/grp.py`: 2 baches (izquierda y derecha) en el mismo fotograma quedan como 1 observación; 26 baches cada 8 m en 200 m quedan como **1 observación**. Lo confirmé leyendo el código (un único `active_by_class`). | Subconteo de deterioros y una sola progresiva para fallas extensas, en el núcleo del informe. | Asociar por IoU o centro de caja (compensando el avance del vehículo), permitir varios grupos por clase, poner un tope de longitud desde el primer fotograma y guardar el km de inicio y fin. | confirmado · **corregido en `2aa5a40`** |
| A-08 | IA / evaluación | `scripts/evaluate-model.py:36, 47-50` | Por defecto busca las imágenes en `dataset_dir/images`. Si una imagen falta, la reemplaza por una **imagen negra** sin aviso. En `data/rdd2022/test` las imágenes están en la raíz. | `agentB/evalsub.py 300` con la ruta por defecto: `mAP50 = 0.0` y 0 predicciones. | Con `--database-url` registra una evaluación falsa en `model_evaluations`, que es de solo inserción (no se puede corregir). | Fallar si falta una imagen. Contar e informar las imágenes evaluadas. | confirmado · **corregido en `2aa5a40`** |
| A-09 | Progresivas / desfase GPS | `worker/src/vial_worker/handlers.py:493-501, 545` | `track_origin` usa `recorded_at` crudo, sin `gps_time_offset_seconds`, mientras que `captured_at` sí lo incluye. | `agentA/t1.py §2`: reloj de cámara 3 h adelantado y offset −10800. En pts 0, 60, 120 y 240 s da km 10,0 fijo; lo esperado era 10,0 / 11,2 / 12,4 / 14,8. Con desfases chicos aparece un sesgo de velocidad × \|offset\|. | Progresiva de Etapa 1 errónea en todo relevamiento con desfase cuando no hay calibración ni eje. | `track_origin = inicio + gps_time_offset_seconds`, y un test con desfase distinto de 0. | confirmado · **corregido en `64bf44b`** |
| A-10 | Worker / caché entre organizaciones | `worker/src/vial_worker/storage.py:70-78`; `queue.py:331-355` | La caché se indexa solo por `<sha>.video`. Si un usuario fija en su video el `sha256` de un video de otra organización (A-01) mientras está en caché, el worker reutiliza ese archivo sin volver a calcular el hash. | Mecanismo confirmado (privilegio de columna y código de acierto de caché). No probé el caso completo con dos organizaciones. | Fotogramas y evidencias de otra organización bajo la propia, y un «SHA calculado por el worker» que es falso. | Cerrar A-01, indexar la caché por `video_id`+sha o recalcular el hash al reutilizar. | probable (falta un E2E con 2 organizaciones) · **corregido en `3d5768b`** |

### Media

| ID | Área | Archivo:línea | Qué está mal | Cómo se demuestra | Impacto | Corrección propuesta | Estado |
|---|---|---|---|---|---|---|---|
| M-01 | Solo inserción / TRUNCATE | `…213000_initial_schema.sql:295-305` y triggers equivalentes | Los triggers son `FOR EACH ROW` de UPDATE/DELETE: **no hay trigger de TRUNCATE**. Además, `anon` y `authenticated` tienen el privilegio TRUNCATE en las 26 tablas. | `information_schema.role_table_grants` lista TRUNCATE para anon y authenticated. Demo SQL D7: `SET ROLE anon; TRUNCATE observation_validations;` deja 0 filas (revertido). | Hoy PostgREST no expone TRUNCATE, así que no es explotable por la API. Pero cualquier conexión con esos roles, o service_role o postgres (worker, scripts), borra la evidencia sin que salte ningún trigger. | `REVOKE TRUNCATE … FROM anon, authenticated` y triggers `BEFORE TRUNCATE FOR EACH STATEMENT` en las tablas de evidencia. | confirmado · **corregido en `3d5768b`** |
| M-02 | Informes / comitente | `…090000_…:554-607`; `web/src/components/ReportDetailClient.tsx:243` | Se pueden compartir **borradores** y la política de SELECT no exige `emitido`. El mensaje de error permite averiguar qué emails están registrados («No existe un usuario registrado con el email…»). | `demo2.sql` y `demo3.sql`: el comitente ve `Borrador interno / borrador`; con `noexiste@x.com` aparece el mensaje de error. | El comitente ve detecciones sin validar; contradice `MANUAL_USUARIO.md:16`. | Exigir `status='emitido'` en la RPC, la política y la interfaz. Usar un mensaje genérico. | confirmado · **corregido en `3d5768b`** |
| M-03 | Informes / hash | `web/src/app/api/reports/[id]/pdf/route.ts:59-101` | Si la descarga del PDF guardado falla, se **regenera** un PDF «EMITIDO vN» con datos actuales y su propio `X-Report-SHA256`. | `agentC/d.mjs`: dos generaciones con pdf-lib dan hashes distintos (fechas internas). | Se entrega un «emitido» que no coincide con el hash registrado. | Para informes emitidos, servir solo el objeto guardado o devolver un error 5xx/409. | confirmado · **corregido en `3d5768b`** |
| M-04 | Exportación | `web/src/lib/export.ts:68-75` | El CSV no neutraliza las celdas que empiezan con `= + - @`. | `agentC/t.ts` produce `"=HYPERLINK(...)"` desde `technical_note`. | Inyección de fórmulas en Excel o Sheets. | Anteponer `'` a esas celdas. | confirmado · **corregido en `888e695`** |
| M-05 | Aislamiento | `…040000_…:345-347` (`project_point_on_route`, SECURITY DEFINER) | No verifica que la ruta pertenezca a la organización del usuario. | Demo SQL D5: un usuario de otra organización ve 0 rutas, pero la RPC le devuelve `chainage_km 5.544, fraction 0.5` sobre la ruta ajena. | Sirve de oráculo de la geometría y los mojones de otra organización (requiere conocer el UUID). | Filtrar con `org_id in user_org_ids()` o pasar a SECURITY INVOKER. | confirmado · **corregido en `3d5768b`** |
| M-06 | Recalibración | SQL `save_survey_chainage_calibration` (`…110000_…`) contra `claim_next_job` (`…013000_…:125`) | Encola `recalculate_chainage` para corridas `finalizado`, pero `claim_next_job` las excluye: **nunca corre**. Las corridas en `procesando` no se recalculan, así que una corrida mezcla versiones de calibración. | Lectura cruzada de los dos filtros de estado. | Una recalibración informada como aplicada no se aplica. | Permitir ese tipo de trabajo en corridas `finalizado` y encolar al final de la corrida si cambió la calibración activa. | confirmado (lectura) · **corregido en `64bf44b`** |
| M-07 | Progresivas / sentido | `worker/src/vial_worker/chainage.py:67-69, 434-442`; `web/src/lib/chainage.ts:539-542` | Con 2 mojones se usa la pendiente del sentido **declarado**. Si contradice los datos, solo se genera una advertencia. | `agentA/t1.py §3`: A en km 10, B en km 9, declarado ascendente. En el instante de B da km 11,0 (error de 2 km) y se guarda. | Calibración B inconsistente con sus propios mojones. | Usar la pendiente con signo `(kmB−kmA)/(dB−dA)` o bloquear el guardado. | confirmado · **corregido en `64bf44b`** |
| M-08 | GPS / detenido | `chainage.py:134-139`; `gps.py:103-127, 691-698` | El ruido GPS con el vehículo detenido acumula distancia. | `agentA/t1.py §6`: 5 minutos detenido con σ=2 m suman 1046 m falsos (unos 12 km/h). | Sesgo en el factor f y en la progresiva. Además, el filtro de detenido y el muestreo cada 3 m no se activan. | Filtrar por velocidad o desplazamiento mínimo antes de acumular. | confirmado (sintético) · **corregido en `64bf44b`** |
| M-09 | Disco / caché | `runner.py:108-109`; `handlers.py:1333-1339` | En `error_recuperable` no se limpia (video de varios GB y fotogramas), `recalc-<run>.gpx` nunca se borra, y no hay TTL ni tope de disco. | Lectura y simulación (`agentA`). | El disco del worker se llena. | Recolector por antigüedad o tamaño y conteo de referencias por sha. | confirmado · **corregido en `2aa5a40`** |
| M-10 | IA / métrica | `scripts/evaluate-model.py:39`; `detector.py:304` | El AP se calcula solo con detecciones por encima de 0,25. | `agentB` (300 imágenes): mAP50 0,5704 con umbral 0,25 contra 0,6308 con 0,001. | El mAP queda subestimado unos 6 puntos y no es comparable con Colab. Ojo: `PROGRESO.md §5` informa 0,4602 sobre el test completo con este recorte. | AP con umbral 0,001; P y R al umbral de operación, en una pasada aparte. | confirmado · **corregido en `2aa5a40`** |
| M-11 | IA / severidad | `worker/src/vial_worker/detector.py:69-76` | `proposed_severity` se deriva de la **confianza** del modelo (≥ 0,85 da «alta»). | Lectura y prueba (`agentB`). No está documentado en `docs/` ni en la interfaz. | Una severidad sin base técnica llega a la exportación y a la validación. | No proponer severidad, o derivarla de la geometría con una advertencia. | confirmado · se mantuvo rotulada como sugerida en `44783c9`; **reemplazada por severidad visual asignada por el ingeniero (2026-12-11): `proposed_severity` queda vacío** |
| M-12 | Pintura | `worker/src/vial_worker/paint_segmenter.py:437-460` | Cortes fijos en `x` para separar borde y eje. «Sin línea» da 0 % y no «no evaluable». Con un solo borde da 100 %. | `agentB/paint.py`: solo el borde derecho da 100 %; eje en curva da 0 %; sombra sobre la mitad sigue dando 100 %. | Los agregados de 100 m promedian valores engañosos. | Separar izquierdo y derecho, devolver null si no es evaluable, y posición lateral por las líneas detectadas. | confirmado · **corregido en `2aa5a40`** |
| M-13 | Simulado y real | `handlers.py:855-859, 1045-1054`; `queue.py:850-866` | Cada tramo reescribe `processing_runs.model_name` con el detector que usó (y de ahí sale `is_simulated`). No se valida que el modelo cargado sea el pedido. | Con un worker queda coherente (cae a mock y toda la corrida queda como mock). Confirmé que si se pide `v2` y está cargado `v1`, se usa v1 sin error. | Con varios workers configurados distinto, una corrida «real» puede tener observaciones mock, o al revés. | Fijar el detector por corrida, rechazar si no coincide, o `is_simulated = bool_or` de las observaciones. | probable (falta una prueba con 2 workers) · **corregido en `2aa5a40`** |
| M-14 | Cola | `handlers.py:1057-1133, 1287-1288` | La decisión de «último trabajo» (`count_pending_jobs`) se toma fuera de la transacción de `complete_job`. | Lectura. | Con 2 o más workers, la corrida puede quedar en `procesando` para siempre. | Decidirlo dentro de `complete_job` con la corrida bloqueada `FOR UPDATE`. | probable · **corregido en `2aa5a40`** |
| M-15 | Derivados | `handlers.py:1249-1281`; `storage.py:324` | Al reintentar `render_labeled_video` se vuelve a subir con `x-upsert:true`, pero la fila inmutable conserva el sha anterior. | Lectura. | El hash registrado no coincide con el archivo derivado. | No volver a subir si la fila existe, o usar una ruta por intento. | probable · **corregido en `2aa5a40`** |
| M-16 | Repositorio | `.gitignore:29-33` | `models/*.zip`, `models/exports/**/*.onnx` y `models/rfdetr_rdd2022.json` no están ignorados: son 5 GB, incluido el dataset RDD2022 (CC BY-SA). | `git check-ignore` devuelve exit 1; aparecen en `git status`. | Un `git add .` subiría GB y datos con licencia viral. Además, el `.json` que exige `run-worker-docker.sh` no está versionado. | Ignorar `models/**` salvo `.gitkeep`, y versionar el `.json` de metadata aparte. | confirmado · **corregido en `6514d17`** |
| M-17 | Tests | `worker/tests/*`, `web/src/**/*.test.*`, `supabase/tests/*` | Faltan los tests críticos: escrituras directas por PostgREST (C-01, A-02), Storage upsert (C-02), roles (A-03), varios capítulos (A-04), eje quebrado (A-05), desfase distinto de 0 (A-09), ruido GPS, route handler de informes y middleware. Hay nombres engañosos: `test_parse_gpx_and_interpolate_every_3m` no prueba los 3 m; `test_b_lease_expiry…without_duplicate_results` no ejecuta handlers; `report-pdf.test.ts:141` («sin claims prohibidos») solo verifica el descargo. Los tests de integración se saltean sin `DATABASE_URL` (en CI sí corren). | Lectura de los tests y la compuerta (sección 3). | La compuerta verde da una falsa seguridad. | Agregar los tests citados. | confirmado · **corregido en `888e695`** |

### Baja

| ID | Área | Archivo:línea | Qué está mal | Cómo se demuestra | Impacto | Corrección propuesta | Estado |
|---|---|---|---|---|---|---|---|
| B-01 | Funciones SECURITY DEFINER | `…050000_…:110, 163`; `start_survey_processing`, `user_all_org_ids`, `can_read_report_storage_object` | `anon` tiene EXECUTE (privilegios por defecto no revocados). `sync_*` escribe sin controlar la organización. | Consulta a `pg_proc` con `has_function_privilege('anon',…)` da true. Demo SQL D6: `anon` ejecuta `sync_marking_works_for_survey` sin error. | Bajo: solo recalcula vínculos según reglas, pero es superficie innecesaria. | `REVOKE EXECUTE … FROM public, anon` en todas, y en `sync_*` también de `authenticated`. | confirmado · **corregido en `3d5768b`** |
| B-02 | Storage | `…110000_…:163-170` | Cualquier miembro puede insertar JPEG arbitrarios en el bucket de evidencia `survey-frames`. | Política INSERT sin restricción de ruta. | Contaminación del bucket de evidencia. | Restringir a `<org>/<survey>/milestones/…`. | confirmado (lectura) · **corregido en `3d5768b`** |
| B-03 | GPX | `SurveyUploadWorkspace.tsx:561-566`; `BatchUploadWorkspace.tsx:309-312` | El GPX se sube con `upsert:true` a `org/survey/<nombre>`. | Lectura (`agentC`). | Volver a subir con el mismo nombre reemplaza en silencio la base GPS de corridas previas. | Ruta única por subida, `upsert:false` y registrar el sha del GPX. | confirmado · **corregido en `3d5768b`** |
| B-04 | PDF borrador | `web/src/lib/report-pdf.ts:233-236, 370-387` | Un borrador limpio solo dice «BORRADOR» en la portada. | Lectura. | Las páginas interiores pueden hacerse pasar por definitivas. | Marca de agua en todas las páginas. | confirmado · **corregido en `888e695`** |
| B-05 | Funcionalidad incompleta | `web/src` (sin referencias a `set_run_license_status`) | No hay interfaz para aprobar licencias, y el modelo por defecto queda en `internal_review`. | `grep`. | Ningún informe es emitible desde la interfaz sin un SQL manual; el manual lo presenta como función del admin. | Pantalla de admin con motivo y registro (hoy `set_run_license_status` **no pide motivo ni registra un evento**). | confirmado · **corregido en `888e695`** |
| B-06 | Agrupamiento | `handlers.py:888, 942` | Se agrupa dentro de cada tramo de 120 s. | Lectura. | Un deterioro en el borde entre tramos queda duplicado. | Agrupar por corrida al cierre. | confirmado (lectura) · **corregido en `2aa5a40`** |
| B-07 | GPS / bordes | `gps.py` `sample_at_time` frente a `interpolate_position`; `chainage.py` | Márgenes de 10 s contra 1 s fuera del GPX. Un fotograma justo en el mojón se marca extrapolado (C) por redondeo, y Python y TS discrepan en ese caso. Con duración nula se procesa solo `[0, 1 s)` (`handlers.py:398-404`). | `agentA/t1.py §4b-5` y `t2`. | Errores puntuales de hasta unos 160 m y confianza inconsistente. | Unificar márgenes y tolerancias y fallar si falta la duración. | confirmado · **corregido en `64bf44b`** |
| B-08 | Cabeceras web | `web/next.config.ts` | No hay CSP ni `frame-ancestors`. | Lectura. | Clickjacking en los botones de emitir y compartir. | Agregar cabeceras de seguridad. | confirmado · **corregido en `888e695`** |
| B-09 | `/verificar` | `web/src/components/HashVerifier.tsx:65` | `file.arrayBuffer()` carga el archivo entero en memoria. | Lectura. | Con videos de 4 GB, el navegador probablemente falla. | Hash incremental por bloques (WASM). | probable (falta probar con un archivo grande) · **corregido en `888e695`** |
| B-10 | Rol en la interfaz | `informes/[id]/page.tsx:29`; `panel/page.tsx:60` | El rol mostrado es el de la primera membresía. | Lectura. | Interfaz incoherente con varias organizaciones (los datos siguen protegidos por RLS). | Elegir la organización activa. | confirmado · **corregido en `888e695`** |
| B-11 | Dependencias | `web/pnpm-lock.yaml` | `pnpm audit` da 9 vulnerabilidades: 2 críticas (`tinypool` vía vitest), 2 altas (`postcss` vía next) y 5 moderadas. Todas en desarrollo o build. | Sección 3. | Bajo en producción. | Actualizar vitest (≥ 4.1.12) y next/postcss. | confirmado · **corregido en `888e695`** |
| B-12 | Licencias | `worker/Dockerfile:7`; `video_labeler.py:441` | FFmpeg de Debian (GPL, libx264) va dentro de la imagen. Se invoca como proceso aparte, así que no contamina el código propio. | Lectura. | Si se distribuye la imagen, hay que cumplir la GPL (ofrecer el código fuente). | Documentarlo, o usar una compilación LGPL con otro codificador. | confirmado · **corregido en `888e695`** |
| B-13 | Inmutabilidad secundaria | `video_frames`, `frame_paint_metrics`, `paint_segment_aggregates` | No tienen trigger de solo inserción, aunque `video_frames.sha256` se certifica en `/verificar`. | Listado de `pg_trigger`. | Solo service_role puede alterarlas, pero sin rastro. | Trigger de solo inserción en `video_frames`. | confirmado · **corregido en `3d5768b`** |
| B-14 | Documentación | `ARQUITECTURA.md:141` («24 tablas»; son 26); `ARQUITECTURA.md` §3.2 y `OBJETIVO.md` («Triggers impiden… alterar originales»); `MANUAL_USUARIO.md:13-17` (roles); `PROGRESO.md §5` (mAP recortado) | Las afirmaciones contradicen C-02, A-01, A-03 y M-10. El entorno local usa Python 3.14 y el proyecto declara 3.12. | Consulta de `pg_class` y hallazgos citados. | Los documentos prometen garantías que el código no da. | Actualizar los documentos al corregir. | confirmado · **corregido en `888e695`** |


### Encontrados durante la corrección (tanda 1)

| ID | Área | Archivo:línea | Problema | Evidencia | Impacto | Corrección | Estado |
|---|---|---|---|---|---|---|---|
| N-01 | Aislamiento / políticas | `…220000_…:17,30,42,55,67,80`, `…040000_…:43,56`, `…090000_…:162,175,202` | En las subconsultas de las políticas, `r.org_id = org_id` resuelve las dos columnas a la tabla interna: la condición es siempre verdadera. | Lectura de las políticas y test pgTAP `13_audit_integrity` (insertar con `route_id` de otra organización). | Se podían crear relevamientos, informes u obras que referencian rutas o relevamientos de otra organización. | Reescribir las políticas calificando `<tabla>.org_id`. | confirmado · **corregido en `3d5768b`** |
| N-02 | Licencias / corridas | `processing_runs` (default `license_status='verified'`; grant INSERT a `authenticated`) | Un miembro podía insertar directamente una corrida «verificada», salteando `start_survey_processing` y el control de licencias del modelo. | Test pgTAP `13_audit_integrity`. | Informes emitibles con resultados de modelos sin licencia verificada. | Revocar INSERT/UPDATE/DELETE directos; las corridas se crean solo por RPC. | confirmado · **corregido en `3d5768b`** |

**Tests existentes adaptados en la tanda 1** (autorizado por el usuario: «adaptar la llamada, mantener la intención»; no se cambió ninguna aserción):
- `supabase/tests/01_rls_and_immutability.test.sql`: el UPDATE de `survey_videos` marca solo `upload_status` (A-01); los dos INSERT directos en `observation_validations` se ejecutan como `service_role` (A-02).
- `supabase/tests/10_reports_and_client_reader.test.sql`: la emisión corre como `service_role` con la firma nueva de `emit_report`, un actor admin y el objeto `v1.pdf` en `storage.objects`; se comparte después.
- `supabase/tests/11_verify_privacy_and_internal_review.test.sql`: el informe pre-emitido del fixture se inserta con el marcador `app.emit_report_id`; `emit_report` corre como `service_role` con el objeto `v4.pdf`; se agregaron cambios de rol alrededor de `set_run_license_status`.
- `worker/tests/test_queue_integration.py`: el teardown deshabilita `trg_video_frames_immutable` para limpiar; la semilla de caché usa el nombre nuevo `<video_id>-<sha>.video`.

**Verificación HTTP de C-02** (API real de Storage, `piloto@vial.local`, tras `supabase db reset`): en `survey-videos` y `survey-gps`, POST nuevo → 200; POST con `x-upsert: true` → 400 (RLS); PUT → 400 (RLS); el contenido descargado sigue siendo `ORIGINAL`. POST de un cliente en `survey-reports` → 400 (RLS).

**Tests existentes modificados en la tanda 2** (cambio de intención autorizado por el usuario el 2026-12-10: A-05, «sin referencia → none»):
- `supabase/tests/05_routes_and_lrs.test.sql`: el caso «ruta sin mojones» espera confianza `none` y km nulo (antes C y km desde el inicio del eje).
- `worker/tests/test_lrs_projection.py`: el mismo caso (confianza `none`, km `None`).

**Nota sobre B-07:** se unificaron los márgenes de los extremos del GPS (1 s), la tolerancia en el mojón (1 cm) y la falla sin duración. La regla dentro de huecos mayores a `max_gap` sigue siendo distinta: el muestreo de mojones admite instantes cerca de un punto real y el de fotogramas no interpola a través del hueco. Cada criterio lo fija un test existente; está documentado en `docs/DECISIONES.md` y en `testdata/chainage_parity.json`.

**Tests existentes modificados en la tanda 3** (cambio de intención autorizado por el usuario el 2026-12-10: M-13, «no quiero nada simulado, tiene que ser siempre real»):
- `worker/tests/test_detector_and_grouping.py`: `test_load_detector_falls_back_to_mock_when_model_missing` pasa a `test_load_detector_fails_without_simulated_fallback_when_model_missing` y espera `DetectorUnavailableError`. En `test_load_detector_uses_onnx_with_threshold_override_and_mock_when_missing` (ahora `…_and_fails_when_missing`), la segunda mitad espera el error.
- `worker/tests/test_queue_integration.py`: `test_detect_defects_persists_onnx_threshold_and_falls_back_to_mock` pasa a `…_and_fails_without_model`. Espera el error y que la corrida conserve su modelo real (no `mock`).

**Notas de la tanda 3:**
- **M-11** cerrado el 2026-12-11: el sistema ya no deriva severidad de la confianza; la asigna el ingeniero al validar (ver DECISIONES, «Severidad visual»).
- **M-12:** el usuario fijó el criterio. Asfalto visible sin línea es 0 %; `null` solo si la zona no se puede leer.
- **M-13:** reprocesar con un número de versión que el worker no tiene cargado ahora falla (error no recuperable), en vez de usar otro modelo.
- **A-07 / B-06:** el agrupamiento ocurre una sola vez por corrida, en el último tramo de detección que termina. Lo elige `finish_detection_segment` con la corrida bloqueada. Las observaciones aparecen al final de la corrida, no tramo a tramo.
---

**Tests existentes modificados en la tanda 4** (llamada adaptada con la intención intacta, según «Adaptar la llamada, mantener la intención», y renombres pedidos en M-17):
- `supabase/tests/11_verify_privacy_and_internal_review.test.sql:145,154` y `supabase/tests/14_audit_roles.test.sql:81,93`: se agrega el motivo a `set_run_license_status`. Org B, operator y validator siguen rechazados, y el admin sigue aprobando.
- Renombres sin cambio de aserciones:
  - `test_gps.py`: `test_parse_gpx_and_interpolate_every_3m` pasa a `test_parse_gpx_speeds_and_interpolate_midpoint`.
  - `test_queue_integration.py`: `test_b_lease_expiry_allows_takeover_without_duplicate_results` pasa a `..._and_rejects_late_completion`.
  - `report-pdf.test.ts`: «… y sin claims prohibidos» pasa a «… con marca de agua y descargo …».
- `web/src/test/setup.ts` (configuración, no un test): con vitest 4, jsdom trae `URL.createObjectURL` y los tests de subida esperaban 5 s un `loadedmetadata` que jsdom nunca emite. Se restaura el entorno de vitest 3.
- Tests nuevos de M-17:
  - `audit-t4-middleware.test.ts`: falló primero porque `/admin` no estaba protegido.
  - `test_audit_t4_sampling.py`: muestreo cada 3 m real. Pasó de entrada: el código era correcto y faltaba la cobertura.
  - Afirmaciones prohibidas en `audit-t4-export-pdf.test.ts`: con control positivo; pasa porque el PDF no las contiene.
- B-09 se resolvió con un SHA-256 incremental propio en TypeScript (`web/src/lib/sha256-stream.ts`), sin la dependencia `hash-wasm` del plan. Se verifica contra `crypto.subtle` en los bordes de bloque.

## Verificación de cierre (2026-12-10, después de la tanda 4)

Mini-auditoría de los hallazgos Críticos y Altos sobre la base recién reseteada (`supabase db reset`), en el commit `888e695`.

- Se re-ejecutaron sin cambios los demos originales (`demo.sql`, `demo2.sql` y `demo3.sql`). La única diferencia es `ON_ERROR_ROLLBACK`, para que un ataque rechazado no aborte los siguientes.
- Se corrió el demo HTTP de Storage contra la API local.
- Se revisaron privilegios en `information_schema` y `pg_proc`.
- Se corrieron los tests específicos de cada hallazgo.

**Compuerta completa:** pgTAP 17 archivos / 333 tests, ruff OK, pytest 108 pasados (0 salteados, con `DATABASE_URL`), lint, typecheck, Vitest 26 archivos / 105 tests, build OK y `pnpm audit` sin vulnerabilidades.

| ID | Demo o comprobación | Resultado antes | Resultado ahora | Tests que lo cubren | Estado |
|---|---|---|---|---|---|
| C-01 | D1a–D1d; llamada directa a `emit_report` | `UPDATE`/`INSERT` directo a `emitido` con hash arbitrario, y `/verificar` lo certificaba | `permission denied for table reports` (UPDATE e INSERT). `emit_report` como authenticated da `permission denied for function`. Como service_role exige que el PDF exista en Storage. `verify_evidence_hash` no reconoce ninguno de los dos hashes. Ninguna columna de emisión es escribible por `authenticated`. La clave service_role solo aparece en `lib/supabase/admin.ts` y en el route handler. | pgTAP 13 (14 aserciones C-01), `route.audit.test.ts` | **cerrado** |
| C-02 | HTTP: POST `x-upsert`, PUT y DELETE de un usuario admin sobre objetos existentes en `survey-videos`, `survey-gps` y `survey-reports` | El contenido pasaba de `ORIGINAL` a `ADULTERADO` | 403 «new row violates row-level security policy» (400 en PUT y DELETE). El contenido final sigue siendo `ORIGINAL` en los tres buckets. No hay políticas UPDATE ni DELETE en `storage.objects`. | pgTAP 13 (C-02), `audit-t1-uploads.test.tsx` | **cerrado** |
| A-01 | D2 | Se cambiaban `survey_id`, `recorded_at`, duración, estado y capítulo | `permission denied for table survey_videos`. `authenticated` no puede escribir `sha256`, `recorded_at`, duración ni desfase. El trigger congela relevamiento, organización, capítulo y estado una vez subido. | pgTAP 13 (A-01), `audit-t1-uploads.test.tsx` | **cerrado** |
| A-02 | D3, D3b | Una validación con fecha 2099 tapaba las posteriores | INSERT directo: `permission denied`. La validación por RPC queda vigente con la fecha del servidor. | pgTAP 13 (A-02) | **cerrado** |
| A-03 | D4, `demo2.sql`; B-05 | Un viewer validaba y creaba relevamientos; un operador emitía y compartía | Viewer: «Observación no encontrada o sin permisos» y violación de RLS en `surveys`. Operador: «No se pudo compartir el informe» y sin permiso para emitir. Licencias: la firma sin motivo ya no existe. | pgTAP 14 (20 aserciones A-03), pgTAP 17, `audit-t1-report-roles.test.tsx` | **cerrado** |
| A-04 | Mojón tomado en el capítulo 2 | Se aplicaba relativo al capítulo 1 | El instante se ancla al video de la calibración para todos los capítulos, y la web envía el video realmente mostrado. | `test_a04_milestone_is_anchored_to_calibration_video_for_every_chapter`, `audit-t2-calibration-video.test.tsx`, pgTAP 15 | **cerrado** |
| A-05 | Eje en L de 1 km + 1 km en latitud −34 | Fracción en grados por largo geodésico | Fracción y largo en EPSG:32720. Fuera de los mojones se extrapola desde el más cercano (C). Sin referencia: `none`. | pgTAP 15 (13 aserciones A-05) | **cerrado** |
| A-06 | SIGTERM sin cancelación real | Se borraban los fotogramas y había falsos negativos | Sin cancelación real, el trabajo vuelve a la cola con sus fotogramas. Si falta un JPEG listado, el trabajo falla. | `test_a06_*` (4) | **cerrado** |
| A-07 | Dos baches lado a lado; 26 baches cada 8 m | 1 observación en cada caso | 2 observaciones, y una por bache. Tope de 25 m con km de inicio y fin. | `test_a07_*` (4), pgTAP 16 | **cerrado** |
| A-08 | Imagen faltante o ilegible | Se usaba una imagen negra sin aviso | Error explícito, y se cuentan las imágenes evaluadas. | `test_a08_*` (3) | **cerrado** |
| A-09 | Desfase GPS de 3 h | `track_origin` sin el desfase | `track_origin` incluye `gps_time_offset_seconds`. | `test_a09_track_origin_includes_gps_time_offset` | **cerrado** |
| A-10 | Dos videos con el mismo sha declarado | Compartían la caché entre organizaciones | La caché va por `<video_id>-<sha>` y se re-hashea si el sha no viene del propio video. | `test_a10_*` (2) | **cerrado** |

Otras comprobaciones:
- D5: otra organización proyecta sobre una ruta ajena y obtiene `null` (M-05).
- D6: `anon` recibe `permission denied for function sync_marking_works_for_survey`. Solo `verify_evidence_hash` es ejecutable por `anon` (B-01).
- D7: TRUNCATE da `permission denied`, y ningún rol `anon` o `authenticated` tiene ese privilegio (M-01).
- D8: el comitente ve 0 relevamientos, observaciones, videos e informes no compartidos.
- `demo3.sql`: un borrador compartido no es visible para el comitente (M-02).

**Decisiones posteriores al cierre (`44783c9`):**
- M-11: se mantiene la severidad propuesta, pero rotulada «Sugerida por el modelo según su confianza – no es una medición» en la interfaz y la exportación, y sin severidad en el PDF.
- Corridas `mock`: no se eliminan, pero solo las crean service_role y las conexiones directas del backend. Un trigger las rechaza en sesiones `authenticated` o `anon` (pgTAP 18).
- Tests existentes adaptados: `02_queue_and_worker.test.sql:56,71,217,246` y `03_frames_gps_and_stub_status.test.sql:76` pasan de `'mock'` al modelo real en llamadas de usuario, con las aserciones intactas.

## 3. Resultado real de la compuerta

| Comando | Resultado |
|---|---|
| `supabase db reset` | OK: migraciones y seed aplicados («Finished supabase db reset on branch main»). |
| `supabase test db` | **PASS**: 12 archivos, **204/204** («All tests successful»). |
| `cd worker && uv run ruff check .` | «All checks passed!». |
| `cd worker && uv run pytest -v` (sin `DATABASE_URL`) | **50 passed, 9 skipped** (los 9 de `test_queue_integration.py` se saltean). |
| `DATABASE_URL=… uv run pytest tests/test_queue_integration.py -v` | **9 passed** en 7,9 s. Ojo: corrió con el worker Docker vivo apuntando a la misma base. |
| `cd web && pnpm lint` | «No ESLint warnings or errors». Aviso: `next lint` está deprecado. |
| `pnpm typecheck` | OK (exit 0). |
| `pnpm test` | **17 archivos, 45/45**. |
| `pnpm build` | OK: 19 rutas y middleware de 95,2 kB. |
| `pnpm audit` | 9 vulnerabilidades: 2 críticas, 2 altas, 5 moderadas (ver B-11). Exit 1. |
| `uvx pip-audit` (worker) | «No known vulnerabilities found». |

---

## 4. Revisado y correcto

- **RLS:** activa en las 26 tablas. Las 3 vistas tienen `security_invoker=true`.
  - Un usuario de otra organización ve 0 rutas (D5).
  - `client_reader` ve 0 relevamientos, observaciones, videos e informes no compartidos, y no puede cancelar corridas (D8).
  - `user_org_ids()` excluye a `client_reader`.
- **Funciones SECURITY DEFINER:** las 25 tienen `search_path` fijo. Las RPC de cola (`claim_next_job`, `complete_job`, `fail_job`, `renew_job_lease`, `reap_expired_jobs`, `mark_job_not_implemented`) son exclusivas de service_role.
- **`verify_evidence_hash`:** solo devuelve existencia, tipo, fecha y versión, sin coordenadas, organización ni contenido. Su debilidad es aguas arriba (C-01, A-01).
- **Storage:** los 5 buckets son privados, con límites de tamaño y MIME. No hay política DELETE para usuarios: el DELETE de usuario se rechaza (403).
- **Service role:** no aparece en `web/src` ni en `.next/static`, y no hay cliente admin en la web.
- **Secretos:** `.env.local` está ignorado y nunca se commiteó. El historial no tiene JWT ni `sb_secret_`. Los usuarios semilla solo están en `seed.sql`, que `db push` no ejecuta.
- **Middleware:** refresca la sesión y protege las rutas internas. `/api/reports` verifica el usuario. `/verificar` y `/api/health` son públicos.
- **XSS:** no hay `dangerouslySetInnerHTML`, `innerHTML` ni popups HTML. El texto del PDF se sanea.
- **Subida TUS:** usa `x-upsert:false` y rutas con UUID.
- **Hash del PDF en el flujo normal:** se calcula sobre los bytes exactos que se suben.
- **Hash de videos:** se calcula en streaming y se compara contra el `sha256` ya registrado en cada descarga.
- **Tiempo:** `com.apple.quicktime.creationdate` con desfase `-0300` se convierte a 13:00 UTC y tiene prioridad sobre `creation_time`. La convención de signos del desfase es coherente. Para VFR se usan los PTS reales. No hay duplicados en los bordes de 120 s.
- **Progresiva:** factor f, extrapolación como C, B solo entre mojones con hora real. El signo de «metros adelante» es correcto. Python y TS coinciden.
- **Confianza A:** **nunca** se produce (CHECK en `frame_chainage_versions`; Python, TS y PDF).
- **Referencia lineal:** la distancia al eje y el umbral de 30 m usan geography. La detección de sentido es correcta.
- **Cola:**
  - `FOR UPDATE SKIP LOCKED`;
  - lease renovado por un hilo que aborta si se pierde;
  - `complete_job` y `fail_job` verifican `locked_by`;
  - backoff 30/60 s y máximo 3 intentos;
  - los inserts de fotogramas, observaciones, pintura y versiones son idempotentes (ON CONFLICT);
  - si cae la base, el worker reintenta con espera creciente.
- **OnnxDetector:**
  - BGR a RGB, resize 512×512 y normalización ImageNet, todo coherente con la metadata del ONNX;
  - cxcywh normalizado escalado al tamaño original, con sigmoide;
  - `class_index_offset=0` es correcto (el quinto logit es el slot sobrante y nunca gana);
  - contra el ground truth: 96 de 142 anotaciones con IoU ≥ 0,5 e IoU medio 0,78.
- **Métricas de `dataset_tools`:** emparejamiento greedy, AP VOC de todos los puntos. En un caso calculado a mano dio 0,7333, igual a lo esperado.
- **Simulado y real:** si falta `MODEL_PATH`, toda la corrida queda como `mock` (con un worker). El método clásico de pintura es real y está rotulado como estimación.
- **Licencias:** ninguna dependencia GPL/AGPL en Python (29 distribuciones) ni en la web. No hay Ultralytics. `psycopg` es LGPL (aceptable).
- **Textos:** retrorreflexión, profundidad e IRI solo aparecen como «no mide», en la interfaz y en el PDF.
- **Bloqueo `internal_review` y `mock` en `emit_report`:** funciona en el camino oficial (D1a). Se puede saltear por C-01.

## 5. No revisado o limitaciones

- **Despliegue en la nube** (Vercel, Supabase Cloud, Modal): no existe todavía.
- **Desbloqueo con motivo registrado:** `set_run_license_status` no tiene parámetro de motivo ni inserta un evento. Lo verifiqué solo por lectura del código, no en la interfaz (no existe, ver B-05).
- **Base que se reinicia a mitad de un trabajo:** solo revisé por lectura el backoff de reconexión. No provoqué un reinicio controlado con un trabajo en curso. Igual, un reinicio externo ocurrió durante la auditoría y la compuerta posterior pasó.
- **Rendimiento y video real 4K:** no reprocesé videos reales (no los hay en la base después del reset, y el worker Docker fue detenido por otra sesión).
- **Pruebas con dos workers concurrentes** (M-13, M-14) y **E2E con dos organizaciones** (A-10): quedan como «probable».
- **Interfaz en el navegador:** no se probó de forma interactiva; la revisión fue de código, tests y build.
- **`docs/VideoGPX_scripts_recuperados/`:** está sin seguimiento y no forma parte del producto; no lo audité.
