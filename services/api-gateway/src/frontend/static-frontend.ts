import fs from "fs";
import path from "path";
import express from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * Serve the built frontend from the gateway (FRONTEND_DIST_DIR).
 *
 * Used by the free-tier deployment (deploy/all-in-one): the app and the API
 * share one origin, which the httpOnly session cookies require (same site),
 * and there is no CORS to configure. Off unless FRONTEND_DIST_DIR is set;
 * local development keeps Vite's dev server.
 *
 * - The Content-Security-Policy is taken from the <meta> tag the build wrote
 *   into index.html (frontend/csp.ts, built with the API URL the bundle
 *   calls), so the header and the page can never disagree. It is sent as a
 *   header with `frame-ancestors 'none'` added (a meta tag cannot carry it),
 *   replacing helmet's API policy for these responses.
 * - Files under /assets have content hashes in their names: cached for a
 *   year. Everything else, index.html included, is revalidated every time.
 * - A GET for a path without a file extension that matches no file is a
 *   page route of the single-page app (/workspaces/..., /login): it gets
 *   index.html. A missing file (an extension) falls through to the JSON 404.
 * - /api, /socket.io, /health and /api-docs are never answered here, so an
 *   unknown API path keeps its JSON 404 (ISS-041).
 * - Dot files are never served (express.static's default).
 */

const CSP_META = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/?>/i;

const NOT_FRONTEND = /^\/(api|socket\.io|health|api-docs)(\/|$)/i;

const LONG_CACHE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

/** The policy from the build's CSP meta tag; throws when there is none. */
export const builtCspOf = (indexHtml: string): string => {
  const match = CSP_META.exec(indexHtml);
  if (!match) {
    throw new Error(
      "FRONTEND_DIST_DIR: index.html has no Content-Security-Policy meta tag; serve a production build (npm run build -w frontend)"
    );
  }
  return match[1];
};

export const createFrontendHandler = (distDir: string): RequestHandler => {
  const root = path.resolve(distDir);
  let indexHtml: string;
  try {
    indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
  } catch {
    throw new Error(`FRONTEND_DIST_DIR: no index.html in ${root}; build the frontend first (npm run build -w frontend)`);
  }
  const csp = `${builtCspOf(indexHtml)}; frame-ancestors 'none'`;
  const assetsDir = path.join(root, "assets") + path.sep;

  const serveFile = express.static(root, {
    index: false,
    redirect: false,
    setHeaders: (res, filePath) => {
      res.setHeader("Cache-Control", filePath.startsWith(assetsDir) ? LONG_CACHE : REVALIDATE);
    },
  });

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (NOT_FRONTEND.test(req.path)) return next();

    res.setHeader("Content-Security-Policy", csp);
    serveFile(req, res, (error?: unknown) => {
      if (error) return next(error);
      if (path.extname(req.path) !== "") return next();
      res.setHeader("Cache-Control", REVALIDATE);
      res.type("html").send(indexHtml);
    });
  };
};
