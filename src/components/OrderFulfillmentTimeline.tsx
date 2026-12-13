import { useEffect, useState } from "react";
import { CheckCircle2, Circle, Clock, PackageCheck, Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

interface FulfillmentEvent {
  id: string;
  previous_status: string;
  new_status: string;
  note: string | null;
  created_at: string;
}

const STEPS = [
  { key: "accepted", label: "Order accepted", description: "The seller has accepted the order." },
  { key: "preparing", label: "Preparing", description: "The seller is preparing the item." },
  { key: "dispatched", label: "Dispatched", description: "The item has been dispatched." },
  { key: "delivered", label: "Delivered", description: "The seller marked the item as delivered." },
];

const OrderFulfillmentTimeline = ({ orderId, status, orderStatus }: { orderId: string; status?: string | null; orderStatus?: string }) => {
  const [events, setEvents] = useState<FulfillmentEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data, error } = await supabase
        .from("order_fulfillment_events")
        .select("id,previous_status,new_status,note,created_at")
        .eq("order_id", orderId)
        .order("created_at", { ascending: true });
      if (!cancelled) {
        if (!error) setEvents((data || []) as FulfillmentEvent[]);
        setLoading(false);
      }
    };
    load();
    const channel = supabase
      .channel(`order-fulfillment-${orderId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "order_fulfillment_events", filter: `order_id=eq.${orderId}` },
        () => { load(); },
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [orderId]);

  const current = status || "not_started";
  const currentIndex = current === "not_started" ? -1 : STEPS.findIndex((step) => step.key === current);
  const eventByStatus = new Map<string, FulfillmentEvent>(events.map((event): [string, FulfillmentEvent] => [event.new_status, event]));

  return (
    <div className="mt-4 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2 mb-3">
        <p className="text-sm font-semibold">Delivery progress</p>
        <span className="text-xs text-muted-foreground">{orderStatus === "released" ? "Receipt confirmed" : orderStatus === "disputed" ? "Order under dispute" : current === "not_started" ? "Awaiting seller acceptance" : current.replace(/_/g, " ")}</span>
      </div>
      <div className="space-y-3">
        {STEPS.map((step, index) => {
          const event = eventByStatus.get(step.key);
          const complete = index <= currentIndex;
          const Icon = step.key === "dispatched" ? Truck : step.key === "delivered" ? PackageCheck : complete ? CheckCircle2 : Circle;
          return (
            <div key={step.key} className="flex items-start gap-2.5">
              <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${complete ? "text-emerald-600" : "text-muted-foreground"}`} />
              <div className="min-w-0 flex-1">
                <p className={`text-xs font-medium ${complete ? "text-foreground" : "text-muted-foreground"}`}>{step.label}</p>
                <p className="text-[11px] text-muted-foreground">{step.description}</p>
                {event && <p className="text-[10px] text-muted-foreground mt-0.5">{new Date(event.created_at).toLocaleString()}</p>}
                {event?.note && <p className="text-xs text-muted-foreground mt-1">Seller's note: {event.note}</p>}
              </div>
            </div>
          );
        })}
      </div>
      {!loading && events.length === 0 && <p className="text-[11px] text-muted-foreground mt-2">No fulfilment updates have been recorded for this order.</p>}
      {loading && <p className="text-[11px] text-muted-foreground mt-2"><Clock className="inline w-3 h-3 mr-1" />Loading updates…</p>}
    </div>
  );
};

export default OrderFulfillmentTimeline;
