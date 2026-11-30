import { PUBLIC_ORIGIN } from "@/config";
import type { Locale } from "@/i18n/routing";

/** Public address of a language version, without query or fragment. */
export function localeUrl(locale: Locale): string {
  return `${PUBLIC_ORIGIN}/${locale}`;
}

/**
 * Language alternates stated by the pages and the sitemap. `x-default` is "/", which picks the
 * language by cookie or browser preference.
 */
export const LANGUAGE_ALTERNATES: Record<Locale | "x-default", string> = {
  cs: localeUrl("cs"),
  en: localeUrl("en"),
  "x-default": `${PUBLIC_ORIGIN}/`,
};

export const SITEMAP_URL = `${PUBLIC_ORIGIN}/sitemap.xml`;

export const PREVIEW_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** Path of the sharing preview image in `public/`; only crawlers of shared links fetch it. */
export function previewImagePath(locale: Locale): string {
  return `/og/geogrind-preview-${locale}.png`;
}
