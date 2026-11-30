import { describe, expect, it } from "vitest";
import cs from "../../../messages/cs.json";
import en from "../../../messages/en.json";
import { pageMetadata } from "./metadata";

const TEXTS = {
  cs: {
    title: "GeoGrind – mapa ovládaná textovými příkazy",
    description:
      "Napište například „Ukaž Eiffelovu věž“ a mapa vás tam přenese. Mapa světa ovládaná česky i anglicky s pomocí AI. Autor: Jakub Holeček.",
    imageAlt: "Aplikace GeoGrind",
  },
  en: {
    title: "GeoGrind – a map you control with text commands",
    description:
      "Type “Show the Eiffel Tower” and the map takes you there. A world map you control in English or Czech with the help of AI. By Jakub Holeček.",
    imageAlt: "The GeoGrind app",
  },
} as const;

const ALTERNATES = {
  cs: "https://geogrind.cz/cs",
  en: "https://geogrind.cz/en",
  "x-default": "https://geogrind.cz/",
};

const cases = [
  { locale: "cs", messages: cs, ogLocale: "cs_CZ", otherOgLocale: "en_US" },
  { locale: "en", messages: en, ogLocale: "en_US", otherOgLocale: "cs_CZ" },
] as const;

describe.each(cases)(
  "pageMetadata($locale)",
  ({ locale, messages, ogLocale, otherOgLocale }) => {
    const metadata = pageMetadata(locale, messages);
    const texts = TEXTS[locale];
    const imageUrl = `https://geogrind.cz/og/geogrind-preview-${locale}.png`;

    it("spec 016 AC-1: has the approved title and description of its language", () => {
      expect(metadata.title).toBe(texts.title);
      expect(metadata.description).toBe(texts.description);
    });

    it("spec 016 AC-4: declares its public address as the only canonical", () => {
      expect(metadata.alternates?.canonical).toBe(
        `https://geogrind.cz/${locale}`,
      );
    });

    it("spec 016 AC-5: lists the cs, en and x-default alternates of the public address", () => {
      expect(metadata.alternates?.languages).toEqual(ALTERNATES);
    });

    it("spec 016 AC-8: provides the Open Graph data with the image of its language", () => {
      expect(metadata.openGraph).toEqual({
        type: "website",
        siteName: "GeoGrind",
        title: texts.title,
        description: texts.description,
        url: `https://geogrind.cz/${locale}`,
        locale: ogLocale,
        alternateLocale: [otherOgLocale],
        images: [
          {
            url: imageUrl,
            width: 1200,
            height: 630,
            alt: texts.imageAlt,
            type: "image/png",
          },
        ],
      });
    });

    it("spec 016 AC-8: provides a large-image X card with the same texts and image", () => {
      expect(metadata.twitter).toEqual({
        card: "summary_large_image",
        title: texts.title,
        description: texts.description,
        images: [{ url: imageUrl, alt: texts.imageAlt }],
      });
    });
  },
);
