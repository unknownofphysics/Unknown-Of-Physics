import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import compression from "compression";
import path from "path";
import { createServer as createViteServer } from "vite";
import { createPaymentsRouter } from "./src/server/payments/routes.ts";
import { createCoursesRouter } from "./src/server/courses/routes.ts";
import { createExamsRouter } from "./src/server/exams/routes.ts";
import { createMentorsRouter } from "./src/server/mentors/routes.ts";
import { createAiRouter } from "./src/server/ai/routes.ts";
import { createAdminAuthRouter } from "./src/server/admin/authRoutes.ts";
import { createStudentAuthRouter } from "./src/server/students/authRoutes.ts";
import { createNotificationsRouter } from "./src/server/notifications/routes.ts";
import { createRoutinesRouter } from "./src/server/routines/routes.ts";
import { expireDueEnrollmentsBatch } from "./src/server/access/accessGuard.ts";
import { flushExamsToDiskSync } from "./src/server/exams/store.ts";
import { flushPaymentsToDiskSync } from "./src/server/payments/store.ts";

function isAuthorizedCronRequest(req: express.Request): boolean {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  if (!configuredSecret) {
    return false;
  }

  const authHeader = String(req.headers.authorization || "");
  const bearerToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const headerToken = String(req.headers["x-cron-secret"] || "").trim();
  const provided = bearerToken || headerToken;

  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(configuredSecret, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.set("trust proxy", 1);

  // Gzip/deflate compression for fast exam/course JSON delivery (skip video range streams)
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) => {
        if (req.path.includes("/stream")) return false;
        return compression.filter(req, res);
      },
    })
  );

  // JSON parsing middleware
  app.use(express.json({ limit: "25mb" }));

  // API Routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", message: "Unknown Of Physics API is running" });
  });

  app.all("/api/cron/expire-enrollments", async (req, res) => {
    if (!isAuthorizedCronRequest(req)) {
      return res.status(401).json({ error: "Unauthorized cron request" });
    }
    try {
      const result = await expireDueEnrollmentsBatch();
      return res
        .setHeader("Cache-Control", "no-store, private")
        .json({ ok: true, ...result });
    } catch (err) {
      console.error("[Cron Expire Error]", err);
      return res.status(500).json({ error: "Failed to run expiration batch" });
    }
  });

  app.use("/api/admin/auth", createAdminAuthRouter());
  app.use("/api/student/auth", createStudentAuthRouter());
  app.use("/api/notifications", createNotificationsRouter());
  app.use("/api/routines", createRoutinesRouter());
  app.use("/api/payments", createPaymentsRouter());
  app.use("/api/mentors", createMentorsRouter());
  app.use("/api/ai", createAiRouter());
  app.use("/api/courses", createExamsRouter());
  app.use("/api/courses", createCoursesRouter());

  // Vite integration
  let vite: Awaited<ReturnType<typeof createViteServer>> | null = null;
  if (process.env.NODE_ENV !== "production") {
    process.env.DISABLE_HMR = process.env.DISABLE_HMR || "true";
    vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath, { maxAge: "1h" }));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  let retries = 0;
  const listenWithRetry = () => {
    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });

    // Keep connections alive cleanly for high-concurrency exam bursts
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && retries < 3) {
        retries += 1;
        console.warn(`Port ${PORT} busy, retrying (${retries}/3)...`);
        setTimeout(listenWithRetry, 500);
        return;
      }
      console.error("Server error:", err);
      process.exit(1);
    });

    const shutdown = async () => {
      flushExamsToDiskSync();
      flushPaymentsToDiskSync();
      try {
        if (vite) await vite.close();
      } catch {
        // ignore
      }
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1000).unref();
    };

    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  };

  listenWithRetry();
}

startServer();
