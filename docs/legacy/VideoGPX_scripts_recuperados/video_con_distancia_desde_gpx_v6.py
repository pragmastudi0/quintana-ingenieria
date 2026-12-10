import cv2
import gpxpy
import geopy.distance
import tkinter as tk
from tkinter import filedialog, simpledialog, messagebox
from datetime import timedelta
import time
import sys
import bisect
import os

# ————— Selección de archivos con validación —————
root = tk.Tk()
root.withdraw()

gpx_path = filedialog.askopenfilename(
    title="Seleccionar GPX",
    filetypes=[("GPX","*.gpx")]
)
if not gpx_path:
    sys.exit("No se seleccionó archivo GPX. Saliendo.")

video_input = filedialog.askopenfilename(
    title="Seleccionar Video",
    filetypes=[("Video","*.mp4 *.MP4 *.mov *.MOV")]
)
if not video_input:
    sys.exit("No se seleccionó archivo de video. Saliendo.")
root.destroy()

# ————— Mojón de referencia con validación de formato —————
use_ref = messagebox.askyesno("Mojón", "¿Deseas introducir mojón de referencia?")
if use_ref:
    km_ref = simpledialog.askfloat("Mojón", "Kilómetro de mojón", minvalue=0.0)
    if km_ref is None:
        sys.exit("Kilómetro de mojón no proporcionado. Saliendo.")

    # Pedir tiempo en bucle hasta formato correcto
    while True:
        min_ref_str = simpledialog.askstring("Mojón", "Minuto en video (MM:SS):")
        if min_ref_str is None:
            sys.exit("Referencia de mojón cancelada. Saliendo.")
        partes = min_ref_str.split(':')
        if len(partes) == 2 and all(p.isdigit() for p in partes):
            mm, ss = map(int, partes)
            if 0 <= ss < 60:
                sec_ref = mm * 60 + ss
                break
        messagebox.showerror(
            "Formato incorrecto",
            "El tiempo debe ingresarse como MM:SS, p.ej. 3:15 para 3 minutos 15 segundos."
        )

    direction = messagebox.askyesno("Sentido", "¿Progresiva ascendente?")
else:
    km_ref = 0.0
    sec_ref = 0
    direction = True

# ————— Lectura y cálculo de distancias GPX —————
with open(gpx_path, 'r', encoding='utf-8') as f:
    gpx = gpxpy.parse(f)

track = []
for tr in gpx.tracks:
    for seg in tr.segments:
        for pt in seg.points:
            track.append((pt.time, (pt.latitude, pt.longitude)))

if len(track) < 2:
    sys.exit("GPX sin suficientes puntos.")

# Distancias acumuladas en metros
distancias = [0.0]
for i in range(1, len(track)):
    d = geopy.distance.distance(track[i-1][1], track[i][1]).meters
    distancias.append(distancias[-1] + d)

# Tiempos relativos en segundos desde el inicio
t0_time = track[0][0]
times_sec = [(t - t0_time).total_seconds() for t,_ in track]

offset_km = 0.0
D_ref = 0.0
if use_ref:
    from datetime import timedelta as _td
    t_ref = t0_time + _td(seconds=sec_ref)
    # buscar índice más cercano vía bisect
    sec_ref_rel = (t_ref - t0_time).total_seconds()
    idx_ref = bisect.bisect_left(times_sec, sec_ref_rel)
    if 0 < idx_ref < len(times_sec):
        # elegir el más cercano
        if abs(times_sec[idx_ref] - sec_ref_rel) > abs(times_sec[idx_ref-1] - sec_ref_rel):
            idx_ref -= 1
    D_ref = distancias[idx_ref] / 1000  # km
    offset_km = km_ref - D_ref

# ————— Preparamos el video —————
cap = cv2.VideoCapture(video_input)
if not cap.isOpened():
    sys.exit("No se pudo abrir el video de entrada. Verifica códecs/permiso.")

fps = cap.get(cv2.CAP_PROP_FPS)
if not fps or fps <= 1e-3:
    # Fallback razonable si no se obtiene el FPS
    fps = 30.0

width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

# Guardar diálogo en nueva ventana
root2 = tk.Tk()
root2.withdraw()
video_output = filedialog.asksaveasfilename(
    defaultextension=".mp4",
    filetypes=[("MP4","*.mp4"), ("QuickTime MOV","*.mov")],
    title="Guardar video sincronizado como"
)
if not video_output:
    sys.exit("No se proporcionó nombre de salida. Saliendo.")
root2.destroy()

# Elegir códec según extensión de salida
ext = os.path.splitext(video_output)[1].lower()
if ext == ".mov":
    # H.264 en contenedor MOV: suele funcionar mejor en macOS/QuickTime
    fourcc = cv2.VideoWriter_fourcc(*'avc1')
elif ext == ".mp4":
    # MP4 clásico
    fourcc = cv2.VideoWriter_fourcc(*'mp4v')
else:
    # Por si eligen otra extensión manualmente
    fourcc = cv2.VideoWriter_fourcc(*'mp4v')

out = cv2.VideoWriter(video_output, fourcc, fps, (width, height))
if not out.isOpened():
    sys.exit("No se pudo abrir el archivo de salida. Prueba con otra extensión/códec (.mp4 o .mov).")

gpx_secs = (track[-1][0] - t0_time).total_seconds()

# ————— Función de progreso —————
def mostrar_progreso(act, tot, t_start_time, ancho=30):
    elapsed = time.time() - t_start_time
    frac = act / tot if tot else 0
    total_est = elapsed / frac if frac > 0 else 0
    rem = total_est - elapsed
    llenado = int(ancho * frac) if tot else 0
    barra = '█' * llenado + '-' * (ancho - llenado)
    rem_td = timedelta(seconds=int(rem)) if rem > 0 else timedelta(seconds=0)
    print(f"\rProcesando: |{barra}| {frac*100:5.1f}%  Restan {rem_td}", end='', flush=True)

# ————— Bucle principal —————
start_time = time.time()
for i in range(frames if frames > 0 else 10**12):  # soporte a streams sin framecount
    ret, frame = cap.read()
    if not ret:
        break

    # tiempo real del frame
    frame_time_sec = i / fps
    # índice GPX cercano
    idx = bisect.bisect_left(times_sec, frame_time_sec)
    if 0 < idx < len(times_sec):
        if abs(times_sec[idx] - frame_time_sec) > abs(times_sec[idx-1] - frame_time_sec):
            idx -= 1
    elif idx >= len(times_sec):
        idx = len(times_sec) - 1

    base_km = distancias[idx] / 1000

    # cálculo km con offset
    if use_ref:
        if direction:
            km = base_km + offset_km
        else:
            km = km_ref - (base_km - D_ref)
    else:
        km = base_km

    texto = f"{km:5.1f} km"
    # dibujar texto dentro del frame
    cv2.putText(frame, texto, (50, 430), cv2.FONT_HERSHEY_SIMPLEX, 2.0, (0, 255, 0), 4, cv2.LINE_AA)

    out.write(frame)
    mostrar_progreso(i+1, frames if frames > 0 else (i+1), start_time)

cap.release()
out.release()
print()
print("✅ Video generado en", timedelta(seconds=int(time.time() - start_time)), "→", video_output)
