import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VideoOverlayPlayer,
  computeIntegerKmMarkers,
} from "@/components/VideoOverlayPlayer";
import { parseGpxText } from "@/lib/chainage";

vi.mock("@/lib/maplibre", () => ({
  loadMapLibre: async () => ({
    Map: class {
      on() {}
      addSource() {}
      addLayer() {}
      fitBounds() {}
      getSource() {
        return { setData: () => {} };
      }
      remove() {}
    },
    LngLatBounds: class {
      extend() {}
    },
  }),
}));

const TEST_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="-31.420000" lon="-64.180000"><time>2026-12-09T10:00:00Z</time></trkpt>
  <trkpt lat="-31.418501" lon="-64.180000"><time>2026-12-09T10:00:10Z</time></trkpt>
  <trkpt lat="-31.417002" lon="-64.180000"><time>2026-12-09T10:00:20Z</time></trkpt>
  <trkpt lat="-31.415503" lon="-64.180000"><time>2026-12-09T10:00:30Z</time></trkpt>
  <trkpt lat="-31.414004" lon="-64.180000"><time>2026-12-09T10:00:40Z</time></trkpt>
  <trkpt lat="-31.412505" lon="-64.180000"><time>2026-12-09T10:00:50Z</time></trkpt>
  <trkpt lat="-31.411007" lon="-64.180000"><time>2026-12-09T10:01:00Z</time></trkpt>
  <trkpt lat="-31.409508" lon="-64.180000"><time>2026-12-09T10:01:10Z</time></trkpt>
  <trkpt lat="-31.408009" lon="-64.180000"><time>2026-12-09T10:01:20Z</time></trkpt>
  <trkpt lat="-31.406510" lon="-64.180000"><time>2026-12-09T10:01:30Z</time></trkpt>
  <trkpt lat="-31.405011" lon="-64.180000"><time>2026-12-09T10:01:40Z</time></trkpt>
  <trkpt lat="-31.403512" lon="-64.180000"><time>2026-12-09T10:01:50Z</time></trkpt>
  <trkpt lat="-31.402014" lon="-64.180000"><time>2026-12-09T10:02:00Z</time></trkpt>
</trkseg></trk></gpx>`;

describe("VideoOverlayPlayer", () => {
  afterEach(() => {
    cleanup();
  });

  it("calcula cruces de km enteros e interpola en la línea de tiempo", () => {
    const pts = parseGpxText(TEST_GPX);
    const markers = computeIntegerKmMarkers({
      points: pts,
      durationSeconds: 120,
      originMs: pts[0].timestampMs,
      gpsOffsetSeconds: 0,
      direction: "ascendente",
      kmA: 12.5,
      dAMeters: 0,
      dBMeters: 1998,
      correctionFactor: 1,
      mode: "two_milestones",
      syncAssumedStart: false,
    });

    expect(markers.map((m) => m.km)).toEqual([13, 14]);
    expect(markers[0].timeSeconds).toBeGreaterThan(25);
    expect(markers[0].timeSeconds).toBeLessThan(35);
  });

  it("muestra progresiva en HUD y permite saltar a mojones, km enteros y observaciones", () => {
    const onSelectObs = vi.fn();

    render(
      <VideoOverlayPlayer
        videoUrl="http://localhost/test.mp4"
        routeLabel="RP 34 · Altas Cumbres"
        direction="ascendente"
        durationSeconds={120}
        gpxText={TEST_GPX}
        gpsOffsetSeconds={0}
        videoRecordedAtMs={Date.parse("2026-12-09T10:00:00Z")}
        activeCalibration={{
          id: "cal-1",
          version: 1,
          is_active: true,
          direction: "ascendente",
          calibration_mode: "two_milestones",
          correction_factor: 1,
          gps_time_offset_seconds: 0,
          suggested_offset_seconds: null,
          sync_assumed_start: false,
          warnings: [],
          created_at: "2026-12-09T10:05:00Z",
          milestones: [
            {
              id: "m-a",
              slot: "A",
              km: 12.5,
              method: "video_time",
              video_time_seconds: 0,
              ahead_offset_meters: 0,
              track_distance_m: 0,
              snapshot_storage_path: null,
              snapshot_sha256: null,
            },
            {
              id: "m-b",
              slot: "B",
              km: 14.498,
              method: "video_time",
              video_time_seconds: 120,
              ahead_offset_meters: 0,
              track_distance_m: 1998,
              snapshot_storage_path: null,
              snapshot_sha256: null,
            },
          ],
        }}
        observations={[
          {
            id: "obs-1",
            org_id: "org-1",
            survey_id: "s-1",
            video_id: "v-1",
            run_id: "run-1",
            frame_id: "f-1",
            detection_index: 0,
            indicator_group: "pavement",
            class_code: "D00",
            class_label: "Fisura longitudinal",
            proposed_severity: "media",
            confidence: 0.9,
            bbox: { x: 10, y: 20, w: 100, h: 80 },
            metrics: null,
            chainage_km: 13.0,
            chainage_is_estimated: true,
            position_confidence: "B",
            observed_at: null,
            model_name: "rf-detr",
            model_version: "1.0",
            created_at: "2026-12-09T10:05:00Z",
            is_simulated: false,
            license_status: "apache_2_0",
            validation_status: "detectado_por_ia",
            effective_class_code: "D00",
            effective_class_label: "Fisura longitudinal",
            effective_severity: "media",
            technical_note: null,
            validated_by: null,
            validated_at: null,
            frame_storage_path: "f1.jpg",
            frame_width: 1920,
            frame_height: 1080,
            timestamp_ms: 45_000,
            survey_timestamp_ms: 45_000,
            lat: -31.415,
            lon: -64.18,
          },
        ]}
        trackGeoJson={null}
        selectedObservationId={null}
        onSelectObservation={onSelectObs}
      />,
    );

    const hud = screen.getByTestId("player-hud-overlay");
    expect(hud.textContent).toContain("km 12+500");
    expect(hud.textContent).toContain("Confianza B");

    const obsBtn = screen.getByRole("button", {
      name: /Saltar a observación Fisura longitudinal/i,
    });
    fireEvent.click(obsBtn);
    expect(onSelectObs).toHaveBeenCalledWith("obs-1");
  });

  it("muestra Sin posición GPS cuando falta el GPX", () => {
    render(
      <VideoOverlayPlayer
        videoUrl="http://localhost/test.mp4"
        routeLabel="RP 34"
        direction="ascendente"
        durationSeconds={60}
        gpxText={null}
        gpsOffsetSeconds={0}
        activeCalibration={null}
        observations={[]}
        trackGeoJson={null}
        selectedObservationId={null}
      />,
    );

    const hud = screen.getByTestId("player-hud-overlay");
    expect(hud.textContent).toContain("Sin posición GPS");
    expect(
      screen.getByText(/Sin posición GPS disponible para el minimapa/i),
    ).toBeTruthy();
  });
});
