import { Router, Response } from "express";
import type { Document, WithId } from "mongodb";
import {
  bkashPaymentsCollection,
  paymentsCollection,
  usersCollection,
} from "../config/db";
import { verifyToken } from "../middleware/auth";
import { AuthRequest } from "../types";
import { getPlan } from "../config/plans";

const router = Router();

// Shared serializer so ObjectId never leaks into JSON responses.
export function serializeBkashRequest(doc: WithId<Document>) {
  return {
    _id: doc._id.toString(),
    userEmail: String(doc.userEmail || ""),
    userName: String(doc.userName || ""),
    userRole: String(doc.userRole || ""),
    planName: String(doc.planName || ""),
    amount: Number(doc.amount || 0),
    currency: String(doc.currency || "BDT"),
    status: String(doc.status || "pending"),
    transactionId: doc.transactionId ? String(doc.transactionId) : null,
    createdAt: doc.createdAt || new Date(),
    reviewedAt: doc.reviewedAt || null,
    reviewedBy: doc.reviewedBy || null,
  };
}

// POST /api/payments/bkash/request
// Student/tutor confirms they sent money by bKash Send Money. Price always
// comes from the server, never from the browser.
router.post(
  "/request",
  verifyToken,
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      if (user.role !== "student" && user.role !== "tutor") {
        res
          .status(403)
          .json({ message: "Only students and tutors can buy a Pro plan" });
        return;
      }

      if (user.plan === "pro") {
        res.status(400).json({ message: "You are already on the Pro plan" });
        return;
      }

      const plan = getPlan(user.role);
      if (!plan) {
        res.status(403).json({ message: "Invalid account role" });
        return;
      }

      const requests = await bkashPaymentsCollection();

      const existing = await requests.findOne({
        userEmail: user.email,
        status: { $in: ["pending", "approved"] },
      });

      if (existing) {
        res.status(409).json({
          message: "A payment request is already under review",
          request: serializeBkashRequest(existing),
          status: String(existing.status || "pending"),
        });
        return;
      }

      const newRequest = {
        userEmail: user.email,
        userName: user.name,
        userRole: user.role,
        planName: plan.name,
        amount: plan.prices.bdt,
        currency: "BDT",
        method: "bkash-send-money",
        status: "pending",
        createdAt: new Date(),
        reviewedAt: null as Date | null,
        reviewedBy: null as string | null,
      };

      const result = await requests.insertOne(newRequest);
      const saved = await requests.findOne({ _id: result.insertedId });

      res.json({
        message: "Payment request submitted for admin approval",
        status: "pending",
        request: saved ? serializeBkashRequest(saved) : null,
      });
    } catch (error) {
      console.error("bKash request failed", error);
      res.status(500).json({ message: "Could not submit payment request" });
    }
  }
);

// GET /api/payments/bkash/status
router.get(
  "/status",
  verifyToken,
  async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      const requests = await bkashPaymentsCollection();
      const latest = await requests.findOne(
        { userEmail: user.email },
        { sort: { createdAt: -1 } }
      );

      if (!latest) {
        res.json({ status: "none", request: null });
        return;
      }

      res.json({
        status: String(latest.status || "pending"),
        request: serializeBkashRequest(latest),
      });
    } catch (error) {
      console.error("bKash status lookup failed", error);
      res.status(500).json({ message: "Could not load payment status" });
    }
  }
);

// Admin-only helpers live in admin.routes.ts. The atomic status claim happens
// there; this function only writes the ledger entry and activates Pro.
export async function recordBkashApproval(
  request: WithId<Document>,
  transactionId: string
) {
  const payments = await paymentsCollection();
  const users = await usersCollection();

  await payments.insertOne({
    userEmail: String(request.userEmail),
    userName: String(request.userName),
    userRole: String(request.userRole),
    planName: String(request.planName),
    amount: Number(request.amount),
    currency: "BDT",
    transactionId,
    method: "bkash-send-money",
    paymentStatus: "paid",
    paidAt: new Date(),
  });

  await users.updateOne(
    { email: String(request.userEmail) },
    { $set: { plan: "pro", updatedAt: new Date() } }
  );

  return transactionId;
}

export default router;
