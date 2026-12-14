import os, sys, time, shutil, subprocess, bisect
from datetime import timedelta
import cv2
import gpxpy
import geopy.distance

# ========= UTILIDADES =========

def ask_dir(prompt):
    while True:
        p = input(f"{prompt}\n> ").strip().strip('"').strip("'")
        if os.path.isdir(p):
            return os.path.abspath(p)
        print("⚠️  Carpeta inválida. Probá de nuevo (podés arrastrar y soltar la carpeta acá).")

def list_files(dirpath, exts):
    files = [os.path.join(dirpath, f) for f in os.listdir(dirpath)
             if os.path.isfile(os.path.join(dirpath, f)) and f.lower().endswith(exts)]
    return sorted(files)

def yesno(prompt, default=True):
    s = "[S/n]" if default else "[s/N]"
    while True:
        r = input(f"{prompt} {s}: ").strip().lower()
        if r == "" and default is not None:
            return default
        if r in ("s","si","sí","y","yes"): return True
        if r in ("n","no"): return False
        print("Respuestas válidas: s / n")

def recomprimir_con_ffmpeg(path_in, path_out, codec="h264", crf=22, preset="slow"):
    vcodec = "libx264" if codec == "h264" else "libx265"
    cmd = [
        "ffmpeg", "-y", "-i", path_in,
        "-c:v", vcodec, "-crf", str(crf), "-preset", preset, "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        path_out
    ]
    try:
        print("\n🔄 Recomprimiendo:", " ".join(cmd))
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        print("⚠️ No se encontró ffmpeg. Instalá con: brew install ffmpeg")
        raise
    except subprocess.CalledProcessError as e:
        print("⚠️ ffmpeg falló:", e.stderr.decode(errors="ignore") if e.stderr else "")
        raise

def mostrar_progreso(act, tot, t_start_time, ancho=30, prefix=""):
    elapsed = time.time() - t_start_time
    frac = act / tot if tot else 0
    total_est = elapsed / frac if frac > 0 else 0
    rem = max(0.0, total_est - elapsed)
    llenado = int(ancho * frac) if tot else 0
    barra = '█' * llenado + '-' * (ancho - llenado)
    rem_td = timedelta(seconds=int(rem))
    print(f"\r{prefix}: |{barra}| {frac*100:5.1f}%  Restan {rem_td}", end='', flush=True)

# ========= GPX =========

def cargar_gpx(gpx_path):
    with open(gpx_path, 'r', encoding='utf-8') as f:
        gpx = gpxpy.parse(f)

    track = []
    for tr in gpx.tracks:
        for seg in tr.segments:
            for pt in seg.points:
                track.append((pt.time, (pt.latitude, pt.longitude)))

    if len(track) < 2:
        raise RuntimeError(f"GPX con pocos puntos: {gpx_path}")

    # Distancia acumulada (m)
    distancias = [0.0]
    for i in range(1, len(track)):
        d = geopy.distance.distance(track[i-1][1], track[i][1]).meters
        distancias.append(distancias[-1] + d)

    # Tiempos relativos (s)
    t0 = track[0][0]
    times_sec = [(t - t0).total_seconds() for t, _ in track]
    return track, distancias, times_sec, t0

# ========= PROCESO DE UN PAR =========

def procesar_par(video_in, gpx_in, mojon, out_dir):
    """
    mojon: None, o dict {km_ref: float, sec_ref: int, asc: bool}
    """
    track, distancias, times_sec, t0 = cargar_gpx(gpx_in)

    # Offset por mojón
    offset_km = 0.0
    D_ref = 0.0
    if mojon is not None:
        km_ref = mojon["km_ref"]
        sec_ref = mojon["sec_ref"]
        asc = mojon["asc"]

        from datetime import timedelta as _td
        t_ref = t0 + _td(seconds=sec_ref)
        sec_ref_rel = (t_ref - t0).total_seconds()
        idx = bisect.bisect_left(times_sec, sec_ref_rel)
        if 0 < idx < len(times_sec):
            if abs(times_sec[idx] - sec_ref_rel) > abs(times_sec[idx-1] - sec_ref_rel):
                idx -= 1
        D_ref = distancias[idx] / 1000.0
        offset_km = km_ref - D_ref
        direction_asc = asc
    else:
        direction_asc = True  # no importa

    cap = cv2.VideoCapture(video_in)
    if not cap.isOpened():
        raise RuntimeError(f"No se pudo abrir el video: {video_in}")

    fps = cap.get(cv2.CAP_PROP_FPS)
    if not fps or fps <= 1e-3:
        fps = 30.0

    width  = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    base = os.path.splitext(os.path.basename(video_in))[0]
    raw_out = os.path.join(out_dir, f"{base}_km.mp4")

    fourcc = cv2.VideoWriter_fourcc(*'mp4v')
    out = cv2.VideoWriter(raw_out, fourcc, fps, (width, height))
    if not out.isOpened():
        raise RuntimeError("No se pudo crear el archivo de salida (prueba .mp4).")

    start = time.time()
    i = 0

    while True:
        ret, frame = cap.read()
        if not ret:
            break

        frame_time_sec = i / fps
        idx = bisect.bisect_left(times_sec, frame_time_sec)
        if 0 < idx < len(times_sec):
            if abs(times_sec[idx] - frame_time_sec) > abs(times_sec[idx-1] - frame_time_sec):
                idx -= 1
        elif idx >= len(times_sec):
            idx = len(times_sec) - 1

        base_km = distancias[idx] / 1000.0

        if mojon is not None:
            if direction_asc:
                km = base_km + offset_km
            else:
                # Descendente respecto del mojón
                km = mojon["km_ref"] - (base_km - D_ref)
        else:
            km = base_km

        # Texto con 1 decimal
        texto = f"{km:5.1f} km"
        cv2.putText(frame, texto, (50, 430), cv2.FONT_HERSHEY_SIMPLEX, 2.0, (0, 255, 0), 4, cv2.LINE_AA)

        out.write(frame)
        i += 1
        if frames > 0:
            mostrar_progreso(i, frames, start, prefix=os.path.basename(video_in))

    cap.release()
    out.release()
    print()  # salto de línea

    # Recompresión con ffmpeg para bajar tamaño
    tmp_out = raw_out + ".tmp.mp4"
    try:
        recomprimir_con_ffmpeg(raw_out, tmp_out, codec="h264", crf=22, preset="slow")
        shutil.move(tmp_out, raw_out)
        print(f"✅ Optimizado: {raw_out}")
    except Exception as e:
        print("⚠️ No se pudo recomprimir, dejo el original. Motivo:", e)

    print("⏱️ Duración:", timedelta(seconds=int(time.time() - start)))
    return raw_out

