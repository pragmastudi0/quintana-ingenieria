# Entrenamiento de detección de pavimento — RF-DETR + RDD2022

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
- **División estratificada (`70% train / 15% valid / 15% test`):** estratificada por país y por imagen, sin mezclar una misma foto entre splits.

---

## 2. Qué GPU elegir en Google Colab y tiempos estimados

| GPU en Colab | Plan | Configuración recomendada | Tiempo estimado (`30` épocas sobre RDD2022 vehicular) |
| --- | --- | --- | --- |
| **L4 (24 GB VRAM)** *(recomendada)* | Colab Pro | `MODEL_VARIANT = "base"`, `BATCH_SIZE = 4`, `GRAD_ACCUM_STEPS = 4`, `RESOLUTION = 560` | **~2,0 a 3,0 horas** |
| **A100 (40 GB VRAM)** | Colab Pro / Compute Units | `MODEL_VARIANT = "base"`, `BATCH_SIZE = 8`, `GRAD_ACCUM_STEPS = 2`, `RESOLUTION = 560` | **~1,0 a 1,5 horas** |
| **T4 (16 GB VRAM)** | Gratis | `MODEL_VARIANT = "small"`, `BATCH_SIZE = 4`, `GRAD_ACCUM_STEPS = 4`, `RESOLUTION = 512` (o bajar `EPOCHS = 20`) | **~5,0 a 7,0 horas** (probable desconexión intermedia; retomar con Drive) |

---

## 3. Paso a paso en Google Colab

1. Abrí [Google Colab](https://colab.research.google.com/) → **Archivo → Subir notebook** y seleccioná [`training/rfdetr_rdd2022.ipynb`](../training/rfdetr_rdd2022.ipynb) (o abrilo directo desde GitHub).
2. En **Entorno de ejecución → Cambiar tipo de entorno de ejecución**, elegí **Python 3** + acelerador de hardware **L4 GPU** (o **T4 GPU** con `MODEL_VARIANT = "small"`).
3. Ejecutá las celdas en orden:
   - **Celda 1:** verifica `nvidia-smi` y monta tu Google Drive. Los checkpoints se guardan automáticamente en `/MyDrive/quintana-vial-rfdetr/checkpoints`.
   - **Celda 2:** instala `rfdetr[onnxexport]`, `onnx`, `onnxruntime`, `pycocotools` y clona este repositorio.
   - **Celda 3:** descarga RDD2022 desde Figshare, convierte las etiquetas a COCO (`D00`, `D10`, `D20`, `D40`) e imprime `DATASET_STATS.md`.
   - **Celda 4:** entrena RF-DETR.
   - **Celda 5:** carga el mejor checkpoint (`checkpoint_best_ema.pth` o `checkpoint_best_total.pth`), exporta a ONNX, verifica las salidas con `onnxruntime` CPU y escribe `rfdetr_rdd2022.json`.
   - **Celda 6:** empaqueta `rdd2022_test_coco.zip` con el split `test` para poder evaluarlo después localmente con `scripts/evaluate-model.py`.

### Si Colab corta la sesión a mitad del entrenamiento

1. Reconectá el entorno de GPU en Colab.
2. Volvé a ejecutar las **Celdas 1, 2 y 3** (la Celda 3 no vuelve a bajar si el disco sigue montado; si la VM cambió, vuelve a bajar RDD2022 y se reutiliza en minutos).
3. Al ejecutar la **Celda 4**, detectará automáticamente `/MyDrive/quintana-vial-rfdetr/checkpoints/checkpoint.pth` y pasará `resume=...` para continuar desde la última época guardada.

---

## 4. Cómo traer el modelo a tu Mac y activarlo en local

1. En Google Drive, entrá a **`MyDrive/quintana-vial-rfdetr/exports`** y descargá estos 3 archivos:
   - `rfdetr_rdd2022.onnx`
   - `rfdetr_rdd2022.json`
   - `rdd2022_test_coco.zip`
2. Creá las carpetas locales dentro del repositorio (ya ignoradas por `.gitignore`):

```bash
mkdir -p models data/rdd2022/test
mv ~/Downloads/rfdetr_rdd2022.onnx models/
mv ~/Downloads/rfdetr_rdd2022.json models/
unzip ~/Downloads/rdd2022_test_coco.zip -d data/rdd2022/test
```

3. Cuando quieras probar el worker local con el modelo real, configurá en `.env` (o pasándolo a Docker Compose — el directorio `models/` montado en el contenedor o ruta local del worker):

```bash
MODEL_PATH=/app/models/rfdetr_rdd2022.onnx
MODEL_METADATA_PATH=/app/models/rfdetr_rdd2022.json
```

---

## 5. Próximo paso al volver con el `.onnx` (Parte A.4)

Apenas tengas `models/rfdetr_rdd2022.onnx`, `models/rfdetr_rdd2022.json` y `data/rdd2022/test` en tu Mac, avisame y ejecutamos juntos:

1. `scripts/evaluate-model.py --task pavement --model models/rfdetr_rdd2022.onnx --metadata models/rfdetr_rdd2022.json --dataset-dir data/rdd2022/test --images-dir data/rdd2022/test --split test` → medimos precisión, recall y mAP por clase (`D00`, `D10`, `D20`, `D40`) y lo guardamos en `model_evaluations`.
2. Procesamos tu video real (`/Users/gaspar/Downloads/RP3404-1-km.mp4` + `RP3404-1.gpx`) en CPU y medimos `ms/fotograma`, cantidad de observaciones reales agrupadas y verificación del bloqueo `internal_review`.
