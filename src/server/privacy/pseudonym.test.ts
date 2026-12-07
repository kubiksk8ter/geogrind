import { describe, expect, it } from "vitest";
import { formatPseudonym, keyIdOf } from "./pseudonym";

const LIVE = "liveKey0";
const live = formatPseudonym(LIVE, "abcdefghijklmnop");

describe("keyIdOf", () => {
  it("reads the key period of a pseudonym", () => {
    expect(keyIdOf(live)).toBe(LIVE);
  });

  it.each([
    "203.0.113.7",
    "2001:0db8:0000:0000::/64",
    "",
    "liveKey0~short",
    `${live}x`,
    "live/ey0~abcdefghijklmnop",
  ])("AC-12: %j is not a pseudonym", (id) => {
    expect(keyIdOf(id)).toBeNull();
  });
});
