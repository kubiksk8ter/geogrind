// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routing } from "@/i18n/routing";
import { type DecodedPng, decodePng } from "@/test/decodePng";
import { PREVIEW_IMAGE_SIZE, previewImagePath } from "./seoAddresses";

const MAX_BYTES = 600_000;
// Bounds of the enlarged command input as it appears in both images (px), read from the images
// themselves. Update them when retaken images place the input elsewhere.
const COMMAND_INPUT = { left: 100, top: 435, right: 1100, bottom: 548 };

const readImage = (path: string) =>
  readFile(join(process.cwd(), "public", path));

function differenceBox(first: DecodedPng, second: DecodedPng) {
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  for (let y = 0; y < first.height; y++) {
    for (let x = 0; x < first.width; x++) {
      if (first.pixel(x, y).join() === second.pixel(x, y).join()) continue;
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return box;
}

describe("sharing preview images", () => {
  it.each(routing.locales)(
    "spec 016 AC-9: the %s image is a 1200 x 630 PNG of at most 600 KB",
    async (locale) => {
      const file = await readImage(previewImagePath(locale));
      const image = decodePng(file);

      expect(file.byteLength).toBeLessThanOrEqual(MAX_BYTES);
      expect({ width: image.width, height: image.height }).toEqual(
        PREVIEW_IMAGE_SIZE,
      );
    },
  );

  it("spec 016 AC-12: the images differ only inside the command input", async () => {
    const cs = decodePng(await readImage(previewImagePath("cs")));
    const en = decodePng(await readImage(previewImagePath("en")));

    const box = differenceBox(cs, en);

    expect(box.right).toBeGreaterThan(-1);
    expect(box.left).toBeGreaterThanOrEqual(COMMAND_INPUT.left);
    expect(box.top).toBeGreaterThanOrEqual(COMMAND_INPUT.top);
    expect(box.right).toBeLessThanOrEqual(COMMAND_INPUT.right);
    expect(box.bottom).toBeLessThanOrEqual(COMMAND_INPUT.bottom);
  });
});
