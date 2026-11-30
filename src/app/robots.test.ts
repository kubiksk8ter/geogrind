import { describe, expect, it } from "vitest";
import robots from "./robots";

describe("robots.txt", () => {
  it("spec 016 AC-6: lets all crawlers in except /api/ and names the sitemap", () => {
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/", disallow: "/api/" },
      sitemap: "https://geogrind.cz/sitemap.xml",
    });
  });
});
