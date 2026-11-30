import createMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";

export default createMiddleware(routing);

export const config = {
  // Every path except the API, Next.js internals and files (anything containing a dot).
  matcher: "/((?!api|_next|_vercel|.*\\..*).*)",
};
