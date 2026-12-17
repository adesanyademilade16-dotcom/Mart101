import type { SupabaseClient } from "@supabase/supabase-js";

// Purchase confirmation emails (buyer + seller), sent through Brevo's
// transactional email API. Server-side only.
//
// Design rules:
//  - This module NEVER throws. Email problems must not affect payments.
//  - Duplicate protection reuses the existing database claim function
//    `claim_order_purchase_email` and table `order_purchase_email_events`.
//  - Emails are only sent for orders the database already shows as paid.

const SITE_URL = "https://mart101.vercel.app";
const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const EMAIL_TIMEOUT_MS = 5000;
// Do not announce very old purchases (for example legacy orders that are
// touched again by a retry). Normal webhook/verify/cron recovery is far sooner.
const MAX_NOTIFICATION_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PAID_STATUSES = ["paid_held", "released", "disputed"];
const EMAIL_PATTERN = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

type RecipientType = "buyer" | "seller";

interface Recipient {
  type: RecipientType;
  email: string;
  name: string;
}

interface Sender {
  name: string;
  email: string;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] || character
  ));
}

function formatNaira(value: unknown): string {
  return `₦${Number(value || 0).toLocaleString("en-NG")}`;
}

function singleLine(value: unknown, max = 120): string {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

// MART101_EMAIL_FROM may be "hello@example.com" or "MART101 <hello@example.com>".
// MART101_EMAIL_FROM_NAME optionally sets the display name separately.
function getSender(): Sender | null {
  const raw = (process.env.MART101_EMAIL_FROM || "").trim();
  if (!raw) return null;
  const angle = raw.match(/^"?([^"<]*?)"?\s*<([^<>\s]+)>$/);
  const email = (angle ? angle[2] : raw).trim();
  if (!EMAIL_PATTERN.test(email)) return null;
  const name = singleLine(process.env.MART101_EMAIL_FROM_NAME || (angle ? angle[1] : "") || "MART101", 70);
  return { name: name || "MART101", email };
}

async function markEvent(
  supabase: SupabaseClient,
  orderId: string,
  type: RecipientType,
  fields: Record<string, unknown>,
) {
  const { error } = await supabase
    .from("order_purchase_email_events")
    .update(fields)
    .eq("order_id", orderId)
    .eq("recipient_type", type);
  if (error) console.error(`[purchase-email] Could not update ${type} email status for order ${orderId}:`, error.message);
}

function buildEmail(order: any, recipient: Recipient, otherName: string) {
  const isBuyer = recipient.type === "buyer";
  const productName = order.product_name || "your purchased item";
  const orderRef = order.paystack_reference || order.id;
  const delivery = order.product_snapshot?.delivery_timeframe || "As agreed with the other party";
  const itemAmount = formatNaira(order.item_amount);
  const totalPaid = formatNaira(order.total_paid || order.item_amount);
  const payout = formatNaira(order.seller_payout || order.item_amount);
  const other = otherName || (isBuyer ? "the seller" : "the buyer");

  const subject = isBuyer
    ? `MART101 purchase confirmed: ${singleLine(productName)}`
    : `You made a sale on MART101: ${singleLine(productName)}`;

  const intro = isBuyer
    ? `Your payment for ${productName} was successful and the purchase is now recorded in MART101.`
    : `Good news: a buyer has paid for ${productName}.`;

  const details: Array<[string, string]> = isBuyer
    ? [
        ["Item", productName],
        ["Seller", other],
        ["Item amount", itemAmount],
        ["Total paid", totalPaid],
        ["Order reference", String(orderRef)],
        ["Seller's delivery estimate", delivery],
      ]
    : [
        ["Item", productName],
        ["Buyer", other],
        ["Item amount", itemAmount],
        ["Your payout after the buyer confirms receipt", payout],
        ["Order reference", String(orderRef)],
        ["Delivery estimate", delivery],
      ];

  const nextSteps = isBuyer
    ? [
        "Contact the seller on MART101 (Messages) or WhatsApp to agree on delivery or collection.",
        "MART101 is not a delivery company. You and the seller arrange delivery or pickup directly.",
        "Your payment stays held by MART101 until you confirm receipt. Only confirm in My Purchases after the item has reached you and you have checked it.",
        "If something is wrong, use Report Issue in My Purchases.",
      ]
    : [
        "Please contact the buyer promptly on MART101 (Messages) or WhatsApp to agree on delivery or collection.",
        "MART101 is not a delivery company and does not collect delivery fees. You and the buyer arrange delivery or pickup directly.",
        "Update the fulfilment status of this order in your seller dashboard as things progress.",
      ];

  const linkLabel = isBuyer ? "View My Purchases" : "Open Seller Dashboard";
  const linkUrl = isBuyer ? `${SITE_URL}/my-purchases` : `${SITE_URL}/dashboard`;
  const greeting = recipient.name ? `Hello ${recipient.name},` : "Hello,";
  const footer = "MART101 connects buyers and sellers. Delivery is arranged directly between them.";

  const htmlContent =
    `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#172033;max-width:600px;margin:auto">` +
    `<p>${escapeHtml(greeting)}</p>` +
    `<p>${escapeHtml(intro)}</p>` +
    `<table style="border-collapse:collapse;width:100%;margin:12px 0">` +
    details.map(([label, value]) =>
      `<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;vertical-align:top">${escapeHtml(label)}</td>` +
      `<td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:bold">${escapeHtml(value)}</td></tr>`).join("") +
    `</table>` +
    `<p><strong>Next steps</strong></p><ul>${nextSteps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ul>` +
    `<p><a href="${linkUrl}" style="display:inline-block;background:#0b2a4a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(linkLabel)}</a></p>` +
    `<p style="color:#64748b;font-size:12px">${escapeHtml(footer)}</p></div>`;

  const textContent = [
    greeting,
    "",
    intro,
    "",
    ...details.map(([label, value]) => `${label}: ${value}`),
    "",
    "Next steps:",
    ...nextSteps.map((step) => `- ${step}`),
    "",
    `${linkLabel}: ${linkUrl}`,
    "",
    footer,
  ].join("\n");

  return { subject, htmlContent, textContent };
}

