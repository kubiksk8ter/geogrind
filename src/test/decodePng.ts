import { inflateSync } from "node:zlib";

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA value of a pixel, 0–255 per channel (255 alpha for images without one). */
  pixel(x: number, y: number): [number, number, number, number];
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Bytes per pixel of the supported 8-bit colour types: RGB and RGBA.
const BYTES_PER_PIXEL: Partial<Record<number, number>> = { 2: 3, 6: 4 };
const OPAQUE = 255;

/**
 * Minimal decoder for the 8-bit RGB or RGBA, non-interlaced PNGs of the app icons and the
 * sharing preview images.
 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (!SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new Error("not a PNG");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bytesPerPixel = 0;
  const data: Uint8Array[] = [];

  for (let offset = SIGNATURE.length; offset < bytes.length; ) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      bytesPerPixel = BYTES_PER_PIXEL[body[9] ?? -1] ?? 0;
      if (body[8] !== 8 || bytesPerPixel === 0 || body[12] !== 0) {
        throw new Error(
          "only 8-bit RGB or RGBA non-interlaced PNGs are supported",
        );
      }
    }
    if (type === "IDAT") data.push(body);
    offset += 12 + length;
  }

  const pixels = unfilter(
    inflateSync(Buffer.concat(data)),
    width * bytesPerPixel,
    height,
    bytesPerPixel,
  );
  return {
    width,
    height,
    pixel(x, y) {
      const start = (y * width + x) * bytesPerPixel;
      return [
        pixels[start] ?? 0,
        pixels[start + 1] ?? 0,
        pixels[start + 2] ?? 0,
        bytesPerPixel === 4 ? (pixels[start + 3] ?? 0) : OPAQUE,
      ];
    },
  };
}

function unfilter(
  raw: Uint8Array,
  stride: number,
  height: number,
  bytesPerPixel: number,
) {
  const out = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left =
        i >= bytesPerPixel ? (out[row * stride + i - bytesPerPixel] ?? 0) : 0;
      const up = row > 0 ? (out[(row - 1) * stride + i] ?? 0) : 0;
      const upLeft =
        row > 0 && i >= bytesPerPixel
          ? (out[(row - 1) * stride + i - bytesPerPixel] ?? 0)
          : 0;
      out[row * stride + i] =
        ((line[i] ?? 0) + predict(filter, left, up, upLeft)) & 0xff;
    }
  }
  return out;
}

function predict(
  filter: number | undefined,
  left: number,
  up: number,
  upLeft: number,
) {
  switch (filter) {
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return Math.floor((left + up) / 2);
    case 4: {
      const estimate = left + up - upLeft;
      const toLeft = Math.abs(estimate - left);
      const toUp = Math.abs(estimate - up);
      const toUpLeft = Math.abs(estimate - upLeft);
      if (toLeft <= toUp && toLeft <= toUpLeft) return left;
      return toUp <= toUpLeft ? up : upLeft;
    }
    default:
      return 0;
  }
}
