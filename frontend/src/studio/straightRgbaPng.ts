const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const STREAM_CHUNK_BYTES = 64 * 1024;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return crc >>> 0;
});

function pngChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) chunk[index + 4] = type.charCodeAt(index);
  chunk.set(data, 8);
  let crc = 0xffffffff;
  for (let index = 4; index < chunk.length - 4; index += 1) {
    crc = CRC_TABLE[(crc ^ chunk[index]) & 0xff] ^ (crc >>> 8);
  }
  view.setUint32(chunk.length - 4, (crc ^ 0xffffffff) >>> 0);
  return chunk;
}

/** Encode straight RGBA bytes without canvas premultiplication or invisible-RGB loss. */
export async function encodeStraightRgbaPng(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Blob> {
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width <= 0 || height <= 0 || width > 0x7fffffff || height > 0x7fffffff
    || !Number.isSafeInteger(width * height * 4) || data.length !== width * height * 4) {
    throw new Error("Invalid RGBA dimensions or pixel buffer length");
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8; // Eight bits per channel.
  header[9] = 6; // Truecolor with alpha, unassociated (straight) RGB.
  const parts: BlobPart[] = [PNG_SIGNATURE, pngChunk("IHDR", header)];
  const rowBytes = width * 4;
  let row = 0;
  let rowOffset = 0;
  // Build at most 64 KiB of filter-0 scanlines per pull, including for wide rows.
  // Backpressure keeps the full uncompressed image out of an intermediate buffer.
  const scanlines = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (row === height) {
        controller.close();
        return;
      }
      const remaining = (height - row) * (rowBytes + 1) - rowOffset;
      const block = new Uint8Array(Math.min(STREAM_CHUNK_BYTES, remaining));
      let written = 0;
      while (written < block.length) {
        if (rowOffset === 0) {
          block[written++] = 0; // PNG filter type: None.
          rowOffset = 1;
        }
        const count = Math.min(block.length - written, rowBytes + 1 - rowOffset);
        const start = row * rowBytes + rowOffset - 1;
        block.set(data.subarray(start, start + count), written);
        written += count;
        rowOffset += count;
        if (rowOffset === rowBytes + 1) {
          row += 1;
          rowOffset = 0;
        }
      }
      controller.enqueue(block);
    },
  });
  const reader = scanlines.pipeThrough(new CompressionStream("deflate")).getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length; offset += STREAM_CHUNK_BYTES) {
        parts.push(pngChunk("IDAT", value.subarray(offset, offset + STREAM_CHUNK_BYTES)));
      }
    }
  } finally {
    reader.releaseLock();
  }
  parts.push(pngChunk("IEND", new Uint8Array(0)));
  return new Blob(parts, { type: "image/png" });
}
