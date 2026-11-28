import { Router, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { usersCollection, paymentsCollection } from "../config/db";
import { verifyToken } from "../middleware/auth";
import { AuthRequest } from "../types";
import { getPlan } from "../config/plans";

const router = Router();

type SslConfig = {
  storeId: string;
  storePassword: string;
  baseUrl: string;
  mode: "sandbox" | "live";
};

class SslError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// Keys na thakle route clearly disable hobe — Stripe flow theke alada.
function getConfig(): SslConfig | null {
  const storeId = String(process.env.SSLCOMMERZ_STORE_ID || "").trim();
  const storePassword = String(process.env.SSLCOMMERZ_STORE_PASSWORD || "").trim();

  if (!storeId || !storePassword) {
    return null;
  }

  const mode =
    String(process.env.SSLCOMMERZ_MODE || "sandbox").toLowerCase() === "live"
      ? "live"
      : "sandbox";

  return {
    storeId,
    storePassword,
    mode,
    baseUrl:
      mode === "live"
        ? "https://securepay.sslcommerz.com"
        : "https://sandbox.sslcommerz.com",
  };
}

function serverBaseUrl(req: Request): string {
  const configured = String(
    process.env.SERVER_URL || process.env.RENDER_EXTERNAL_URL || ""
  ).trim();

  if (configured) {
    return configured.replace(/\/+$/, "");
  }

  return `${req.protocol}://${req.get("host")}`;
}

function asString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return "";
  }
  return String(value);
}

async function validateWithGateway(
  config: SslConfig,
  valId: string
): Promise<Record<string, unknown>> {
  const url = new URL(
    `${config.baseUrl}/validator/api/validationserverAPI.php`
  );
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", config.storeId);
  url.searchParams.set("store_passwd", config.storePassword);
  url.searchParams.set("format", "json");

  const response = await fetch(url.toString());
  return (await response.json()) as Record<string, unknown>;
}

async function finalizePayment(
  config: SslConfig,
  tranId: string,
  valId: string,
  expectedEmail?: string
) {
  const payments = await paymentsCollection();
  const pending = await payments.findOne({ sslcommerzTranId: tranId });

  if (!pending) {
    throw new SslError("Payment record not found");
  }

  if (expectedEmail && pending.userEmail !== expectedEmail) {
    throw new SslError("This payment does not belong to your account", 403);
  }

  // Idempotency: already activated = success, do not charge/activate twice.
  if (pending.paymentStatus === "paid") {
    return pending;
  }

  const validation = await validateWithGateway(config, valId);

  if (asString(validation.status).toUpperCase() !== "VALID") {
    throw new SslError("Gateway could not validate this transaction");
  }

  if (asString(validation.tran_id) !== tranId) {
    throw new SslError("Transaction ID mismatch");
  }

  const gatewayAmount = Number(validation.amount);
  if (!Number.isFinite(gatewayAmount) || gatewayAmount < Number(pending.amount)) {
    throw new SslError("Amount mismatch");
  }

  const gatewayCurrency = asString(validation.currency).toLowerCase();
  if (gatewayCurrency && gatewayCurrency !== "bdt") {
    throw new SslError("Currency mismatch");
  }

  const bankTranId = asString(validation.bank_tran_id);

  const update = await payments.updateOne(
    { sslcommerzTranId: tranId, paymentStatus: "pending" },
    {
      $set: {
        paymentStatus: "paid",
        paidAt: new Date(),
        gateway: "sslcommerz",
        validationId: valId,
        transactionId: bankTranId || pending.transactionId,
        currency: "bdt",
      },
    }
  );

  if (update.matchedCount === 0) {
    const existing = await payments.findOne({ sslcommerzTranId: tranId });
    if (existing && existing.paymentStatus === "paid") {
      return existing;
    }
    throw new SslError("Payment state changed unexpectedly");
  }

  const users = await usersCollection();
  await users.updateOne(
    { email: pending.userEmail },
    { $set: { plan: "pro", updatedAt: new Date() } }
  );

  return payments.findOne({ sslcommerzTranId: tranId });
}

function errorResponse(res: Response, error: unknown) {
  if (error instanceof SslError) {
    res.status(error.status).json({ message: error.message });
    return;
  }

  // Unexpected gateway/network errors must not expose internals to the client.
  console.error("SSLCommerz error", error);
  res.status(500).json({ message: "Could not process the SSLCommerz payment" });
}

