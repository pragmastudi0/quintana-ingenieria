// @vitest-environment node
/**
 * La ficha del relevamiento se renderiza primero en el servidor, donde no existe DOMParser.
 * Con un GPX cargado, leerlo durante el render tiraba «DOMParser is not defined» (HTTP 500).
 */
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseGpxText } from "@/lib/chainage";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "http://127.0.0.1:54521", anonKey: "anon-key" }),
}));

const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
  <trkpt lat="-31.420000" lon="-64.180000"><ele>500</ele><time>2026-12-09T10:00:00Z</time></trkpt>
  <trkpt lon="-64.180000" lat="-31.419000"><time>2026-12-09T10:00:30Z</time></trkpt>
  <trkpt lat="-31.411007" lon="-64.180000"/>
  <trkpt lat='-31.402014' lon='-64.180000'><time>2026-12-09T10:02:00Z</time></trkpt>
</trkseg></trk></gpx>`;

describe("GPX en el servidor", () => {
  it("parseGpxText funciona sin DOMParser", () => {
    expect(typeof (globalThis as { DOMParser?: unknown }).DOMParser).toBe("undefined");
    const pts = parseGpxText(GPX);
    expect(pts).toHaveLength(3);
    expect(pts[0]).toMatchObject({ lat: -31.42, lon: -64.18, timestampMs: Date.parse("2026-12-09T10:00:00Z") });
    expect(pts[1].lat).toBeCloseTo(-31.419);
    expect(pts[2].timestampMs).toBe(Date.parse("2026-12-09T10:02:00Z"));
  });

  it("la ficha con GPX se renderiza en el servidor sin error", () => {
    for (const step of [2, 3, 4] as const) {
      expect(() =>
        renderToString(
          <SurveyUploadWorkspace
            orgId="org-1"
            surveyId="survey-1"
            initialStep={step}
            initialVideos={[
              {
                id: "vid-1",
                chapter_index: 1,
                recording_group_id: null,
                original_filename: "IMG_0001.MOV",
                file_size_bytes: 10,
                sha256: "a".repeat(64),
                duration_seconds: 120,
                width: 1920,
                height: 1080,
                storage_path: "org-1/survey-1/vid-1/IMG_0001.MOV",
                upload_status: "uploaded",
                recorded_at: "2026-12-09T10:00:00Z",
                codec: "hevc",
              },
            ]}
            initialRuns={[]}
            initialGpxText={GPX}
            initialExternalGpsPath="org-1/survey-1/gpx/9f552b7c-f532-4349-af91-6342f91f6fb5-r.gpx"
            initialPrimaryVideoUrl="https://example.invalid/v.mov"
            initialPrimaryVideoId="vid-1"
          />,
        ),
      ).not.toThrow();
    }
  });
});
