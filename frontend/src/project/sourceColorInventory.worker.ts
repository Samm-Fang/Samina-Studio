import { isSourceColorSvg, scanSourceColorTiles } from "./sourceColorPixels";

type WorkerMessage = MessageEvent<{ file: File }>;
const scope = self as unknown as {
  onmessage: ((event: WorkerMessage) => void) | null;
  postMessage: (result: number | null) => void;
};

scope.onmessage = ({ data: { file } }) => {
  void (async () => {
    let image: ImageBitmap | undefined;
    try {
      image = await createImageBitmap(file);
      if (!image.width || !image.height) return null;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return null;
      return await scanSourceColorTiles(
        context, image, image.width, image.height, isSourceColorSvg(file),
      );
    } catch {
      return null;
    } finally {
      image?.close();
    }
  })().then((result) => scope.postMessage(result));
};
