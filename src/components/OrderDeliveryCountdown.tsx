import { useEffect, useState } from "react";
import { AlertTriangle, Clock, PackageCheck } from "lucide-react";
import { getExpectedDeliveryAt } from "@/lib/orderDelivery";

interface Props {
  paidAt?: string | null;
  deliveryTimeframe?: string | null;
  fulfillmentStatus?: string | null;
  orderStatus?: string | null;
  compact?: boolean;
}

const OrderDeliveryCountdown = ({ paidAt, deliveryTimeframe, fulfillmentStatus, orderStatus, compact = false }: Props) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const deadline = getExpectedDeliveryAt(paidAt, deliveryTimeframe);
  if (orderStatus === "released") {
    return <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600"><PackageCheck className="h-3.5 w-3.5" /> Delivered and receipt confirmed</p>;
  }
  if (fulfillmentStatus === "delivered") {
    return <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600"><PackageCheck className="h-3.5 w-3.5" /> Seller marked delivered · awaiting buyer confirmation</p>;
  }
  if (orderStatus === "disputed") {
    return <p className="inline-flex items-center gap-1.5 text-xs text-amber-600"><AlertTriangle className="h-3.5 w-3.5" /> Order under dispute · delivery deadline paused for review</p>;
  }
  if (orderStatus !== "paid_held") return null;
  if (!deadline) return <p className="text-xs text-muted-foreground">Delivery estimate: {deliveryTimeframe || "Not available"}</p>;

  const remaining = deadline.getTime() - now;
  const overdue = remaining < 0;
  const absolute = Math.abs(remaining);
  const days = Math.floor(absolute / 86_400_000);
  const hours = Math.floor((absolute % 86_400_000) / 3_600_000);
  const label = overdue
    ? `Overdue by ${days > 0 ? `${days}d ${hours}h` : `${Math.max(1, hours)}h`}`
    : days > 0
      ? `${days} day${days === 1 ? "" : "s"} ${hours}h remaining`
      : `Due in ${Math.max(1, hours)} hour${hours === 1 ? "" : "s"}`;
  const dateLabel = deadline.toLocaleString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <div className={`flex items-start gap-2 rounded-lg ${compact ? "py-1" : "border p-3 mt-3"} ${overdue ? "border-destructive/40 bg-destructive/5" : "border-border bg-muted/20"}`}>
      {overdue ? <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" /> : <Clock className="h-4 w-4 mt-0.5 shrink-0 text-secondary" />}
      <div className="min-w-0">
        <p className={`text-xs font-semibold ${overdue ? "text-destructive" : "text-foreground"}`}>{label}</p>
        <p className="text-[11px] text-muted-foreground">Estimated delivery deadline: {dateLabel} WAT</p>
      </div>
    </div>
  );
};

export default OrderDeliveryCountdown;
