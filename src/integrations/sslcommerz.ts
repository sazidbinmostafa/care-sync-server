import { env } from "../config/env.ts";
import { AppError } from "../utils/app-error.ts";

export type SslCommerzInitInput = {
  transactionId: string;
  amount: number;
  currency: string;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  ipnUrl: string;
  productName: string;
  productCategory: string;
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  customerAddress?: string;
  customerCity?: string;
  appointmentId: string;
};

export type SslCommerzInitResult = {
  gatewayPageUrl: string;
  sessionKey: string | null;
};

export type SslCommerzValidationResult = {
  valid: boolean;
  status: string;
  transactionId: string;
  valId: string;
  bankTranId: string | null;
  amount: number;
  currency: string;
  storeAmount: number | null;
  cardType: string | null;
  tranDate: string | null;
  errorMessage?: string;
};

function getGatewayBaseUrl(): string {
  return env.sslIsLive
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
}

export function isSslCommerzConfigured(): boolean {
  return Boolean(env.sslStoreId && env.sslStorePassword);
}

/**
 * Initiates a real SSLCommerz checkout session via POST /gwprocess/v4/api.php.
 * Never fabricates a checkout URL when credentials are missing or rejected.
 */
export async function initSslCommerzSession(
  input: SslCommerzInitInput,
): Promise<SslCommerzInitResult> {
  if (!isSslCommerzConfigured()) {
    throw new AppError(
      503,
      "SSLCommerz payment gateway is not configured on this server.",
    );
  }

  const form = new URLSearchParams({
    store_id: env.sslStoreId,
    store_passwd: env.sslStorePassword,
    total_amount: input.amount.toFixed(2),
    currency: input.currency || "BDT",
    tran_id: input.transactionId,
    success_url: input.successUrl,
    fail_url: input.failUrl,
    cancel_url: input.cancelUrl,
    ipn_url: input.ipnUrl,
    shipping_method: "NO",
    product_name: input.productName.slice(0, 100),
    product_category: input.productCategory.slice(0, 50),
    product_profile: "non-physical-goods",
    cus_name: (input.customerName || "CareSync Patient").slice(0, 50),
    cus_email: (input.customerEmail || "patient@caresync.health").slice(0, 50),
    cus_add1: (input.customerAddress || "Dhaka, Bangladesh").slice(0, 50),
    cus_city: (input.customerCity || "Dhaka").slice(0, 50),
    cus_postcode: "1000",
    cus_country: "Bangladesh",
    cus_phone: (input.customerPhone || "01700000000").slice(0, 20),
    value_a: input.appointmentId,
  });

  let response: Response;
  try {
    response = await fetch(`${getGatewayBaseUrl()}/gwprocess/v4/api.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new AppError(
      502,
      "Unable to reach SSLCommerz payment gateway. Please try again shortly.",
      error instanceof Error ? error.message : undefined,
    );
  }

  const payload = (await response.json().catch(() => null)) as {
    status?: string;
    failedreason?: string;
    GatewayPageURL?: string;
    sessionkey?: string;
  } | null;

  if (!response.ok || !payload || payload.status !== "SUCCESS" || !payload.GatewayPageURL) {
    const reason =
      payload?.failedreason?.trim() || "SSLCommerz rejected the payment initiation request.";
    throw new AppError(502, reason);
  }

  return {
    gatewayPageUrl: payload.GatewayPageURL,
    sessionKey: typeof payload.sessionkey === "string" ? payload.sessionkey : null,
  };
}

/**
 * Validates a transaction directly with SSLCommerz's Validation API.
 * Never trust browser redirect parameters alone as proof of payment.
 */
export async function validateSslCommerzTransaction(
  valId: string,
): Promise<SslCommerzValidationResult> {
  if (!isSslCommerzConfigured()) {
    throw new AppError(
      503,
      "SSLCommerz payment gateway is not configured on this server.",
    );
  }

  const trimmedValId = valId.trim();
  if (!trimmedValId) {
    return {
      valid: false,
      status: "INVALID",
      transactionId: "",
      valId: "",
      bankTranId: null,
      amount: 0,
      currency: "BDT",
      storeAmount: null,
      cardType: null,
      tranDate: null,
      errorMessage: "Missing val_id from payment gateway.",
    };
  }

  const url = new URL(`${getGatewayBaseUrl()}/validator/api/validationserverAPI.php`);
  url.searchParams.set("val_id", trimmedValId);
  url.searchParams.set("store_id", env.sslStoreId);
  url.searchParams.set("store_passwd", env.sslStorePassword);
  url.searchParams.set("format", "json");
  url.searchParams.set("v", "1");

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new AppError(
      502,
      "Unable to verify transaction with SSLCommerz right now.",
      error instanceof Error ? error.message : undefined,
    );
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    throw new AppError(502, "SSLCommerz validation API returned an invalid response.");
  }

  const status = String(payload.status ?? "").toUpperCase();
  const amount = Number(payload.amount ?? 0);
  const storeAmountRaw = Number(payload.store_amount ?? NaN);

  return {
    valid: status === "VALID" || status === "VALIDATED",
    status,
    transactionId: String(payload.tran_id ?? ""),
    valId: String(payload.val_id ?? trimmedValId),
    bankTranId: typeof payload.bank_tran_id === "string" ? payload.bank_tran_id : null,
    amount: Number.isFinite(amount) ? amount : 0,
    currency: String(payload.currency ?? "BDT").toUpperCase(),
    storeAmount: Number.isFinite(storeAmountRaw) ? storeAmountRaw : null,
    cardType: typeof payload.card_type === "string" ? payload.card_type : null,
    tranDate: typeof payload.tran_date === "string" ? payload.tran_date : null,
    errorMessage:
      typeof payload.error === "string" && payload.error.trim()
        ? payload.error.trim()
        : undefined,
  };
}
