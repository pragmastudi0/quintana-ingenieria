import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SurveyUploadWorkspace } from "@/components/SurveyUploadWorkspace";

const mockInsert = vi.fn();
const mockUpdateEq = vi.fn();
const mockStart = vi.fn();
const mockCreateResumableVideoUpload = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({
    url: "http://127.0.0.1:54521",
    anonKey: "anon-key",
  }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: "user-1" } },
      }),
      getSession: async () => ({
        data: { session: { access_token: "token-123" } },
      }),
    },
    from: () => ({
      insert: mockInsert,
      update: () => ({
        eq: mockUpdateEq,
      }),
    }),
  }),
}));

vi.mock("@/lib/tus-upload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tus-upload")>();
  return {
    ...actual,
    createResumableVideoUpload: (opts: unknown) =>
      mockCreateResumableVideoUpload(opts),
  };
});

describe("SurveyUploadWorkspace file selection regression", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsert.mockResolvedValue({ error: null });
    mockUpdateEq.mockResolvedValue({ error: null });
    mockStart.mockResolvedValue(undefined);
    mockCreateResumableVideoUpload.mockReturnValue({
      start: mockStart,
      pause: vi.fn(),
      getUploadUrl: () => null,
    });
  });

  it("snapshots selected files before resetting input.value and starts TUS upload", async () => {
    render(
      <SurveyUploadWorkspace
        orgId="org-1"
        surveyId="survey-1"
        initialVideos={[]}
        initialRuns={[]}
      />,
    );

    const input = screen.getByLabelText(/Seleccionar video/i) as HTMLInputElement;
    const videoFile = new File(["dummy-video-bytes"], "IMG_0001.MOV", {
      type: "video/quicktime",
    });

    // Simulamos un FileList vivo que se vacía al resetear input.value = ""
    let activeFiles: File[] = [videoFile];
    const liveFileList = {
      get length() {
        return activeFiles.length;
      },
      item(index: number) {
        return activeFiles[index] ?? null;
      },
      [Symbol.iterator]: function* () {
        yield* activeFiles;
      },
    };
    Object.defineProperty(liveFileList, 0, {
      get: () => activeFiles[0],
    });
    Object.defineProperty(input, "files", {
      configurable: true,
      get: () => liveFileList,
    });
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => (activeFiles.length ? "C:\\fakepath\\IMG_0001.MOV" : ""),
      set: (val: string) => {
        if (val === "") {
          activeFiles = [];
        }
      },
    });

    fireEvent.change(input);

    await waitFor(() => {
      expect(mockInsert).toHaveBeenCalledTimes(1);
    });
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        original_filename: "IMG_0001.MOV",
        file_size_bytes: videoFile.size,
        upload_status: "uploading",
      }),
    );
    await waitFor(() => {
      expect(mockStart).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText("IMG_0001.MOV")).toBeInTheDocument();
  });
});
