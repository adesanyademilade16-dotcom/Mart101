/**
 * MART101 delivery estimate shared by the buyer, seller and admin views.
 * Deadlines use Nigeria time (Africa/Lagos) and the immutable purchase snapshot.
 */
export function getExpectedDeliveryAt(paidAt?: string | null, deliveryTimeframe?: string | null): Date | null {
  if (!paidAt || !deliveryTimeframe) return null;
  const paid = new Date(paidAt);
  if (Number.isNaN(paid.getTime())) return null;

  // Nigeria uses UTC+1 year-round. Shift the payment instant to WAT, calculate
  // the end of the advertised delivery window, then convert it back to UTC.
  const paidWat = new Date(paid.getTime() + 60 * 60 * 1000);
  const watMidnight = Date.UTC(paidWat.getUTCFullYear(), paidWat.getUTCMonth(), paidWat.getUTCDate());
  const label = deliveryTimeframe.trim();
  let daysToEnd: number;
  if (label === "Same day") daysToEnd = 1;
  else if (label === "1–3 days" || label === "1-3 days") daysToEnd = 4;
  else if (label === "3–7 days" || label === "3-7 days") daysToEnd = 8;
  else if (label === "1–2 weeks" || label === "1-2 weeks") daysToEnd = 15;
  else return null;

  const endOfWindowWat = watMidnight + daysToEnd * 24 * 60 * 60 * 1000 - 1000;
  return new Date(endOfWindowWat - 60 * 60 * 1000);
}
