# Entrenamiento y Evaluación — RF-DETR + RDD2022

> [!WARNING]
> **Alcance y estado legal (`internal_review`):**
> - El paquete **`rfdetr`** de Roboflow tiene licencia **Apache 2.0** (comercialmente permitida). No se utiliza Ultralytics YOLO (AGPL).
> - El dataset **RDD2022** tiene licencia **CC BY-SA 4.0**. Mientras esté pendiente la consulta legal, el modelo se entrena y usa **exclusivamente para evaluación interna** sin redistribución.
> - El archivo de metadatos generado marca `"license_status": "internal_review"`, por lo que el sistema **bloquea automáticamente la emisión de informes finales** que incluyan detecciones de este modelo hasta que un administrador apruebe el estado en base de datos.

---

## 1. Qué prepara el notebook y qué clases incluye

El script [`scripts/prepare-rdd2022.py`](../scripts/prepare-rdd2022.py) descarga el dataset oficial desde Figshare (`DOI 10.6084/m9.figshare.21431547`) y lo convierte de Pascal VOC a formato COCO con:

- **Clases conservadas:** `D00` (fisura longitudinal), `D10` (fisura transversal), `D20` (piel de cocodrilo) y `D40` (bache).
- **Clases descartadas:** `parche`, `D01`, `D11`, `D43`, `D44`, `D50`, `Repair` y cualquier otra etiqueta externa.
- **Imágenes excluidas:** `China_Drone` se excluye por defecto (solo cámaras vehiculares).
- **División estratificada (`70% train / 15% valid / 15% test`):** estratificada por país y por imagen.

---

## 2. Resultados y aprendizajes del primer entrenamiento

### 2.1 Ejecución real en Google Colab (GPU T4)
El primer entrenamiento completo sobre RDD2022 vehicular se ejecutó con:
- **Hardware:** Google Colab con **GPU T4** (`16 GB` VRAM).
- **Configuración:** `MODEL_VARIANT = "small"`, `RESOLUTION = 512`, **20 épocas**.
- **Tiempo real:** aproximadamente **31 minutos por época** (**~11 horas** totales, retomando checkpoints guardados en Google Drive).
- **Artefactos obtenidos en `models/`:** `rfdetr_rdd2022.onnx` (~`122 MB`), `rfdetr_rdd2022.json` (`confidence_threshold: 0.35`), `rfdetr_rdd2022_thr025.json` (`0.25`) y `rdd2022_test_coco.zip`.

### 2.2 Resultados de validación (épocas de entrenamiento)
En el conjunto de validación durante el entrenamiento se obtuvieron aproximadamente:
- **`mAP@50`:** `≈ 0,59`
- **`mAP@50-95`:** `≈ 0,29`
- **`Precisión`:** `≈ 0,68`
- **`Recall`:** `≈ 0,53`

> [!IMPORTANT]
> **Advertencia sobre optimismo en RDD2022:**
> Las métricas obtenidas sobre los splits de validación y test de RDD2022 pueden resultar **artificialmente optimistas**, porque el dataset original contiene fotografías casi idénticas o cuadros muy cercanos repartidos entre distintos conjuntos (`train` / `valid` / `test`).
> **La medición que realmente vale para el producto es sobre fotogramas propios de rutas de Córdoba**, particionados estrictamente **por tramo** (sin imágenes vecinas entre entrenamiento y prueba) usando las herramientas del Hito 2.5.

### 2.3 Corrección crítica de `class_index_offset` y validación estricta en el worker
- En la versión inicial de la Celda 5 del notebook [`training/rfdetr_rdd2022.ipynb`](../training/rfdetr_rdd2022.ipynb), una heurística (`1 if num_classes_out > len(classes) else 0`) detectó 5 logits de salida para 4 clases (`D00`, `D10`, `D20`, `D40`) y escribió `"class_index_offset": 1` en el JSON exportado, desplazando cada predicción en `+1` índice.
- El mapeo real de las salidas de RF-DETR empieza en `0` (`0 → D00`, `1 → D10`, `2 → D20`, `3 → D40`), por lo que el valor correcto es **`"class_index_offset": 0`**.
- **Corrección aplicada:** la Celda 5 del notebook ahora exporta directamente `"class_index_offset": 0` y `"confidence_threshold": 0.25` (igual que la Celda 4), y ordena `"classes": ["D00", "D10", "D20", "D40"]`.
- **Validación en `OnnxDetector`:** al cargar un modelo ONNX, el worker verifica obligatoriamente que el `.json` declare exactamente `["D00", "D10", "D20", "D40"]` en ese orden y que `class_index_offset` esté definido (entero `>= 0`). Si no se cumple, la corrida falla de inmediato como `error_no_recuperable` con un mensaje claro en lugar de procesar con clases cruzadas.

---

## 3. Opciones de GPU en Colab para entrenar

| GPU en Colab | Plan | Configuración recomendada | Tiempo observado / estimado |
| --- | --- | --- | --- |
| **T4 (16 GB VRAM)** | Gratis / Pro | `MODEL_VARIANT = "small"`, `BATCH_SIZE = 4`, `GRAD_ACCUM_STEPS = 4`, `RESOLUTION = 512`, `EPOCHS = 20` | **~31 min/época (~11 h en 20 épocas)** *(observado)* |
| **L4 (24 GB VRAM)** *(recomendada)* | Colab Pro | `MODEL_VARIANT = "base"`, `BATCH_SIZE = 4`, `GRAD_ACCUM_STEPS = 4`, `RESOLUTION = 560` | **~2,0 a 3,0 horas** *(estimado para 30 épocas)* |
| **A100 (40 GB VRAM)** | Colab Pro / Compute Units | `MODEL_VARIANT = "base"`, `BATCH_SIZE = 8`, `GRAD_ACCUM_STEPS = 2`, `RESOLUTION = 560` | **~1,0 a 1,5 horas** *(estimado para 30 épocas)* |

