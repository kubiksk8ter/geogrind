import type { MetadataRoute } from "next";
import { routing } from "@/i18n/routing";
import { LANGUAGE_ALTERNATES, localeUrl } from "./seoAddresses";

// "/" only picks the language, so it is an alternate (x-default), not an entry of its own.
export default function sitemap(): MetadataRoute.Sitemap {
  return routing.locales.map((locale) => ({
    url: localeUrl(locale),
    alternates: { languages: LANGUAGE_ALTERNATES },
  }));
}
