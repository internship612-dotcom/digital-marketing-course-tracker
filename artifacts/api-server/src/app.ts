import express, { type ErrorRequestHandler, type Express } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { attachAuth, AuthServiceError } from "./lib/auth";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(cookieParser());
// Profile photos travel as data URLs, well past the 100kb default.
app.use(express.json({ limit: "12mb" }));
app.use(express.urlencoded({ extended: true }));
// Public pages, health checks and sign-in requests do not need an existing
// session. Avoid database lookups for each asset and for stale cookies during login.
app.use((req, res, next) => {
  const publicGet = req.method === "GET" && (
    req.path === "/api/healthz" || req.path === "/api/catalog/branches" ||
    req.path.startsWith("/api/login-code/")
  );
  const publicLogin = req.method === "POST" && [
    "/api/auth/login", "/api/auth/admin/local", "/api/auth/admin/supabase", "/api/auth/register",
  ].includes(req.path);
  if (!req.path.startsWith("/api/") || publicGet || publicLogin) return next();
  return attachAuth(req, res, next);
});

app.use("/api", router);

// A second health route outside the /api prefix, for uptime monitors. `/api/healthz`
// works just as well, but a monitor pointed at the bare hostname is the easy mistake to
// make, and a 404 there reads as an outage. Registered before the static block so it
// answers whether or not a client build is present; it is not a client route, so it
// never shadows one.
app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

// In development Vite serves the client on its own port and proxies /api here. Nothing
// does that in a deployment: the built bundle runs alone, so without the block below the
// API answers /api/* and every other URL 404s — the site itself never appears.
//
// Resolves the same from src/ and from dist/, since both sit one level inside the
// package: ../../course-tracker/dist/public either way.
const clientDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../course-tracker/dist/public",
);

if (fs.existsSync(path.join(clientDir, "index.html"))) {
  // index: false so "/" falls through to the SPA handler below and takes the same path
  // as every other route, rather than being special-cased by the static middleware.
  app.use(express.static(clientDir, { index: false }));

  // Wouter owns the routing, so a deep link such as /admin/documents has to come back as
  // index.html. A plain middleware rather than app.get("*"): Express 5 rewrote wildcard
  // patterns, and this also lets an unmatched /api/* keep falling through to a JSON 404
  // instead of quietly returning HTML to a fetch().
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(clientDir, "index.html"));
  });

  logger.info({ clientDir }, "Serving client build");
} else {
  // API-only deployment (the client lives on Vercel). Answer the bare root rather than
  // 404-ing it, so an uptime monitor aimed at the hostname reports up instead of down.
  app.get("/", (_req, res) => {
    res.json({ status: "ok", service: "course-tracker-api" });
  });

  logger.warn(
    { clientDir },
    "Client build not found — serving /api only. Run the course-tracker build before deploying.",
  );
}

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

const handleApiError: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof AuthServiceError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error?.status === 400 || error?.status === 413) {
    res.status(error.status).json({ error: error.status === 413 ? "Request is too large." : "Invalid request." });
    return;
  }
  logger.error({ requestId: req.id, name: error?.name, code: error?.cause?.code ?? error?.code }, "API request failed");
  res.status(503).json({ error: "The server is temporarily unavailable. Please try again shortly." });
};
app.use(handleApiError);

export default app;
