import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatDuration,
  parseGoProFilename,
  sanitizeFilename,
  sortAndAssignChapters,
} from "@/lib/video-files";

describe("video-files helpers", () => {
  it("parses GoPro chapter filenames and sorts chapters in order", () => {
    expect(parseGoProFilename("GX020145.MP4")).toEqual({
      chapterIndex: 2,
      recordingGroupId: "GX_0145",
    });
    expect(parseGoProFilename("IMG_1234.MOV")).toBeNull();

    const ch3 = new File(["c"], "GX030145.MP4", { type: "video/mp4" });
    const ch1 = new File(["a"], "GX010145.MP4", { type: "video/mp4" });
    const ch2 = new File(["b"], "GX020145.MP4", { type: "video/mp4" });

    const ordered = sortAndAssignChapters([ch3, ch1, ch2]);
    expect(ordered.map((x) => x.file.name)).toEqual([
      "GX010145.MP4",
      "GX020145.MP4",
      "GX030145.MP4",
    ]);
    expect(ordered.map((x) => x.chapterIndex)).toEqual([1, 2, 3]);
    expect(ordered[0].recordingGroupId).toBe("GX_0145");
  });

  it("assigns sequential chapters to iPhone MOV clips", () => {
    const f1 = new File(["1"], "IMG_0010.MOV", { type: "video/quicktime" });
    const f2 = new File(["2"], "IMG_0011.MOV", { type: "video/quicktime" });

    const ordered = sortAndAssignChapters([f1, f2]);
    expect(ordered.map((x) => x.chapterIndex)).toEqual([1, 2]);
    expect(ordered[0].recordingGroupId).toBeNull();
  });

  it("formats bytes, durations, and filenames cleanly", () => {
    expect(formatBytes(1024 * 1024)).toBe("1,00 MB");
    expect(formatDuration(612)).toBe("10 min 12 s");
    expect(formatDuration(null)).toBe("Duración pendiente");
    expect(sanitizeFilename("ruta 9 (tramo 1).mp4")).toBe(
      "ruta_9_tramo_1_.mp4",
    );
  });
});
