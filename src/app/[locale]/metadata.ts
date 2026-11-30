import type { Metadata } from "next";
import { createTranslator, type Messages } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { APP_NAME, AUTHOR_NAME, PUBLIC_ORIGIN } from "@/config";
import type { Locale } from "@/i18n/routing";
import {
  LANGUAGE_ALTERNATES,
  localeUrl,
  PREVIEW_IMAGE_SIZE,
  previewImagePath,
} from "../seoAddresses";

const OPEN_GRAPH_LOCALES: Record<Locale, string> = {
  cs: "cs_CZ",
  en: "en_US",
};

export function pageMetadata(locale: Locale, messages: Messages): Metadata {
  const t = createTranslator({ locale, messages, namespace: "seo" });
  const title = t("title", { appName: APP_NAME });
  const description = t("description", { author: AUTHOR_NAME });
  const url = localeUrl(locale);
  const image = {
    url: `${PUBLIC_ORIGIN}${previewImagePath(locale)}`,
    ...PREVIEW_IMAGE_SIZE,
    alt: t("imageAlt", { appName: APP_NAME }),
    type: "image/png",
  };

  return {
    title,
    description,
    alternates: { canonical: url, languages: LANGUAGE_ALTERNATES },
    openGraph: {
      type: "website",
      siteName: APP_NAME,
      title,
      description,
      url,
      locale: OPEN_GRAPH_LOCALES[locale],
      alternateLocale: Object.entries(OPEN_GRAPH_LOCALES)
        .filter(([other]) => other !== locale)
        .map(([, ogLocale]) => ogLocale),
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: image.url, alt: image.alt }],
    },
  };
}

export async function generatePageMetadata(): Promise<Metadata> {
  return pageMetadata(await getLocale(), await getMessages());
}
