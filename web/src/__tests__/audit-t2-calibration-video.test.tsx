/**
 * Auditoría 2026-12-10 — Tanda 2, A-04.
 * Los mojones se marcan sobre el video que se muestra; la calibración debe guardar ESE video
 * (no simplemente el primero de la lista) para que el worker ancle bien el instante.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";

const stepProps = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "http://127.0.0.1:54521", anonKey: "anon-key" }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
    from: () => ({ insert: vi.fn(), update: () => ({ eq: vi.fn() }) }),
    rpc: vi.fn(async () => ({ data: [], error: null })),
  }),
}));
vi.mock("@/components/ChainageReferenceStep", () => ({
  ChainageReferenceStep: (props: Record<string, unknown>) => {
    stepProps(props);
    return null;
  },
}));

afterEach(() => cleanup());

describe("video de referencia de los mojones (A-04)", () => {
  it("usa el video que se muestra, aunque no sea el primero de la lista", () => {
    render(
      <SurveyUploadWorkspace
        orgId="org-1"
        surveyId="survey-1"
        initialRuns={[]}
        initialPrimaryVideoUrl="https://example.invalid/vid-b.mp4"
        initialPrimaryVideoId="vid-b"
        initialVideos={[
          {
            id: "vid-a",
            chapter_index: 1,
            recording_group_id: null,
            original_filename: "GX010001.MP4",
            file_size_bytes: 10,
            sha256: null,
            duration_seconds: null,
            width: null,
            height: null,
            storage_path: "org-1/survey-1/vid-a/GX010001.MP4",
            upload_status: "uploading",
          },
          {
            id: "vid-b",
            chapter_index: 2,
            recording_group_id: null,
            original_filename: "GX020001.MP4",
            file_size_bytes: 10,
            sha256: "b".repeat(64),
            duration_seconds: 600,
            width: 1920,
            height: 1080,
            storage_path: "org-1/survey-1/vid-b/GX020001.MP4",
            upload_status: "uploaded",
          },
        ]}
      />,
    );
    const last = stepProps.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(last.primaryVideoId).toBe("vid-b");
    expect(last.videoFilename).toBe("GX020001.MP4");
  });
});
