import express, { Application, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env.js";
import { logger, c } from "./utils/logger.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { standardRateLimiter } from "./middleware/rateLimiter.js";
import healthRouter from "./routes/health.routes.js";
import apiRouter from "./routes/index.js";

const app: Application = express();

// Trust reverse proxy hops (e.g. Vercel, Cloudflare, AWS ALB) so express-rate-limit
// and logger correctly read client IPs from X-Forwarded-For.
app.set("trust proxy", 1);

// Security and utility middleware
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);
const allowedOrigins = [
  env.CLIENT_ORIGIN,
  "http://localhost:3000",
  "https://recruiting-standard.vercel.app",
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (
        allowedOrigins.includes(origin) ||
        origin.endsWith(".vercel.app") ||
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      ) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    exposedHeaders: ["Content-Disposition", "Content-Type", "Content-Length"],
  })
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

if (env.NODE_ENV !== "test") {
  app.use(
    morgan(
      (tokens, req, res) => {
        const status = tokens.status(req, res) || "200";
        const method = tokens.method(req, res) || "GET";
        const url = tokens.url(req, res) || "/";
        const responseTime = tokens["response-time"](req, res) || "0";
        const contentLength = tokens.res(req, res, "content-length") || "-";

        let statusColor = c.brightGreen;
        const statusCode = parseInt(status, 10);
        if (statusCode >= 500) {
          statusColor = c.brightRed;
        } else if (statusCode >= 400) {
          statusColor = c.brightYellow;
        } else if (statusCode >= 300) {
          statusColor = c.cyan;
        }

        return `${c.bold(c.brightCyan(method))} ${url} ${statusColor(status)} ${c.gray(`${contentLength} - ${responseTime} ms`)}`;
      },
      {
        stream: {
          write: (message: string) => logger.info("HTTP", message.trim()),
        },
      }
    )
  );
}

// Global rate limiting
app.use("/api", standardRateLimiter);

// Health check and root API routing
app.use("/health", healthRouter);
app.use("/api/v1", apiRouter);

// Root fallback handler
app.get("/", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "MVP 4.18 Backend API",
    status: "healthy",
    docs: "/api/v1/health",
    timestamp: new Date().toISOString(),
  });
});

// Centralized error handling
app.use(errorHandler);

export default app;