async function sendViaBrevo(apiKey: string, sender: Sender, recipient: Recipient, content: ReturnType<typeof buildEmail>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS);
  try {
    const response = await fetch(BREVO_ENDPOINT, {
      method: "POST",
      headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender,
        to: [recipient.name ? { email: recipient.email, name: singleLine(recipient.name, 70) } : { email: recipient.email }],
        subject: content.subject,
        htmlContent: content.htmlContent,
        textContent: content.textContent,
        tags: [`mart101-purchase-${recipient.type}`],
      }),
      signal: controller.signal,
    });
    const result: any = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.message || `Brevo returned HTTP ${response.status}`);
  } catch (error: any) {
    if (error?.name === "AbortError") throw new Error(`Brevo request timed out after ${EMAIL_TIMEOUT_MS}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function sendOne(supabase: SupabaseClient, order: any, recipient: Recipient, otherName: string) {
  try {
    const apiKey = process.env.BREVO_API_KEY;
    const sender = getSender();
    // Check configuration BEFORE claiming, so a missing setting does not use
    // up the one-time claim for this order.
    if (!apiKey || !sender) {
      console.warn(`[purchase-email] BREVO_API_KEY or a valid MART101_EMAIL_FROM is not configured; ${recipient.type} email skipped for order ${order.id}`);
      return;
    }
    if (!EMAIL_PATTERN.test(recipient.email)) {
      console.warn(`[purchase-email] Invalid ${recipient.type} email address; skipped for order ${order.id}`);
      return;
    }

    const { data: claimed, error: claimError } = await supabase.rpc("claim_order_purchase_email", {
      p_order_id: order.id,
      p_recipient_type: recipient.type,
      p_recipient_email: recipient.email,
    });
    if (claimError) {
      console.error(`[purchase-email] Could not claim ${recipient.type} email for order ${order.id}:`, claimError.message);
      return;
    }
    if (claimed !== true) return; // already sent or being sent by another request

    try {
      await sendViaBrevo(apiKey, sender, recipient, buildEmail(order, recipient, otherName));
      await markEvent(supabase, order.id, recipient.type, { status: "sent", sent_at: new Date().toISOString(), last_error: null });
    } catch (error: any) {
      const message = String(error?.message || "Email delivery failed").slice(0, 500);
      await markEvent(supabase, order.id, recipient.type, { status: "failed", last_error: message });
      console.error(`[purchase-email] ${recipient.type} email failed for order ${order.id}:`, message);
    }
  } catch (error: any) {
    console.error(`[purchase-email] Unexpected ${recipient.type} email error for order ${order.id}:`, error?.message || "unknown error");
  }
}

async function getAuthEmail(supabase: SupabaseClient, userId: string): Promise<string> {
  try {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    return error ? "" : String(data?.user?.email || "").trim();
  } catch {
    return "";
  }
}

export async function sendPurchaseEmails(supabase: SupabaseClient, orderId: string): Promise<void> {
  try {
    const { data: order, error } = await supabase
      .from("orders")
      .select("id,buyer_id,seller_id,product_name,item_amount,total_paid,seller_payout,paystack_reference,paid_at,product_snapshot,status")
      .eq("id", orderId)
      .maybeSingle();
    if (error || !order || !PAID_STATUSES.includes(order.status)) return;

    if (order.paid_at && Date.now() - new Date(order.paid_at).getTime() > MAX_NOTIFICATION_AGE_MS) return;

    const [{ data: profiles }, buyerEmail, sellerEmail] = await Promise.all([
      supabase.from("profiles").select("user_id,full_name").in("user_id", [order.buyer_id, order.seller_id]),
      getAuthEmail(supabase, order.buyer_id),
      getAuthEmail(supabase, order.seller_id),
    ]);
    const byId = new Map((profiles || []).map((profile: any) => [profile.user_id, profile]));
    const buyerName = String((byId.get(order.buyer_id) as any)?.full_name || "");
    const sellerName = String((byId.get(order.seller_id) as any)?.full_name || "");

    // Sent in parallel so the total wait is bounded by one email timeout.
    await Promise.allSettled([
      sendOne(supabase, order, { type: "buyer", email: buyerEmail, name: buyerName }, sellerName),
      sendOne(supabase, order, { type: "seller", email: sellerEmail, name: sellerName }, buyerName),
    ]);
  } catch (error: any) {
    console.error(`[purchase-email] Notification failed for order ${orderId}:`, error?.message || "unknown error");
  }
}
