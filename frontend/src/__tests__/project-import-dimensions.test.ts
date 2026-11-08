import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { uploadImagePreview } from "../api/system";
import { createProject } from "../project/document";
import { createProjectStore } from "../project/store";
import { importProjectFiles, ProjectAssets, readImageDimensions } from "../project/importFiles";

vi.mock("../api/system", () => ({ uploadImagePreview: vi.fn() }));

describe("project image dimension decoding", () => {
  const images: HTMLImageElement[] = [];
  const createObjectURL = vi.fn(() => "blob:project-image");
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    images.length = 0;
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("Image", class {
      src = "";
      naturalWidth = 400;
      naturalHeight = 200;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { images.push(this as unknown as HTMLImageElement); }
    });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    vi.mocked(uploadImagePreview).mockResolvedValue({ preview_url: "/api/files/preview.png", width: 6000, height: 4000 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["photo.NEF", "application/octet-stream"],
    ["photo.cr3", "image/x-canon-cr3"],
    ["photo.heic", "image/heic"],
    ["photo.heif", "image/heif"],
  ])("reads %s dimensions with the existing backend decoder", async (name, type) => {
    const file = new File(["original camera bytes"], name, { type });
    await expect(readImageDimensions(file)).resolves.toEqual({ width: 6000, height: 4000 });
    expect(uploadImagePreview).toHaveBeenCalledExactlyOnceWith(file);
    expect(images).toHaveLength(0);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("retains original RAW bytes as source and working content after importing", async () => {
    const file = new File([new Uint8Array([0, 128, 255, 7])], "original.dng", { type: "image/x-adobe-dng" });
    const assets = new ProjectAssets();
    const store = createProjectStore(createProject("project", "Camera", {
      widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
      zBoundariesUm: [], stackingDirection: "bottom-to-top",
      presets: { device: null, material: null, process: null },
    }));
    await importProjectFiles(store, assets, [file], { widthMm: 60 });
    const { sources, objects } = store.getState().document;
    expect(sources[0]).toMatchObject({ filename: file.name, mimeType: file.type, byteLength: 4, width: 6000, height: 4000 });
    expect(objects[0].transform).toMatchObject({ widthMm: 60, heightMm: 40 });
    expect(objects[0].workingImage.assetId).toBe(sources[0].sha256);
    expect(assets.get(sources[0].sha256)).toBe(file);
    expect(new Uint8Array(await assets.get(objects[0].workingImage.assetId).arrayBuffer())).toEqual(new Uint8Array([0, 128, 255, 7]));
  });

  it("preserves backend decoder failures without trying a browser decode", async () => {
    const failure = new Error("Optional RAW decoder unavailable");
    vi.mocked(uploadImagePreview).mockRejectedValue(failure);
    await expect(readImageDimensions(new File(["raw"], "photo.arw"))).rejects.toBe(failure);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it.each([
    [0, 4000], [-1, 4000], [6000, 0], [6000, -1],
    [Number.NaN, 4000], [6000, Number.NaN], [Number.POSITIVE_INFINITY, 4000], [6000, Number.POSITIVE_INFINITY],
  ])("rejects invalid backend dimensions %s × %s", async (width, height) => {
    vi.mocked(uploadImagePreview).mockResolvedValue({ preview_url: "/preview.png", width, height });
    await expect(readImageDimensions(new File(["raw"], "photo.raw"))).rejects.toThrow("Image has no dimensions");
  });

  it("reads ordinary image dimensions locally and releases the URL", async () => {
    const file = new File(["png"], "photo.png", { type: "image/png" });
    const pending = readImageDimensions(file);
    images[0].onload?.(new Event("load"));
    await expect(pending).resolves.toEqual({ width: 400, height: 200 });
    expect(uploadImagePreview).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(file);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
    expect(images[0]).toMatchObject({ src: "", onload: null, onerror: null });
  });

  it("rejects browser decode errors and releases the URL", async () => {
    const pending = readImageDimensions(new File(["bad"], "photo.png", { type: "image/png" }));
    images[0].onerror?.(new Event("error"));
    await expect(pending).rejects.toThrow("Cannot decode image");
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
  });

  it("stops a stalled browser decode after 30 seconds and releases the URL", async () => {
    vi.useFakeTimers();
    const pending = readImageDimensions(new File(["pending"], "photo.png", { type: "image/png" }));
    const rejected = expect(pending).rejects.toThrow("Image decode timed out");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
    expect(images[0]).toMatchObject({ src: "", onload: null, onerror: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[0, 200], [400, Number.NaN], [Number.POSITIVE_INFINITY, 200]])(
    "rejects invalid browser dimensions %s × %s and releases the URL", async (width, height) => {
      const pending = readImageDimensions(new File(["png"], "photo.png", { type: "image/png" }));
      Object.defineProperties(images[0], { naturalWidth: { value: width }, naturalHeight: { value: height } });
      images[0].onload?.(new Event("load"));
      await expect(pending).rejects.toThrow("Image has no dimensions");
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
    },
  );

  it("releases the URL if creating the browser decoder throws", async () => {
    vi.stubGlobal("Image", class { constructor() { throw new Error("Image creation failed"); } });
    await expect(readImageDimensions(new File(["png"], "photo.png", { type: "image/png" }))).rejects.toThrow("Image creation failed");
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
  });

  it("releases the URL and timer if assigning the decode source throws", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Image", class {
      onload = null;
      onerror = null;
      set src(value: string) { if (value) throw new Error("Image source rejected"); }
    });
    await expect(readImageDimensions(new File(["png"], "photo.png", { type: "image/png" }))).rejects.toThrow("Image source rejected");
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:project-image");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains a nonzero SVG viewBox without browser or backend decoding", async () => {
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 12 40 20"><path d="M0 0H20V10Z"/></svg>'], "art.svg", { type: "image/svg+xml" });
    await expect(readImageDimensions(file)).resolves.toEqual({ width: 40, height: 20, viewport: { x: -5, y: 12, width: 40, height: 20 } });
    expect(images).toHaveLength(0);
    expect(uploadImagePreview).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
