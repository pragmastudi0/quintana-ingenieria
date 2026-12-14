from __future__ import annotations

import os
from uuid import uuid4

import psycopg
import pytest

from vial_worker.queue import QueueClient

DATABASE_URL = os.environ.get("DATABASE_URL")


@pytest.mark.skipif(not DATABASE_URL, reason="requiere DATABASE_URL (la compuerta lo define)")
def test_project_point_on_route_with_and_without_milestones() -> None:
    assert DATABASE_URL is not None
    db_url = DATABASE_URL
    queue = QueueClient(db_url)

    org_id = uuid4()
    route_cal = uuid4()
    route_plain = uuid4()

    try:
        with psycopg.connect(db_url) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "insert into public.organizations (id, name, slug) values (%s, %s, %s)",
                    (org_id, "Worker LRS Org", f"worker-lrs-{org_id.hex[:8]}"),
                )
                axis_wkt = "LINESTRING(-64.1800 -31.4200, -64.1800 -31.4000)"
                cur.execute(
                    """
                    insert into public.routes (
                      id, org_id, code, name, axis_geom, off_route_threshold_m
                    )
                    values
                      (%s, %s, 'LRS-CAL', 'Calibrada',
                       extensions.ST_GeomFromText(%s, 4326), 30.0),
                      (%s, %s, 'LRS-PLAIN', 'Sin Mojones',
                       extensions.ST_GeomFromText(%s, 4326), 30.0)
                    """,
                    (route_cal, org_id, axis_wkt, route_plain, org_id, axis_wkt),
                )
                cur.execute(
                    """
                    insert into public.route_milestones (org_id, route_id, km, label, geom)
                    values
                      (%s, %s, 20.000, 'Mojon 20',
                       extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4150), 4326)),
                      (%s, %s, 22.000, 'Mojon 22',
                       extensions.ST_SetSRID(extensions.ST_MakePoint(-64.1800, -31.4050), 4326))
                    """,
                    (org_id, route_cal, org_id, route_cal),
                )
            conn.commit()

        # 1. Calibrado entre mojones -> ~21.000 km, confianza B, sentido ascendente
        proj = queue.project_point_on_route(
            route_cal, lon=-64.1800, lat=-31.4100, heading_deg=2.0
        )
        assert proj.is_off_route is False
        assert proj.position_confidence == "B"
        assert proj.chainage_km is not None
        assert 20.95 <= proj.chainage_km <= 21.05
        assert proj.detected_direction == "ascendente"
        assert proj.axis_distance_m is not None and proj.axis_distance_m < 1.0

        # 2. Sentido opuesto -> descendente
        proj_desc = queue.project_point_on_route(
            route_cal, lon=-64.1800, lat=-31.4100, heading_deg=182.0
        )
        assert proj_desc.detected_direction == "descendente"

        # 3. Sin mojones -> sin referencia de km: confianza none y progresiva nula
        #    (auditoría A-05; cambio de intención autorizado por el usuario el 2026-12-10).
        proj_plain = queue.project_point_on_route(
            route_plain, lon=-64.1800, lat=-31.4100, heading_deg=0.0
        )
        assert proj_plain.is_off_route is False
        assert proj_plain.position_confidence == "none"
        assert proj_plain.chainage_km is None

        # 4. Fuera de ruta (> 30 m)
        proj_off = queue.project_point_on_route(
            route_cal, lon=-64.1780, lat=-31.4100, heading_deg=0.0, max_distance_m=30.0
        )
        assert proj_off.is_off_route is True
        assert proj_off.chainage_km is None
        assert proj_off.position_confidence == "none"
        assert proj_off.axis_distance_m is not None and proj_off.axis_distance_m > 100.0
    finally:
        with psycopg.connect(db_url) as conn:
            with conn.cursor() as cur:
                cur.execute("delete from public.organizations where id = %s", (org_id,))
            conn.commit()
        _ = pytest