---

## 4. Paso a paso del entrenamiento en Colab

1. Abrí [Google Colab](https://colab.research.google.com/) → **Archivo → Subir notebook** y seleccioná [`training/rfdetr_rdd2022.ipynb`](../training/rfdetr_rdd2022.ipynb).
2. Elegí **Python 3** + acelerador **T4 GPU** o **L4 GPU**.
3. Ejecutá las celdas en orden:
   - **Celda 1:** verifica `nvidia-smi` y monta Google Drive (`/MyDrive/quintana-vial-rfdetr/checkpoints`).
   - **Celda 2:** instala `rfdetr[onnxexport]`, `onnx`, `onnxruntime`, `pycocotools` y clona este repositorio.
   - **Celda 3:** descarga RDD2022 desde Figshare, convierte las etiquetas a COCO (`D00`, `D10`, `D20`, `D40`) e imprime `DATASET_STATS.md`.
   - **Celda 4:** entrena RF-DETR (si se corta la sesión, al reejecutar Celdas 1–3 y 4 retoma desde `/MyDrive/quintana-vial-rfdetr/checkpoints/checkpoint.pth`).
   - **Celda 5:** exporta el mejor checkpoint a ONNX y genera `rfdetr_rdd2022.json` ya con `"class_index_offset": 0`, `"confidence_threshold": 0.25` y `"classes": ["D00", "D10", "D20", "D40"]`.
   - **Celda 6:** empaqueta `rdd2022_test_coco.zip` con el split `test`.

---

## 5. Cómo correr la evaluación completa con GPU en Colab

Evaluar miles de imágenes del split `test` (`rdd2022_test_coco.zip`) en CPU local tarda demasiado tiempo. Para correr la evaluación completa rápido en Colab con GPU:

1. Abrí un notebook en Colab con **Entorno de ejecución → GPU (T4 o L4)** y montá Google Drive (donde ya están `rfdetr_rdd2022.onnx`, `rfdetr_rdd2022.json` corregido con `class_index_offset = 0` y `rdd2022_test_coco.zip`).
2. Cloná el repositorio, instalá dependencias del worker más `onnxruntime-gpu` (en lugar de `onnxruntime` CPU) y descomprimí el split de prueba:
   ```bash
   git clone https://github.com/pragmastudi0/quintana-ingenieria.git
   cd quintana-ingenieria
   pip install -q onnxruntime-gpu opencv-python-headless numpy pydantic pydantic-settings
   mkdir -p data/rdd2022/test
   unzip -q /content/drive/MyDrive/quintana-vial-rfdetr/exports/rdd2022_test_coco.zip -d data/rdd2022/test
   ```
3. Tené en cuenta que `OnnxDetector` actualmente inicializa `InferenceSession(..., providers=["CPUExecutionProvider"])`; si querés acelerar `scripts/evaluate-model.py` dentro de Colab, evaluá en GPU mediante un script/celda PyTorch/ONNX con `CUDAExecutionProvider` usando la misma función `compute_pavement_metrics` de `worker/src/vial_worker/dataset_tools.py`, o comparando ambos umbrales (`0.35` y `0.25`).
4. Guardá el JSON de métricas resultante y luego registralo localmente en `model_evaluations` (o corré `scripts/evaluate-model.py` en local sobre un subconjunto o sobre el futuro dataset de Córdoba).

---

## 6. Activar el modelo en local y probar en video real

Con los archivos ya descargados en `models/`. Todo `models/` está ignorado en git salvo `.gitkeep` y `models/rfdetr_rdd2022.example.json`, la plantilla versionada de metadata (4 clases en orden, `class_index_offset: 0`, umbral `0.25`, `internal_review`). Si falta el `.json`, copiala: `cp models/rfdetr_rdd2022.example.json models/rfdetr_rdd2022.json`.

```zsh
# ./scripts/run-worker-docker.sh exporta por defecto:
#   MODEL_PATH=/app/models/rfdetr_rdd2022.onnx
#   MODEL_METADATA_PATH=/app/models/rfdetr_rdd2022.json
#   MODEL_CONFIDENCE_THRESHOLD=0.25
./scripts/run-worker-docker.sh
```

### 6.1 Precedencia del umbral de confianza (`MODEL_CONFIDENCE_THRESHOLD` vs `.json`)

Cuando el umbral está definido tanto en el archivo `.json` (`MODEL_METADATA_PATH`) como en la variable de entorno `MODEL_CONFIDENCE_THRESHOLD`, el orden de prioridad es:

1. **`MODEL_CONFIDENCE_THRESHOLD` (siempre manda cuando tiene valor):** si la variable de entorno está definida y no es vacía, **sobrescribe** el `confidence_threshold` que figure en el `.json`. En ejecución local con `./scripts/run-worker-docker.sh`, este script la fija por defecto en `0.25`.
2. **`confidence_threshold` del archivo `.json`:** se utiliza solo cuando `MODEL_CONFIDENCE_THRESHOLD` **no está definida** o se pasa vacía (`""`).
3. **Respaldo interno (`0.25`):** se usa si ninguno de los dos define umbral.

Ejemplos:

```zsh
# Usa 0.35 (MODEL_CONFIDENCE_THRESHOLD manda sobre el 0.25 del .json)
MODEL_CONFIDENCE_THRESHOLD=0.35 ./scripts/run-worker-docker.sh

# Cadena vacía: ignora la variable de entorno y usa el valor de models/rfdetr_rdd2022.json
MODEL_CONFIDENCE_THRESHOLD="" ./scripts/run-worker-docker.sh
```
