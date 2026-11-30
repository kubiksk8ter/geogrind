import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["cs", "en"],
  defaultLocale: "cs",
  localePrefix: "always",
  // The pages and the sitemap state the alternates with the public address (spec 016); the
  // middleware's `Link` header would build them from the request host and query instead.
  alternateLinks: false,
});

export type Locale = (typeof routing.locales)[number];
