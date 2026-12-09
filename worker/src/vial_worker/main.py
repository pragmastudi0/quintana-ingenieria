import argparse
import logging
import shutil
import sys

from pydantic import ValidationError

from vial_worker.config import WorkerSettings
from vial_worker.runner import WorkerRunner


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
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    parser = argparse.ArgumentParser(description="Worker de inspección vial")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verifica configuración y herramientas locales sin iniciar la cola",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="Procesa trabajos disponibles hasta vaciar la cola y termina",
    )
    args = parser.parse_args(argv)

    if args.check:
        return check_environment()

    try:
        settings = WorkerSettings()  # type: ignore[call-arg]
    except ValidationError as exc:
        print(f"Configuración incompleta del worker:\n{exc}", file=sys.stderr)
        return 1

    runner = WorkerRunner(settings)
    if args.once:
        while runner.process_one():
            pass
        return 0

    runner.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
