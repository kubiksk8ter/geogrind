// @vitest-environment node
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "./proxy";

const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

describe("proxy matcher", () => {
  it.each(["/", "/cs", "/en", "/en?x=1", "/about", "/en/about"])(
    "runs the locale middleware on %s",
    (url) => {
      expect(matches(url)).toBe(true);
    },
  );

  it.each([
    "/api/command",
    "/api/metrics",
    "/_next/static/chunks/main.js",
    "/robots.txt",
    "/sitemap.xml",
    "/manifest.webmanifest",
    "/favicon.ico",
    "/release.json",
    "/og/geogrind-preview-cs.png",
  ])("leaves %s alone", (url) => {
    expect(matches(url)).toBe(false);
  });
});
