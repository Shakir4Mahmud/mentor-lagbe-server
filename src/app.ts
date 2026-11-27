import express, { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import cors from "cors";
import { connectDB } from "./config/db";
import tuitionRoutes from "./routes/tuition.routes";
import statsRoutes from "./routes/stats.routes";
import applicationRoutes from "./routes/application.routes";
import bookmarkRoutes from "./routes/bookmark.routes";
import tutorRoutes from "./routes/tutor.routes";
import adminRoutes from "./routes/admin.routes";
import paymentRoutes from "./routes/payment.routes";
import sslRoutes from "./routes/sslcommerz.routes";
import reviewRoutes from "./routes/review.routes";

const app = express();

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

const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

app.use(
  cors({
    origin: clientUrl,
    credentials: true,
  })
);
app.use(express.json());
// SSLCommerz IPN posts form-encoded data.
app.use(express.urlencoded({ extended: false }));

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
app.use("/api/admin", adminRoutes);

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

// Error handler
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  res.status(500).json({ message: err.message || "Something went wrong" });
});

export default app;