// POST /api/payments/ssl/create — shuru kore pending record + gateway URL
router.post(
  "/create",
  verifyToken,
  async (req: AuthRequest, res: Response) => {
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

    const config = getConfig();
    if (!config) {
      res.status(503).json({ message: "SSLCommerz is not configured" });
      return;
    }

    try {
      const plan = getPlan(user.role);
      if (!plan) {
        res.status(403).json({ message: "Invalid account role" });
        return;
      }

      const amount = plan.prices.bdt;
      const tranId = `ML${Date.now()}${randomUUID().slice(0, 8).toUpperCase()}`;
      const clientUrl = String(
        process.env.CLIENT_URL || "http://localhost:3000"
      ).replace(/\/+$/, "");
      const cancelUrl = `${clientUrl}/payment/cancel?gateway=sslcommerz`;

      const payments = await paymentsCollection();
      await payments.createIndex(
        { sslcommerzTranId: 1 },
        {
          unique: true,
          partialFilterExpression: { sslcommerzTranId: { $type: "string" } },
        }
      );

      await payments.insertOne({
        userEmail: user.email,
        userName: user.name,
        userRole: user.role,
        planName: plan.name,
        amount,
        currency: "bdt",
        transactionId: tranId,
        sslcommerzTranId: tranId,
        gateway: "sslcommerz",
        paymentStatus: "pending",
        createdAt: new Date(),
      });

      const form = new URLSearchParams({
        store_id: config.storeId,
        store_passwd: config.storePassword,
        total_amount: amount.toFixed(2),
        currency: "BDT",
        tran_id: tranId,
        success_url: `${clientUrl}/payment/ssl-success`,
        fail_url: cancelUrl,
        cancel_url: cancelUrl,
        ipn_url: `${serverBaseUrl(req)}/api/payments/ssl/ipn`,
        cus_name: user.name || user.email,
        cus_email: user.email,
        cus_add1: "N/A",
        cus_city: "Jamalpur",
        cus_country: "Bangladesh",
        cus_phone: "01747740061",
        shipping_method: "NO",
        product_name: plan.name,
        product_category: "Service",
        product_profile: "general",
        value_a: user.email,
        value_b: user.role,
        value_c: plan.name,
        value_d: tranId,
      });

      const gatewayResponse = await fetch(
        `${config.baseUrl}/gwprocess/v4/api.php`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        }
      );

      const result = (await gatewayResponse.json()) as Record<string, unknown>;
      // SSLCommerz er response field name "GatewayPageURL" (capital G).
      const gatewayUrl = asString(result.GatewayPageURL || result.gatewayPageURL);

      if (asString(result.status).toUpperCase() !== "SUCCESS" || !gatewayUrl) {
        await payments.updateOne(
          { sslcommerzTranId: tranId },
          { $set: { paymentStatus: "failed", failedAt: new Date() } }
        );
        res.status(502).json({
          message:
            asString(result.failedreason) ||
            "SSLCommerz did not return a payment link",
        });
        return;
      }

      // Gateway response-e diya random site-e redirect korte dibo na.
      const gatewayHost = new URL(config.baseUrl).hostname;
      const redirectUrl = new URL(gatewayUrl);
      if (
        redirectUrl.protocol !== "https:" ||
        redirectUrl.hostname !== gatewayHost
      ) {
        throw new SslError("Gateway returned an invalid payment link", 502);
      }

      res.json({ url: gatewayUrl, tranId });
    } catch (error) {
      errorResponse(res, error);
    }
  }
);

// POST /api/payments/ssl/validate — browser success page er por
router.post(
  "/validate",
  verifyToken,
  async (req: AuthRequest, res: Response) => {
    const config = getConfig();
    if (!config) {
      res.status(503).json({ message: "SSLCommerz is not configured" });
      return;
    }

    const tranId = asString(req.body.tranId || req.body.tran_id).trim();
    const valId = asString(req.body.valId || req.body.val_id).trim();

    if (!tranId || !valId) {
      res.status(400).json({ message: "Invalid payment callback" });
      return;
    }

    try {
      const payment = await finalizePayment(
        config,
        tranId,
        valId,
        req.user?.email
      );
      res.json({ message: "Payment verified", payment });
    } catch (error) {
      errorResponse(res, error);
    }
  }
);

// POST /api/payments/ssl/ipn — gateway → server, signature val_id diye verify
router.post("/ipn", async (req: Request, res: Response) => {
  const config = getConfig();
  if (!config) {
    res.status(503).json({ message: "SSLCommerz is not configured" });
    return;
  }

  const tranId = asString(req.body.tran_id || req.body.tranId).trim();
  const valId = asString(req.body.val_id || req.body.valId).trim();

  if (!tranId || !valId) {
    res.status(400).json({ message: "Invalid IPN payload" });
    return;
  }

  try {
    await finalizePayment(config, tranId, valId);
    res.json({ message: "IPN handled" });
  } catch (error) {
    errorResponse(res, error);
  }
});

export default router;
