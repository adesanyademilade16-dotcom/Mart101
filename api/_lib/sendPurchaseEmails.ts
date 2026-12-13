import type { SupabaseClient } from "@supabase/supabase-js";

const SITE_URL = "https://mart101.vercel.app";

type RecipientType = "buyer" | "seller";

async function sendOne(
  supabase: SupabaseClient,
  order: any,
  recipient: { type: RecipientType; email: string; name: string },
  otherName: string,
) {
  const { data: claimed, error: claimError } = await supabase.rpc("claim_order_purchase_email", {
    p_order_id: order.id,
    p_recipient_type: recipient.type,
    p_recipient_email: recipient.email,
  });
  if (claimError) throw claimError;
  if (claimed !== true) return;

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MART101_EMAIL_FROM;
  if (!apiKey || !from) {
    await supabase.from("order_purchase_email_events").update({ status: "failed", last_error: "RESEND_API_KEY or MART101_EMAIL_FROM is not configured" }).eq("order_id", order.id).eq("recipient_type", recipient.type);
    console.warn(`[purchase-email] Email configuration missing; ${recipient.type} email skipped for order ${order.id}`);
    return;
  }

  const isBuyer = recipient.type === "buyer";
  const productName = order.product_name || "your purchased item";
  const amount = Number(order.item_amount || 0).toLocaleString("en-NG");
  const totalPaid = Number(order.total_paid || order.item_amount || 0).toLocaleString("en-NG");
  const orderRef = order.paystack_reference || order.id;
  const delivery = order.product_snapshot?.delivery_timeframe || "As agreed with the seller";
  const subject = isBuyer ? `MART101 purchase confirmed: ${productName}` : `You made a sale on MART101: ${productName}`;
  const greeting = recipient.name ? `Hello ${escapeHtml(recipient.name)},` : "Hello,";
  const body = isBuyer
    ? `<p>Your protected payment for <strong>${escapeHtml(productName)}</strong> has been confirmed.</p><p><strong>Seller:</strong> ${escapeHtml(otherName || "MART101 seller")}<br><strong>Item amount:</strong> ₦${amount}<br><strong>Total charged through MART101 Pay:</strong> ₦${totalPaid}<br><strong>Order reference:</strong> ${escapeHtml(orderRef)}<br><strong>Seller's delivery estimate:</strong> ${escapeHtml(delivery)}</p><p>Your item payment is being held by MART101. Please confirm receipt only after the item has arrived and you have checked it.</p><p><a href="${SITE_URL}/my-purchases">View My Purchases</a></p>`
    : `<p>You have a new protected sale for <strong>${escapeHtml(productName)}</strong>.</p><p><strong>Buyer:</strong> ${escapeHtml(otherName || "MART101 buyer")}<br><strong>Item amount:</strong> ₦${amount}<br><strong>Expected seller payout after buyer confirmation:</strong> ₦${Number(order.seller_payout || order.item_amount || 0).toLocaleString("en-NG")}<br><strong>Order reference:</strong> ${escapeHtml(orderRef)}<br><strong>Delivery estimate:</strong> ${escapeHtml(delivery)}</p><p>Please contact the buyer to agree on delivery arrangements. MART101 does not collect delivery fees or arrange couriers. Update the order fulfilment stages in your seller dashboard.</p><p><a href="${SITE_URL}/dashboard">Open Seller Dashboard</a></p>`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [recipient.email], subject, html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#172033;max-width:600px;margin:auto"><p>${greeting}</p>${body}<p style="color:#64748b;font-size:12px">MART101 connects buyers and sellers. Delivery arrangements are made directly between them.</p></div>` }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.message || `Resend returned ${response.status}`);
    await supabase.from("order_purchase_email_events").update({ status: "sent", sent_at: new Date().toISOString(), last_error: null }).eq("order_id", order.id).eq("recipient_type", recipient.type);
  } catch (error: any) {
    const message = String(error?.message || "Email delivery failed").slice(0, 500);
    await supabase.from("order_purchase_email_events").update({ status: "failed", last_error: message }).eq("order_id", order.id).eq("recipient_type", recipient.type);
    console.error(`[purchase-email] ${recipient.type} email failed for order ${order.id}:`, message);
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] || character));
}

export async function sendPurchaseEmails(supabase: SupabaseClient, orderId: string) {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id,buyer_id,seller_id,product_name,item_amount,total_paid,seller_payout,paystack_reference,paid_at,product_snapshot,status")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !order || !["paid_held", "released", "disputed"].includes(order.status)) return;

  const { data: profiles } = await supabase
    .from("profiles")
    .select("user_id,full_name,email")
    .in("user_id", [order.buyer_id, order.seller_id]);
  const byId = new Map((profiles || []).map((profile: any) => [profile.user_id, profile]));
  const buyer = byId.get(order.buyer_id) as any;
  const seller = byId.get(order.seller_id) as any;
  if (buyer?.email) await sendOne(supabase, order, { type: "buyer", email: buyer.email, name: buyer.full_name || "" }, seller?.full_name || "the seller");
  if (seller?.email) await sendOne(supabase, order, { type: "seller", email: seller.email, name: seller.full_name || "" }, buyer?.full_name || "the buyer");
}
