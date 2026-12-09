import argparse
import shutil
import sys

from pydantic import ValidationError

from vial_worker.config import WorkerSettings


def check_environment() -> int:
    """Valida variables de entorno requeridas y disponibilidad de ffmpeg."""
    try:
        settings = WorkerSettings()  # type: ignore[call-arg]
    except ValidationError as exc:
        print(f"Configuración incompleta del worker:\n{exc}", file=sys.stderr)
        return 1

    ffmpeg_path = shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    print(f"Worker ID: {settings.worker_id}")
    print(f"Cache dir: {settings.worker_cache_dir}")
    print(f"ffmpeg: {ffmpeg_path or 'no encontrado'}")
    print(f"ffprobe: {ffprobe_path or 'no encontrado'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Worker de inspección vial")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verifica configuración y herramientas locales sin iniciar la cola",
    )
    args = parser.parse_args(argv)

    if args.check:
        return check_environment()

    print(
        "vial-worker 0.1.0 listo (esqueleto Hito 1.0). "
        "El consumo de la cola PostgreSQL se implementa en el Hito 1.2."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
