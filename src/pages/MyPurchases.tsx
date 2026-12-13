import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Package, Camera, ShieldAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import BrandLogo from "@/components/BrandLogo";
import { useToast } from "@/hooks/use-toast";
import ConfirmModal from "@/components/ConfirmModal";
import DisputeThread from "@/components/DisputeThread";
import OrderFulfillmentTimeline from "@/components/OrderFulfillmentTimeline";
import OrderDeliveryCountdown from "@/components/OrderDeliveryCountdown";

const CLOUDINARY_CLOUD_NAME = "oxt5nzu7";
const CLOUDINARY_UPLOAD_PRESET = "mart101_avatars";
const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

interface OrderRow {
  id: string;
  product_name: string;
  product_image_url: string | null;
  seller_id: string;
  total_paid: number;
  paid_at?: string | null;
  status: string;
  fulfillment_status?: string | null;
  proof_image_url: string | null;
  dispute_reason: string | null;
  seller_name?: string;
  checkoutFailed?: boolean;
  product_snapshot?: { description?: string | null; price?: number | string; category?: string; condition?: string; delivery_timeframe?: string | null; payment_type?: string; defects_description?: string | null } | null;
}

const MyPurchases = () => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [uploadingFor, setUploadingFor] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [disputeId, setDisputeId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState("");
  const [submittingDispute, setSubmittingDispute] = useState(false);

  useEffect(() => {
    const load = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        navigate("/login");
        return;
      }
      const { data } = await supabase
        .from("orders")
        .select("*")
        .eq("buyer_id", session.user.id)
        .order("created_at", { ascending: false });

      if (data && data.length > 0) {
        const sellerIds = [...new Set(data.map((o) => o.seller_id))];
        const { data: sellerArr } = await supabase.rpc("get_seller_public_info", { seller_ids: sellerIds });
        const sellerMap = new Map((sellerArr || []).map((s: any) => [s.user_id, s.full_name]));
        const pendingIds = data.filter((o) => o.status === "pending_payment").map((o) => o.id);
        let failedCheckoutIds: string[] = [];
        if (pendingIds.length > 0) {
          const { data: failedIds, error: failedLookupError } = await supabase.rpc("get_buyer_released_checkout_orders", { p_order_ids: pendingIds });
          if (!failedLookupError && Array.isArray(failedIds)) failedCheckoutIds = failedIds;
        }
        setOrders(data.map((o) => ({
          ...o,
          seller_name: sellerMap.get(o.seller_id) || "Seller",
          checkoutFailed: failedCheckoutIds.includes(o.id),
        })));
      }
      setLoading(false);
    };
    load();
  }, [navigate]);

  const handleProofUpload = async (orderId: string, file: File) => {
    if (!file.type.startsWith("image/")) {
      toast({ title: "Choose an image", description: "Please select an image file.", variant: "destructive" });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast({ title: "Image is too large", description: "Please choose an image smaller than 10 MB.", variant: "destructive" });
      return;
    }

    setUploadingFor(orderId);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
      const res = await fetch(CLOUDINARY_UPLOAD_URL, { method: "POST", body: formData });
      const cloudinaryData = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(cloudinaryData?.error?.message || `Cloudinary upload failed (${res.status}).`);
      }

      const imageUrl = cloudinaryData?.secure_url;
      if (typeof imageUrl !== "string" || !imageUrl.startsWith(`https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/image/upload/`)) {
        throw new Error("Cloudinary did not return a valid image URL.");
      }

      const { error } = await supabase.from("orders").update({ proof_image_url: imageUrl }).eq("id", orderId);
      if (error) {
        throw new Error(`Image uploaded, but MART101 could not save it to this order: ${error.message}`);
      }

      setOrders((prev) => prev.map((o) => o.id === orderId ? { ...o, proof_image_url: imageUrl } : o));
      toast({ title: "Photo added" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "An unexpected error occurred.";
      toast({ title: "Upload failed", description: message, variant: "destructive" });
    } finally {
      setUploadingFor(null);
    }
  };

  const handleConfirmReceived = async (orderId: string) => {
    const order = orders.find((o) => o.id === orderId);
    if (!order?.proof_image_url) {
      toast({ title: "Add a photo first", description: "Upload a photo with the item before confirming.", variant: "destructive" });
      setConfirmingId(null);
      return;
    }
    const { error } = await supabase.from("orders").update({ status: "released" }).eq("id", orderId);
    if (error) {
      toast({ title: "Could not confirm", description: "Please try again.", variant: "destructive" });
      return;
    }
    setOrders((prev) => prev.map((o) => o.id === orderId ? { ...o, status: "released" } : o));
    toast({ title: "Receipt confirmed", description: "MART101 has been notified to arrange the seller's payout manually." });
    setConfirmingId(null);
  };

  const handleSubmitDispute = async () => {
    if (!disputeId) return;
    if (!disputeReason.trim()) {
      toast({ title: "Tell us what went wrong", variant: "destructive" });
      return;
    }
    setSubmittingDispute(true);
    const { error } = await supabase.from("orders").update({ status: "disputed", dispute_reason: disputeReason.trim() }).eq("id", disputeId);
    setSubmittingDispute(false);
    if (error) {
      toast({ title: "Could not submit", description: "Please try again.", variant: "destructive" });
      return;
    }
    setOrders((prev) => prev.map((o) => o.id === disputeId ? { ...o, status: "disputed" } : o));
    toast({ title: "Reported to admin", description: "We'll look into this and get back to you." });
    setDisputeId(null);
    setDisputeReason("");
  };



  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-secondary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="bg-navy sticky top-0 z-50 shadow-lg">
        <div className="container mx-auto px-4 py-4 flex items-center gap-2">
          <Link to="/marketplace" className="flex items-center gap-2">
            <BrandLogo size="md" />
            <span className="font-cursive text-2xl text-gold">MART101</span>
          </Link>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6 max-w-2xl">
        <Link
  to="/marketplace"
  className="inline-flex items-center gap-2 px-4 py-2.5 mb-6
  rounded-lg border border-border bg-card text-foreground
  font-medium shadow-sm hover:bg-muted hover:border-secondary
  transition-all duration-200 w-fit"
