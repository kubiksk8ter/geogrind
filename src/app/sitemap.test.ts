import { describe, expect, it } from "vitest";
import sitemap from "./sitemap";

const ALTERNATES = {
  cs: "https://geogrind.cz/cs",
  en: "https://geogrind.cz/en",
  "x-default": "https://geogrind.cz/",
};

describe("sitemap.xml", () => {
  it("spec 016 AC-7: lists exactly /cs and /en, each with the language alternates", () => {
    expect(sitemap()).toEqual([
      { url: "https://geogrind.cz/cs", alternates: { languages: ALTERNATES } },
      { url: "https://geogrind.cz/en", alternates: { languages: ALTERNATES } },
    ]);
  });
});
