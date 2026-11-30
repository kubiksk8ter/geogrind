import { describe, expect, it } from "vitest";
import { MAP_CONFIG } from "./config";

describe("MAP_CONFIG", () => {
  const [[west, south], [east, north]] = MAP_CONFIG.initialBounds;

  it("has a valid bounding box", () => {
    expect(west).toBeLessThan(east);
    expect(south).toBeLessThan(north);
  });

  it("015 AC-1: initial bounds cover mainland Europe and Africa", () => {
    // Cap-Vert (Senegal), Ras Hafun (Somalia), Cape Agulhas, Nordkapp.
    expect(west).toBeLessThanOrEqual(-17.6);
    expect(east).toBeGreaterThanOrEqual(51.4);
    expect(south).toBeLessThanOrEqual(-34.9);
    expect(north).toBeGreaterThanOrEqual(71.2);
  });
});