>
  <ArrowLeft className="w-4 h-4" />
  Back to Marketplace
</Link>

        <h1 className="text-2xl font-bold text-foreground mb-6">My Purchases</h1>

        {orders.length === 0 ? (
          <p className="text-muted-foreground text-center py-16">You haven't bought anything through Mart101 Pay yet.</p>
        ) : (
          <div className="space-y-4">
            {orders.map((order) => (
              <div key={order.id} className="border border-border rounded-xl p-4">
                <div className="flex gap-3">
                  {order.product_image_url ? (
                    <img src={order.product_image_url} alt={order.product_name} className="w-16 h-16 rounded-lg object-cover" />
                  ) : (
                    <div className="w-16 h-16 rounded-lg bg-muted flex items-center justify-center">
                      <Package className="w-6 h-6 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1">
                    <p className="font-semibold text-foreground">{order.product_name}</p>
                    <p className="text-sm text-muted-foreground">Sold by {order.seller_name}</p>
                    <p className="text-sm font-semibold text-secondary">₦{Number(order.total_paid).toLocaleString()}</p>
                    {order.product_snapshot && (
                      <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                        {order.product_snapshot.price != null && <p>Item price at purchase: ₦{Number(order.product_snapshot.price).toLocaleString()}</p>}
                        {order.product_snapshot.condition && <p>Condition: {order.product_snapshot.condition}</p>}
                        {order.product_snapshot.category && <p>Category: {order.product_snapshot.category}</p>}
                        {order.product_snapshot.delivery_timeframe && <p>Delivery agreed: {order.product_snapshot.delivery_timeframe}</p>}
                        {order.product_snapshot.payment_type && <p>Payment type: {order.product_snapshot.payment_type}</p>}
                        {order.product_snapshot.description && <p className="pt-1">{order.product_snapshot.description}</p>}
                        {order.product_snapshot.defects_description && <p>Disclosed defects: {order.product_snapshot.defects_description}</p>}
                      </div>
                    )}
                  </div>
                  <div>
                    {order.status === "pending_payment" && (order.checkoutFailed ? <span className="text-xs font-medium bg-destructive/10 text-destructive px-2 py-1 rounded-full">Payment failed · You can try again</span> : <span className="text-xs font-medium bg-amber-500/10 text-amber-600 px-2 py-1 rounded-full">Payment awaiting confirmation</span>)}
                    {order.status === "paid_held" && <span className="text-xs font-medium bg-blue-500/10 text-blue-600 px-2 py-1 rounded-full">Delivery in progress</span>}
                    {order.status === "released" && <span className="text-xs font-medium bg-emerald-500/10 text-emerald-600 px-2 py-1 rounded-full">Receipt confirmed · payout pending</span>}
                    {order.status === "disputed" && <span className="text-xs font-medium bg-amber-500/10 text-amber-600 px-2 py-1 rounded-full">Dispute reported</span>}
                    {order.status === "refunded" && <span className="text-xs font-medium bg-muted text-muted-foreground px-2 py-1 rounded-full">Refunded</span>}
                  </div>
                </div>

                {(order.status === "paid_held" || order.status === "released") && (
                  <OrderDeliveryCountdown paidAt={order.paid_at} deliveryTimeframe={order.product_snapshot?.delivery_timeframe} fulfillmentStatus={order.fulfillment_status} orderStatus={order.status} />
                )}

                {(order.status === "paid_held" || order.status === "released") && (
                  <OrderFulfillmentTimeline orderId={order.id} status={order.fulfillment_status} orderStatus={order.status} />
                )}

                {order.status === "paid_held" && (
                  <div className="mt-4 pt-4 border-t border-border space-y-3">
                    <p className="text-xs text-muted-foreground">
                      Your payment remains held by MART101. Confirm only after you have received and thoroughly checked the item. The seller is paid manually by MART101 after your confirmation.
                    </p>
                    <input
                      ref={(el) => (fileInputRefs.current[order.id] = el)}
                      type="file" accept="image/*" className="hidden"
                      onChange={(e) => { const file = e.target.files?.[0]; if (file) handleProofUpload(order.id, file); e.target.value = ""; }}
                    />
                    {order.proof_image_url ? (
                      <img src={order.proof_image_url} alt="Proof of receipt" className="w-20 h-20 rounded-lg object-cover" />
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => fileInputRefs.current[order.id]?.click()} disabled={uploadingFor === order.id}>
                        <Camera className="w-4 h-4 mr-2" />
                        {uploadingFor === order.id ? "Uploading..." : "Add photo with item"}
                      </Button>
                    )}
                    <div className="flex gap-2">
                      <Button size="sm" className="flex-1" onClick={() => setConfirmingId(order.id)}>Confirm Received</Button>
                      <Button size="sm" variant="outline" className="flex-1 text-destructive" onClick={() => setDisputeId(order.id)}>
                        <ShieldAlert className="w-4 h-4 mr-1" /> Report Issue
                      </Button>
                    </div>
                  </div>
                )}

                {order.status === "disputed" && (
                  <>
                    {order.dispute_reason && (
                      <p className="mt-3 text-xs text-muted-foreground border-t border-border pt-3">Your note: "{order.dispute_reason}"</p>
                    )}
                    <DisputeThread orderId={order.id} mode="buyer" />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </main>

      <ConfirmModal
        open={!!confirmingId}
        onOpenChange={(open) => { if (!open) setConfirmingId(null); }}
        title="Confirm you received this item"
        description="Your confirmation tells MART101 that you have received and checked the item. MART101 will then arrange the seller's payout manually. Only confirm when you are satisfied."
        confirmLabel="Yes, I received it"
        onConfirm={() => confirmingId && handleConfirmReceived(confirmingId)}
      />

      {disputeId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-sm">
            <h3 className="font-semibold text-foreground mb-2">What went wrong?</h3>
            <Textarea value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} placeholder="e.g. Item wasn't as described, seller never showed up..." className="mb-4" />
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => { setDisputeId(null); setDisputeReason(""); }}>Cancel</Button>
              <Button className="flex-1" onClick={handleSubmitDispute} disabled={submittingDispute}>{submittingDispute ? "Submitting..." : "Submit"}</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MyPurchases;