# ========= CLI PRINCIPAL =========

def main():
    print("\n== Procesador video + GPX (CLI, sin Tkinter) ==")
    print("Sugerencia: poné TODOS los GPX en una carpeta y TODOS los videos en otra.\n")

    gpx_dir   = ask_dir("Arrastrá/pegá la carpeta con los GPX")
    video_dir = ask_dir("Arrastrá/pegá la carpeta con los videos")
    out_dir   = ask_dir("Arrastrá/pegá la carpeta de SALIDA (se guardarán los procesados)")

    gpx_files   = list_files(gpx_dir, (".gpx",))
    video_files = list_files(video_dir, (".mp4", ".mov", ".m4v", ".MP4", ".MOV"))
    if not gpx_files:
        sys.exit("No se encontraron GPX en esa carpeta.")
    if not video_files:
        sys.exit("No se encontraron videos en esa carpeta.")

    print(f"\nGPX encontrados:   {len(gpx_files)}")
    for i, p in enumerate(gpx_files, 1):
        print(f"  [{i:02d}] {os.path.basename(p)}")
    print(f"\nVideos encontrados: {len(video_files)}")
    for i, p in enumerate(video_files, 1):
        print(f"  [{i:02d}] {os.path.basename(p)}")

    # Emparejar
    if len(gpx_files) == len(video_files) and yesno("\n¿Emparejar por ORDEN (GPX[i] ⇄ Video[i])?", True):
        pairs = list(zip(video_files, gpx_files))
    else:
        # Mapeo manual: por cada video elegís índice de GPX
        pairs = []
        print("\nEmparejamiento manual: para cada video, escribí el número del GPX correspondiente.")
        for i, v in enumerate(video_files, 1):
            while True:
                try:
                    idx = int(input(f"GPX para video [{i:02d}] {os.path.basename(v)} (1..{len(gpx_files)}): "))
                    if 1 <= idx <= len(gpx_files):
                        pairs.append((v, gpx_files[idx-1]))
                        break
                except ValueError:
                    pass
                print("Índice inválido.")

    # Config de mojón por par
    config = []
    print("\nConfiguración de mojón por par (opcional):")
    for v, g in pairs:
        print(f"\nVideo: {os.path.basename(v)}")
        print(f"GPX:   {os.path.basename(g)}")
        if yesno("¿Ingresar mojón para este par?", False):
            # km
            while True:
                try:
                    km_ref = float(input("Kilómetro (ej 123.45): ").replace(",", "."))
                    break
                except ValueError:
                    print("Número inválido.")
            # tiempo
            while True:
                t_str = input("Tiempo en el video (MM:SS): ").strip()
                if ":" in t_str:
                    try:
                        mm, ss = t_str.split(":")
                        mm = int(mm); ss = int(ss)
                        if 0 <= ss < 60:
                            sec_ref = mm*60 + ss
                            break
                    except Exception:
                        pass
                print("Formato inválido. Usá MM:SS")
            asc = yesno("¿Progresiva ascendente?", True)
            config.append((v, g, {"km_ref": km_ref, "sec_ref": sec_ref, "asc": asc}))
        else:
            config.append((v, g, None))

    # Resumen
    print("\n===== RESUMEN =====")
    for v, g, m in config:
        if m:
            sentido = "asc" if m["asc"] else "desc"
            mm = m["sec_ref"] // 60; ss = m["sec_ref"] % 60
            print(f"{os.path.basename(v)}  ⇄  {os.path.basename(g)}  | mojón: {m['km_ref']} km @ {mm:02d}:{ss:02d} ({sentido})")
        else:
            print(f"{os.path.basename(v)}  ⇄  {os.path.basename(g)}  | sin mojón")
    if not yesno("\n¿Procesar AHORA todos los pares?", True):
        sys.exit("Cancelado por usuario.")

    # Procesamiento en lote
    os.makedirs(out_dir, exist_ok=True)
    generados = []
    for v, g, m in config:
        print(f"\n▶️  Procesando: {os.path.basename(v)}  ⇄  {os.path.basename(g)}")
        try:
            outp = procesar_par(v, g, m, out_dir)
            generados.append(outp)
        except Exception as e:
            print(f"🛑 Error con {os.path.basename(v)}: {e}")

    print("\n==== HECHO ====")
    for p in generados:
        print("✅", p)

if __name__ == "__main__":
    main()
