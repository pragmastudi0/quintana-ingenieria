# Plataforma de Inspección y Trazabilidad Vial

Sistema web y worker geoespacial para que empresas de demarcación vial documenten el estado del pavimento y de la pintura a lo largo de la garantía.
Permite demostrar ante el comitente, con evidencia cronológica del mismo tramo, si un deterioro prematuro de la demarcación responde al mal estado del soporte (fisuras o baches) y no al trabajo aplicado.
Combina videos 4K con GPX paralelo, progresivas calibradas por mojones de referencia, originales inmutables con `SHA-256` y validación obligatoria de un ingeniero.
Genera líneas de tiempo comparativas antes/después e informes PDF versionados con verificación pública de integridad.
**Alcance explícito:** no mide retrorreflexión (EN 1436), profundidad de baches ni IRI; la evaluación de pintura es una estimación visual.

---

## Levantar en local (3 comandos)

Prerrequisitos: **Docker Desktop** abierto, **Supabase CLI** y **pnpm**.

```zsh
# 1. Levantar Supabase local (PostGIS, Auth, Storage) y la web en http://localhost:3000
./scripts/dev-local.sh

# 2. En otra terminal, levantar el worker de procesamiento en Docker
./scripts/run-worker-docker.sh

# 3. Abrir la plataforma (usuario local: piloto@vial.local / Piloto2026!)
open http://localhost:3000/login
```

---

## Licencias de terceros

- **FFmpeg (GPL):** la imagen del worker instala el paquete `ffmpeg` de Debian, compilado con `libx264` y por eso bajo GPL. El worker lo invoca como proceso aparte (no lo enlaza), así que el código propio no queda bajo GPL. Pero **si se distribuye la imagen Docker** a terceros, hay que cumplir la GPL de FFmpeg: incluir su licencia y ofrecer el código fuente de esa versión. Si no se quiere esa obligación, hay que usar una compilación LGPL de FFmpeg sin `libx264` y otro codificador. Detalle en `docs/DECISIONES.md`.
- **Modelos:** RF-DETR es Apache 2.0. Los pesos entrenados con RDD2022 quedan en `internal_review` hasta que un administrador apruebe la licencia en `/admin/licencias`.

---

## Documentación (`docs/`)

- [`docs/ESTADO_Y_PROXIMOS_PASOS.md`](docs/ESTADO_Y_PROXIMOS_PASOS.md) — **Empezar por acá:** qué está hecho, qué está en prueba y hoja de ruta ordenada para retomar el proyecto.
- [`docs/OBJETIVO.md`](docs/OBJETIVO.md) — Problema de negocio, objetivo del producto, pilares de evidencia y qué NO hace el sistema.
- [`docs/MANUAL_USUARIO.md`](docs/MANUAL_USUARIO.md) — Guía paso a paso por rol (operador, ingeniero, administrador y lector del comitente) y referencia de todas las pantallas.
- [`docs/PROTOCOLO_CAPTURA.md`](docs/PROTOCOLO_CAPTURA.md) — Instructivo de campo para grabar en ruta con iPhone, GPX paralelo, mojones y transferencia sin pérdida de metadatos.
- [`docs/DECISIONES.md`](docs/DECISIONES.md) — Registro cronológico de decisiones técnicas, legales y de producto con su motivo.
- [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) — Estructura del monorepo, stack tecnológico, esquema PostGIS/RLS, pipeline del worker y reglas de integridad.
- [`docs/PROGRESO.md`](docs/PROGRESO.md) — Bitácora detallada de hitos completados (Etapa 1, Etapa 2, detección real, mojones) y métricas de tests.
- [`docs/ENTRENAMIENTO.md`](docs/ENTRENAMIENTO.md) — Preparación de RDD2022, entrenamiento RF-DETR en Colab, aprendizajes y evaluación.
- [`docs/GUIA_DE_PRUEBA.md`](docs/GUIA_DE_PRUEBA.md) — Guía vigente para levantar local, probar cada módulo con video real y valores normales.
- [`docs/PENDIENTES_NUBE.md`](docs/PENDIENTES_NUBE.md) — Checklist de despliegue en Supabase Cloud (`sa-east-1`), Vercel y Modal GPU.
