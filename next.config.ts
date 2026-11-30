import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin();

// Only the release packaging (deploy/package-release.sh) needs the self-contained server;
// `npm run build` and `npm start` stay as they are.
const standalone = process.env.GEOGRIND_STANDALONE === "1";

// Other hosts allowed to load the dev server, e.g. a phone on the LAN; ignored in production.
const devOrigins = process.env.DEV_ALLOWED_ORIGINS?.split(",")
  .map((host) => host.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  ...(standalone && { output: "standalone" }),
  ...(devOrigins && { allowedDevOrigins: devOrigins }),
};

export default withNextIntl(nextConfig);
