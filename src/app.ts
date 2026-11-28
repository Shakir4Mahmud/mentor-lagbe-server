import express, { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { connectDB } from "./config/db";
import tuitionRoutes from "./routes/tuition.routes";
import statsRoutes from "./routes/stats.routes";
import applicationRoutes from "./routes/application.routes";
import bookmarkRoutes from "./routes/bookmark.routes";
import tutorRoutes from "./routes/tutor.routes";
import adminRoutes from "./routes/admin.routes";
import paymentRoutes from "./routes/payment.routes";
import bkashRoutes from "./routes/bkash.routes";
import sslRoutes from "./routes/sslcommerz.routes";
import reviewRoutes from "./routes/review.routes";

const app = express();

// Render/Vercel terminate TLS before traffic reaches Express. Without this,
// rate limiter/secure cookies see the proxy IP instead of the real client.
app.set("trust proxy", 1);

// Standard security headers (nosniff, HSTS, frame guard, referrer policy...).
app.use(helmet());

// Structured request logs with a request ID (Render log viewer friendly).
app.use((req: Request, res: Response, next: NextFunction) => {
  const requestId = String(req.header("x-request-id") || randomUUID());
  res.setHeader("x-request-id", requestId);
  const startedAt = Date.now();

  res.on("finish", () => {
    console.log(
      JSON.stringify({
        type: "request",
        requestId,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      })
    );
  });

  next();
});

const allowedOrigins = String(process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((value) => value.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Requests without an Origin (health checks, server-to-server) are fine;
      // browser requests must match CLIENT_URL exactly.
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) {
        callback(null, true);
        return;
      }
      callback(new Error("Origin not allowed"));
    },
    credentials: true,
  })
);

// Basic flood protection for the whole API; stricter limits on admin/payments.
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  })
);

const sensitiveLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

app.use(express.json({ limit: "1mb" }));
// SSLCommerz IPN posts form-encoded data.
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

// Home route
app.get("/", (req: Request, res: Response) => {
  res.json({ message: "MentorLagbe server is running" });
});

// Health check
app.get("/api/health", async (req: Request, res: Response) => {
  try {
    const db = await connectDB();
    await db.command({ ping: 1 });
    res.json({ status: "ok", database: "connected" });
  } catch (error) {
    res.status(500).json({ status: "error", database: "not connected" });
  }
});

// Tuition routes
app.use("/api/tuitions", tuitionRoutes);

// Stats routes
app.use("/api/stats", statsRoutes);

// Application routes
app.use("/api/applications", applicationRoutes);

// Bookmark routes
app.use("/api/bookmarks", bookmarkRoutes);

// Tutor routes (stats, applicants)
app.use("/api/tutor", tutorRoutes);

// Admin routes (stats, users, tuitions, transactions)
app.use("/api/admin", sensitiveLimit, adminRoutes);

// All payment routes (Stripe + SSLCommerz) share one strict limiter.
app.use("/api/payments", sensitiveLimit);

// Manual bKash Send Money requests + admin approval (shares payment limiter).
app.use("/api/payments/bkash", bkashRoutes);

// SSLCommerz (sandbox by default). Returns 503 until store keys are set.
app.use("/api/payments/ssl", sslRoutes);

// Payment routes (Stripe test checkout and verify)
app.use("/api/payments", paymentRoutes);

// Review routes (student rating and feedback)
app.use("/api/reviews", reviewRoutes);

// 404 handler
app.use((req: Request, res: Response) => {
  res.status(404).json({ message: "Route not found" });
});

// Error handler — details go to logs, never to the browser.
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  console.error("Unhandled server error", {
    path: req.originalUrl,
    message: err.message,
  });
  res.status(500).json({ message: "Something went wrong" });
});

export default app;