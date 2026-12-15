import { describe, expect, it } from "vitest";
import { labeledVideoDownloadName } from "./video-files";

describe("labeledVideoDownloadName", () => {
  it("usa la fecha de creación del video", () => {
    expect(labeledVideoDownloadName("2026-12-14T18:30:00Z")).toBe("video-con-kilometraje-2026-12-14.mp4");
  });
  it("sin fecha válida, nombre sin fecha", () => {
    expect(labeledVideoDownloadName(null)).toBe("video-con-kilometraje.mp4");
    expect(labeledVideoDownloadName("ayer")).toBe("video-con-kilometraje.mp4");
  });
});
