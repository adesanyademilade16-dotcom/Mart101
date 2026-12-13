import { useEffect, useLayoutEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  Trash2, Ban, Flag, ShoppingBag, BadgeCheck, FlagOff,
  ShieldCheck, ShieldOff, Users, FileText, Activity, AlertTriangle, Wallet, ClipboardList,
} from "lucide-react";
import {
  BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";
import AppHeader from "@/components/AppHeader";
import { supabase } from "@/integrations/supabase/client";
import { useAdmin } from "@/hooks/useAdmin";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import ConfirmModal from "@/components/ConfirmModal";
import DisputeThread from "@/components/DisputeThread";
import AdminPayoutManager from "@/components/AdminPayoutManager";
import OrderDeliveryCountdown from "@/components/OrderDeliveryCountdown";
import { fetchStockAvailability } from "@/lib/stockAvailability";
import { sanitizeError } from "@/lib/errors";

/* ───────── Types ───────── */

interface AdminProduct {
  id: string;
  name: string;
  price: number;
  category: string;
  condition: string;
  flagged: boolean;
  payment_type: string;
  delivery_timeframe: string | null;
  stock_quantity?: number | null;
  quantity_sold?: number | null;
  quantity_reserved?: number;
  quantity_available?: number | null;
  image_url: string | null;
  seller_id: string;
  seller_name?: string;
  seller_verified?: boolean;
  seller_suspended?: boolean;
}

interface SellerRow {
  user_id: string;
  full_name: string;
  email: string;
  department: string;
  verified: boolean;
  suspended: boolean;
  created_at: string;
  report_count: number;
  verification_status?: string;
  matric_number?: string | null;
  id_photo_url?: string | null;
  payment_status?: string;
  bank_name?: string | null;
  account_number?: string | null;
  account_name?: string | null;
}

interface ReportRow {
  id: string;
  product_id: string | null;
  reporter_id: string;
  reason: string | null;
  created_at: string;
  status: string;
  report_type: string;
  seller_id: string | null;
  seller_name: string | null;
  item_name: string | null;
  product_name?: string;
}

interface AdminOrder {
  id: string;
  product_id: string | null;
  product_name: string | null;
  product_image_url: string | null;
  buyer_id: string;
  seller_id: string;
  item_amount: number;
  total_paid: number | null;
  seller_payout?: number | null;
  status: string;
  fulfillment_status?: string | null;
  paystack_reference: string | null;
  created_at: string | null;
  paid_at: string | null;
  proof_image_url?: string | null;
  product_snapshot?: {
    name?: string;
    description?: string;
    image_url?: string | null;
    price?: number | null;
    category?: string;
    condition?: string;
    payment_type?: string;
    delivery_timeframe?: string | null;
  } | null;
}

interface ActivityRow {
  id: string;
  action_type: string;
  admin_name: string;
  details: string | null;
  created_at: string;
}

interface AdminDispute {
  id: string;
  order_id: string;
  buyer_id: string;
  seller_id: string;
  product_name: string | null;
  total_paid: number | null;
  reason: string;
  status: "open" | "under_review" | "resolved";
  resolution: string | null;
  created_at: string;
}

type ConfirmAction =
  | { type: "delete"; productId: string; productName: string }
  | { type: "suspend"; sellerId: string; sellerName: string }
  | { type: "unsuspend"; sellerId: string; sellerName: string }
  | { type: "verify"; sellerId: string; sellerName: string; currently: boolean }
  | { type: "unflag"; productId: string; productName: string }
  | { type: "dismiss_report"; reportId: string }
  | { type: "action_report"; reportId: string; productId: string; productName: string; sellerId: string; sellerName: string }
  | { type: "suspend_from_report"; reportId: string; sellerId: string; sellerName: string }
  | { type: "approve_verification"; sellerId: string; sellerName: string }
  | { type: "reject_verification"; sellerId: string; sellerName: string }
  | { type: "approve_payment"; sellerId: string; sellerName: string }
  | { type: "reject_payment"; sellerId: string; sellerName: string };

/* ───────── Constants ───────── */

const ORDERS_PAGE_SIZE = 25;

const CONDITION_COLORS: Record<string, string> = {
  "Brand New": "hsl(142, 71%, 45%)",
  "Used – Like New": "hsl(217, 91%, 60%)",
  "Used – Good": "hsl(38, 92%, 50%)",
  "Used – Fair": "hsl(0, 84%, 60%)",
};


const ACTION_LABELS: Record<string, string> = {
  verify: "Verified seller",
  unverify: "Removed verification",
  suspend: "Suspended seller",
  unsuspend: "Unsuspended seller",
  delete_product: "Deleted product",
  dismiss_report: "Dismissed report",
  approve_verification: "Approved verification",
  reject_verification: "Rejected verification",
  approve_payment: "Approved Mart101 Pay",
  reject_payment: "Rejected Mart101 Pay",
  action_report: "Actioned report",
  unflag: "Unflagged product",
  seller_payout_recorded: "Recorded seller payout",
};

/* ───────── Component ───────── */

const AdminDashboard = () => {
  const navigate = useNavigate();
  const { isAdmin, loading: adminLoading } = useAdmin();
  const { toast } = useToast();

  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [sellers, setSellers] = useState<SellerRow[]>([]);
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [activityLog, setActivityLog] = useState<ActivityRow[]>([]);
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [disputes, setDisputes] = useState<AdminDispute[]>([]);
  const [disputesLoading, setDisputesLoading] = useState(false);
  const [disputeRefreshKey, setDisputeRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [adminName, setAdminName] = useState("Admin");
  const [adminUserId, setAdminUserId] = useState("");
  const [totalUsers, setTotalUsers] = useState(0);
  const [totalOrders, setTotalOrders] = useState(0);
  const [ordersTotalCount, setOrdersTotalCount] = useState(0);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState("All");
  const [orderPage, setOrderPage] = useState(0);
  const [orderRefreshKey, setOrderRefreshKey] = useState(0);
  const [conditionData, setConditionData] = useState<{ name: string; value: number }[]>([]);
  const [paymentFilter, setPaymentFilter] = useState("All");
  const [reportTypeFilter, setReportTypeFilter] = useState("All");

  useLayoutEffect(() => {
    if (!adminLoading && !isAdmin) navigate("/marketplace", { replace: true });
  }, [isAdmin, adminLoading, navigate]);

  const logAction = useCallback(async (actionType: string, details: string, targetUserId?: string, targetProductId?: string) => {
    const entry = {
      action_type: actionType,
      admin_user_id: adminUserId,
      admin_name: adminName,
      details,
      target_user_id: targetUserId || null,
      target_product_id: targetProductId || null,
    };
    await supabase.from("admin_activity_log").insert(entry);
    setActivityLog((prev) => [{ id: crypto.randomUUID(), ...entry, created_at: new Date().toISOString() } as ActivityRow, ...prev]);
  }, [adminUserId, adminName]);

  useEffect(() => {
    if (!isAdmin) return;

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user?.id) {
        setAdminUserId(session.user.id);
        const { data: profile } = await supabase
          .from("profiles")
          .select("full_name")
          .eq("user_id", session.user.id)
          .single();
        setAdminName(profile?.full_name || "Admin");
      }
    });

    const fetchAll = async () => {
      const [
        { data: productsData },
        { data: profilesData, count: usersCount },
        { data: reportsData },
        { data: logData },
        { count: ordersCount },
      ] = await Promise.all([
        supabase.from("products").select("*").order("flagged", { ascending: false }).order("created_at", { ascending: false }),
        supabase.from("profiles").select("*", { count: "exact" }),
        supabase.from("product_reports").select("*").order("created_at", { ascending: false }),
        supabase.from("admin_activity_log").select("*").order("created_at", { ascending: false }).limit(100),
        supabase.from("orders").select("id", { count: "exact", head: true }),
      ]);
      setTotalOrders(ordersCount ?? 0);

      setTotalUsers(usersCount ?? 0);
      setActivityLog((logData || []) as ActivityRow[]);

      const allProfiles = profilesData || [];
      const profileMap = new Map(allProfiles.map((p) => [p.user_id, p]));

      // Products enriched with seller info
      if (productsData) {
        const condMap: Record<string, number> = {};
        productsData.forEach((p) => { condMap[p.condition] = (condMap[p.condition] || 0) + 1; });
        setConditionData(Object.entries(condMap).map(([name, value]) => ({ name, value })));
        let stockMap: Record<string, { quantity_reserved: number; quantity_available: number | null }> = {};
        try { stockMap = await fetchStockAvailability(productsData.map((product) => product.id)); } catch { /* Admin can still inspect product records; checkout remains authoritative. */ }

        setProducts(
          productsData.map((p) => ({
            ...p,
            ...stockMap[p.id],
            seller_name: profileMap.get(p.seller_id)?.full_name || "Unknown",
            seller_verified: profileMap.get(p.seller_id)?.verified ?? false,
            seller_suspended: profileMap.get(p.seller_id)?.suspended ?? false,
          }))
        );
      }

      // Build seller map from products
      const productSellerMap = new Map((productsData || []).map((p) => [p.id, p.seller_id]));

      // Reports count per seller
      const reportCountMap: Record<string, number> = {};
      (reportsData || []).forEach((r: any) => {
        const sellerId = r.seller_id || productSellerMap.get(r.product_id);
        if (sellerId) reportCountMap[sellerId] = (reportCountMap[sellerId] || 0) + 1;
      });

      setSellers(
        allProfiles.map((p) => ({
          user_id: p.user_id,
          full_name: p.full_name,
          email: p.email,
          department: p.department,
          verified: p.verified,
          suspended: p.suspended,
          created_at: p.created_at,
          report_count: reportCountMap[p.user_id] || 0,
          verification_status: p.verification_status,
          matric_number: p.matric_number,
          id_photo_url: p.id_photo_url,
          payment_status: p.payment_status,
          bank_name: p.bank_name,
          account_number: p.account_number,
          account_name: p.account_name,
        }))
      );

      // Reports enriched
      const productNameMap = new Map((productsData || []).map((p) => [p.id, p.name]));
      setReports(
        (reportsData || []).map((r: any) => ({
          ...r,
          status: r.status || "pending",
          report_type: r.report_type || "item",
          product_name: r.item_name || productNameMap.get(r.product_id) || (r.report_type === "seller" ? "—" : "Unknown"),
          seller_name: r.seller_name || profileMap.get(r.seller_id || productSellerMap.get(r.product_id) || "")?.full_name || "Unknown",
          seller_id: r.seller_id || productSellerMap.get(r.product_id) || undefined,
        }))
      );

      setLoading(false);
    };
    fetchAll();
  }, [isAdmin]);

  // Load purchase records independently so the admin can search and page through
  // the full order history instead of being limited to the newest 500 rows.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;

    const loadOrders = async () => {
      setOrdersLoading(true);
      const rawTerm = orderSearch.trim().slice(0, 120);
      // Remove PostgREST filter delimiters before placing user input in an .or() filter.
      const term = rawTerm.replace(/[,%()\\]/g, " ").replace(/\s+/g, " ").trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(term);

      let query = supabase
        .from("orders")
        .select("id,product_id,product_name,product_image_url,buyer_id,seller_id,item_amount,total_paid,seller_payout,status,fulfillment_status,paystack_reference,created_at,paid_at,proof_image_url,product_snapshot", { count: "exact" })
        .order("created_at", { ascending: false });

      if (orderStatusFilter !== "All") query = query.eq("status", orderStatusFilter);
      if (term) {
        if (isUuid) {
          query = query.or(`id.eq.${term},buyer_id.eq.${term},seller_id.eq.${term},product_name.ilike.%${term}%,paystack_reference.ilike.%${term}%`);
        } else {
          query = query.or(`product_name.ilike.%${term}%,paystack_reference.ilike.%${term}%`);
        }
      }

      const from = orderPage * ORDERS_PAGE_SIZE;
      const { data, count, error } = await query.range(from, from + ORDERS_PAGE_SIZE - 1);
      if (cancelled) return;

      if (error) {
        console.error("Admin orders query failed:", error);
        toast({ title: "Could not load purchases", description: sanitizeError(error), variant: "destructive" });
        setOrders([]);
        setOrdersTotalCount(0);
      } else {
        setOrders((data || []) as AdminOrder[]);
        setOrdersTotalCount(count ?? 0);
      }
      setOrdersLoading(false);
    };

    loadOrders();
    return () => { cancelled = true; };
  }, [isAdmin, orderSearch, orderStatusFilter, orderPage, orderRefreshKey, toast]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    const loadDisputes = async () => {
      setDisputesLoading(true);
      const { data, error } = await supabase
        .from("order_disputes")
        .select("*")
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) {
        toast({ title: "Could not load disputes", description: sanitizeError(error), variant: "destructive" });
        setDisputes([]);
      } else {
        setDisputes((data || []) as AdminDispute[]);
      }
      setDisputesLoading(false);
    };
    loadDisputes();
    return () => { cancelled = true; };
  }, [isAdmin, disputeRefreshKey, toast]);

  /* ───────── Actions ───────── */

  const executeConfirm = async () => {
    if (!confirm) return;
    switch (confirm.type) {
      case "delete": {
        const { error } = await supabase.from("products").delete().eq("id", confirm.productId);
        if (!error) {
          setProducts((prev) => prev.filter((p) => p.id !== confirm.productId));
          await logAction("delete_product", `Deleted "${confirm.productName}"`, undefined, confirm.productId);
          toast({ title: "Product deleted" });
        } else {
          toast({ title: "Delete failed", description: sanitizeError(error), variant: "destructive" });
          console.error("delete error:", error);
        }
        break;
      }
      case "suspend": {
        const { error } = await supabase.from("profiles").update({ suspended: true }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, suspended: true } : s));
          setProducts((prev) => prev.map((p) => p.seller_id === confirm.sellerId ? { ...p, seller_suspended: true } : p));
          await logAction("suspend", `Suspended "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Seller suspended" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("suspend error:", error);
        }
        break;
      }
      case "unsuspend": {
        const { error } = await supabase.from("profiles").update({ suspended: false }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, suspended: false } : s));
          setProducts((prev) => prev.map((p) => p.seller_id === confirm.sellerId ? { ...p, seller_suspended: false } : p));
          await logAction("unsuspend", `Unsuspended "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Seller unsuspended" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("unsuspend error:", error);
        }
        break;
      }
      case "verify": {
        const newVal = !confirm.currently;
        const { error } = await supabase.from("profiles").update({ verified: newVal }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, verified: newVal } : s));
          setProducts((prev) => prev.map((p) => p.seller_id === confirm.sellerId ? { ...p, seller_verified: newVal } : p));
          await logAction(newVal ? "verify" : "unverify", `${newVal ? "Verified" : "Unverified"} "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: newVal ? "Seller verified ✓" : "Verification removed" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("verify error:", error);
        }
        break;
      }
      case "unflag": {
        const { error } = await supabase.from("products").update({ flagged: false }).eq("id", confirm.productId);
        if (!error) {
          setProducts((prev) => prev.map((p) => p.id === confirm.productId ? { ...p, flagged: false } : p));
          await logAction("unflag", `Unflagged "${confirm.productName}"`, undefined, confirm.productId);
          toast({ title: "Product unflagged" });
        } else {
          toast({ title: "Unflag failed", description: sanitizeError(error), variant: "destructive" });
          console.error("unflag error:", error);
        }
        break;
      }
      case "dismiss_report": {
        const { error } = await supabase.from("product_reports").update({ status: "dismissed" }).eq("id", confirm.reportId);
        if (!error) {
          setReports((prev) => prev.map((r) => r.id === confirm.reportId ? { ...r, status: "dismissed" } : r));
          await logAction("dismiss_report", `Dismissed report ${confirm.reportId}`);
          toast({ title: "Report dismissed" });
        } else {
          toast({ title: "Dismiss failed", description: sanitizeError(error), variant: "destructive" });
          console.error("dismiss error:", error);
        }
        break;
      }
      case "action_report": {
        const { error: reportError } = await supabase.from("product_reports").update({ status: "actioned" }).eq("id", confirm.reportId);
        const { error: productError } = await supabase.from("products").delete().eq("id", confirm.productId);
        if (!reportError && !productError) {
          setProducts((prev) => prev.filter((p) => p.id !== confirm.productId));
          setReports((prev) => prev.map((r) => r.id === confirm.reportId ? { ...r, status: "actioned" } : r));
          await logAction("action_report", `Deleted "${confirm.productName}" from report, seller: "${confirm.sellerName}"`, confirm.sellerId, confirm.productId);
          toast({ title: "Listing deleted & report actioned" });
        } else {
          toast({ title: "Action failed", description: sanitizeError(reportError || productError), variant: "destructive" });
          console.error("action_report error:", reportError, productError);
        }
        break;
      }
      case "approve_verification": {
        const { error } = await supabase.from("profiles").update({ verified: true, verification_status: "approved" }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, verified: true, verification_status: "approved" } : s));
          await logAction("approve_verification", `Approved verification for "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Seller verified ✓" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("approve_verification error:", error);
        }
        break;
      }
      case "reject_verification": {
        const { error } = await supabase.from("profiles").update({ verification_status: "rejected" }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, verification_status: "rejected" } : s));
          await logAction("reject_verification", `Rejected verification for "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Verification rejected" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("reject_verification error:", error);
        }
        break;
      }
      case "approve_payment": {
        const { error } = await supabase.from("profiles").update({ payment_status: "approved" }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, payment_status: "approved" } : s));
          await logAction("approve_payment", `Approved Mart101 Pay for "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Mart101 Pay approved ✓" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("approve_payment error:", error);
        }
        break;
      }
      case "reject_payment": {
        const { error } = await supabase.from("profiles").update({ payment_status: "rejected" }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, payment_status: "rejected" } : s));
          await logAction("reject_payment", `Rejected Mart101 Pay for "${confirm.sellerName}"`, confirm.sellerId);
          toast({ title: "Mart101 Pay rejected" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("reject_payment error:", error);
        }
        break;
      }
      case "suspend_from_report": {
        const { error } = await supabase.from("profiles").update({ suspended: true }).eq("user_id", confirm.sellerId);
        if (!error) {
          setSellers((prev) => prev.map((s) => s.user_id === confirm.sellerId ? { ...s, suspended: true } : s));
          setProducts((prev) => prev.map((p) => p.seller_id === confirm.sellerId ? { ...p, seller_suspended: true } : p));
          const { error: reportErr } = await supabase.from("product_reports").update({ status: "actioned" }).eq("id", confirm.reportId);
          if (!reportErr) {
            setReports((prev) => prev.map((r) => r.id === confirm.reportId ? { ...r, status: "actioned" } : r));
          } else {
            console.error("suspend_from_report report update error:", reportErr);
          }
          await logAction("suspend", `Suspended "${confirm.sellerName}" from seller report`, confirm.sellerId);
          toast({ title: "Seller suspended & report actioned" });
        } else {
          toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
          console.error("suspend_from_report error:", error);
        }
        break;
      }
    }
    setConfirm(null);
  };

  const getModalProps = () => {
    if (!confirm) return { title: "", description: "", confirmLabel: "", variant: "default" as const };
    switch (confirm.type) {
      case "delete":
        return { title: "Delete Product", description: `Delete "${confirm.productName}"? This cannot be undone.`, confirmLabel: "Delete", variant: "destructive" as const };
      case "suspend":
        return { title: "Suspend Seller", description: `Suspend "${confirm.sellerName}"? They won't be able to log in or upload.`, confirmLabel: "Suspend", variant: "destructive" as const };
      case "unsuspend":
        return { title: "Unsuspend Seller", description: `Restore access for "${confirm.sellerName}"?`, confirmLabel: "Unsuspend", variant: "default" as const };
      case "verify":
        return confirm.currently
          ? { title: "Remove Verification", description: `Remove badge from "${confirm.sellerName}"?`, confirmLabel: "Remove", variant: "default" as const }
          : { title: "Verify Seller", description: `Mark "${confirm.sellerName}" as verified?`, confirmLabel: "Verify", variant: "default" as const };
      case "unflag":
        return { title: "Unflag Product", description: `Restore "${confirm.productName}" to active status?`, confirmLabel: "Unflag", variant: "default" as const };
      case "dismiss_report":
        return { title: "Dismiss Report", description: "Dismiss this report? No action will be taken.", confirmLabel: "Dismiss", variant: "default" as const };
      case "action_report":
        return { title: "Delete Listing", description: `Delete "${confirm.productName}" and mark report as actioned?`, confirmLabel: "Delete Listing", variant: "destructive" as const };
      case "suspend_from_report":
        return { title: "Suspend Seller", description: `Suspend "${confirm.sellerName}" and mark report as actioned?`, confirmLabel: "Suspend", variant: "destructive" as const };
      case "approve_verification":
        return { title: "Approve Verification", description: `Mark "${confirm.sellerName}" as verified? This will also give them the verified badge.`, confirmLabel: "Approve", variant: "default" as const };
      case "reject_verification":
        return { title: "Reject Verification", description: `Reject the verification request from "${confirm.sellerName}"? They can resubmit later.`, confirmLabel: "Reject", variant: "destructive" as const };
      case "approve_payment":
        return { title: "Approve Mart101 Pay", description: `Enable Mart101 Pay for "${confirm.sellerName}"? Buyers will be able to pay for their eligible listings.`, confirmLabel: "Approve", variant: "default" as const };
      case "reject_payment":
        return { title: "Reject Mart101 Pay", description: `Reject the Mart101 Pay request from "${confirm.sellerName}"? They can resubmit later.`, confirmLabel: "Reject", variant: "destructive" as const };
    }
  };

  /* ───────── Render helpers ───────── */

  const sellerStatusBadge = (seller: { verified: boolean; suspended: boolean; report_count?: number }) => {
    if (seller.suspended) return <Badge variant="destructive" className="text-xs">Suspended</Badge>;
    if (seller.verified) return <Badge className="bg-emerald-600 hover:bg-emerald-700 text-xs">Verified</Badge>;
    return <Badge variant="secondary" className="text-xs">Active</Badge>;
  };

  if (adminLoading || loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-secondary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!isAdmin) return null;

  const modalProps = getModalProps();
  const overviewData = [
    { name: "Students", count: totalUsers },
    { name: "Listings", count: products.length },
  ];
  const pendingReports = reports.filter((r) => r.status === "pending");
  const pendingRequests = sellers.filter((s) => s.verification_status === "pending" || s.payment_status === "pending");

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container mx-auto px-4 py-8 max-w-6xl">
        <h1 className="text-3xl font-bold text-foreground mb-1">Welcome {adminName} 💣</h1>
        <p className="text-muted-foreground mb-6">Admin Control Panel</p>

        <Tabs defaultValue="overview" className="space-y-6">
          <TabsList className="grid w-full grid-cols-3 sm:grid-cols-8 h-auto">
            <TabsTrigger value="overview" className="flex items-center gap-1.5 text-xs sm:text-sm py-2">
              <ShoppingBag className="w-4 h-4" /> Overview
            </TabsTrigger>
            <TabsTrigger value="sellers" className="flex items-center gap-1.5 text-xs sm:text-sm py-2">
              <Users className="w-4 h-4" /> Sellers
            </TabsTrigger>
            <TabsTrigger value="requests" className="flex items-center gap-1.5 text-xs sm:text-sm py-2 relative">
              <Wallet className="w-4 h-4" /> Requests
              {pendingRequests.length > 0 && (
                <span className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full w-5 h-5 text-[10px] flex items-center justify-center font-bold">
                  {pendingRequests.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="reports" className="flex items-center gap-1.5 text-xs sm:text-sm py-2 relative">
              <FileText className="w-4 h-4" /> Reports
              {pendingReports.length > 0 && (
                <span className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full w-5 h-5 text-[10px] flex items-center justify-center font-bold">
                  {pendingReports.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="orders" className="flex items-center gap-1.5 text-xs sm:text-sm py-2">
              <ClipboardList className="w-4 h-4" /> Purchases
              {orders.length > 0 && <span className="ml-1 rounded-full bg-secondary text-secondary-foreground px-1.5 text-[10px]">{orders.length > 99 ? "99+" : orders.length}</span>}
            </TabsTrigger>
            <TabsTrigger value="disputes" className="flex items-center gap-1.5 text-xs sm:text-sm py-2 relative">
              <AlertTriangle className="w-4 h-4" /> Disputes
              {disputes.filter((item) => item.status !== "resolved").length > 0 && <span className="ml-1 rounded-full bg-destructive text-destructive-foreground px-1.5 text-[10px]">{disputes.filter((item) => item.status !== "resolved").length}</span>}
            </TabsTrigger>
            <TabsTrigger value="payouts" className="flex items-center gap-1.5 text-xs sm:text-sm py-2">
              <Wallet className="w-4 h-4" /> Payouts
            </TabsTrigger>
            <TabsTrigger value="activity" className="flex items-center gap-1.5 text-xs sm:text-sm py-2">
              <Activity className="w-4 h-4" /> Log
            </TabsTrigger>
          </TabsList>

          {/* ═══ OVERVIEW TAB ═══ */}
          <TabsContent value="overview" className="space-y-6">
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
              <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Registered users</p><p className="text-2xl font-bold mt-1">{totalUsers.toLocaleString()}</p><p className="text-xs text-muted-foreground mt-1">All student accounts</p></CardContent></Card>
              <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Total listings</p><p className="text-2xl font-bold mt-1">{products.length.toLocaleString()}</p><p className="text-xs text-muted-foreground mt-1">Products currently listed</p></CardContent></Card>
              <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">All purchases</p><p className="text-2xl font-bold mt-1">{totalOrders.toLocaleString()}</p><p className="text-xs text-muted-foreground mt-1">Recorded order count</p></CardContent></Card>
              <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Pending reports</p><p className="text-2xl font-bold mt-1">{pendingReports.length.toLocaleString()}</p><p className="text-xs text-muted-foreground mt-1">Require admin review</p></CardContent></Card>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-lg">Users vs Listings</CardTitle></CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={overviewData} barSize={48}>
                      <XAxis dataKey="name" tick={{ fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis allowDecimals={false} tick={{ fill: "hsl(var(--muted-foreground))" }} />
                      <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))" }} />
                      <Bar dataKey="count" radius={[6, 6, 0, 0]}>
                        <Cell fill="hsl(var(--secondary))" />
                        <Cell fill="hsl(var(--primary))" />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-lg">Condition Distribution</CardTitle></CardHeader>
                <CardContent>
                  {conditionData.length === 0 ? (
                    <p className="text-muted-foreground text-center py-16 text-sm">No products yet</p>
                  ) : (
                    <ResponsiveContainer width="100%" height={220}>
                      <PieChart>
                        <Pie data={conditionData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} label={({ name, percent }) => `${name.replace("Used – ", "")} ${(percent * 100).toFixed(0)}%`} labelLine={false}>
                          {conditionData.map((entry) => (
                            <Cell key={entry.name} fill={CONDITION_COLORS[entry.name] || "hsl(var(--muted))"} />
                          ))}
                        </Pie>
                        <Tooltip />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Products table */}
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold text-foreground">All Listings</h3>
              <Select value={paymentFilter} onValueChange={setPaymentFilter}>
                <SelectTrigger className="w-[180px] h-9">
                  <SelectValue placeholder="Payment Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Payment Types</SelectItem>
                  <SelectItem value="Pay on Delivery">Pay on Delivery</SelectItem>
                  <SelectItem value="Pre-order">Pre-order</SelectItem>
                  <SelectItem value="Flexible">Flexible</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(() => {
              const filtered = paymentFilter === "All" ? products : products.filter(p => p.payment_type === paymentFilter);
              return filtered.length === 0 ? (
              <p className="text-center text-muted-foreground py-10">No products found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="py-3 px-2 font-semibold text-foreground">Product</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden sm:table-cell">Seller</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden md:table-cell">Category</th>
                      <th className="py-3 px-2 font-semibold text-foreground">Price</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden lg:table-cell">Stock (sold / left)</th>
                      <th className="py-3 px-2 font-semibold text-foreground text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((product) => (
                      <tr key={product.id} className={`border-b border-border/50 ${product.flagged ? "bg-destructive/10" : ""}`}>
                        <td className="py-3 px-2">
                          <div className="flex items-center gap-2">
                            {product.flagged && <Flag className="w-4 h-4 text-destructive shrink-0" />}
                            <span className="truncate max-w-[150px]">{product.name}</span>
                          </div>
                        </td>
                        <td className="py-3 px-2 hidden sm:table-cell">
                          <span className="text-muted-foreground flex items-center gap-1">
                            {product.seller_name}
                            {product.seller_verified && <BadgeCheck className="w-3.5 h-3.5 text-emerald-500" />}
                            {product.seller_suspended && <Ban className="w-3.5 h-3.5 text-destructive" />}
                          </span>
                        </td>
                        <td className="py-3 px-2 hidden md:table-cell text-muted-foreground">{product.category}</td>
                        <td className="py-3 px-2 font-semibold text-secondary">₦{Number(product.price).toLocaleString()}</td>
                        <td className="py-3 px-2 hidden lg:table-cell text-xs text-muted-foreground">{product.stock_quantity == null ? "Not set" : product.quantity_available === -1 ? "Stock check unavailable" : `${Number(product.quantity_sold || 0)} sold / ${Number(product.quantity_reserved || 0)} reserved / ${product.quantity_available ?? "—"} available`}<br />Delivery: {product.delivery_timeframe || "Not set"}</td>
                        <td className="py-3 px-2">
                          <div className="flex items-center justify-end gap-1">
                            {product.flagged && (
                              <Button variant="ghost" size="icon" onClick={() => setConfirm({ type: "unflag", productId: product.id, productName: product.name })} className="text-emerald-500 hover:text-emerald-600 h-8 w-8" title="Unflag">
                                <FlagOff className="w-4 h-4" />
                              </Button>
                            )}
                            <Button variant="ghost" size="icon" onClick={() => setConfirm({ type: "delete", productId: product.id, productName: product.name })} className="text-destructive hover:text-destructive h-8 w-8" title="Delete">
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            })()}
          </TabsContent>

          {/* ═══ SELLERS TAB ═══ */}
          <TabsContent value="sellers" className="space-y-4">
            <h2 className="text-xl font-bold text-foreground">Manage Sellers</h2>
            {sellers.length === 0 ? (
              <p className="text-center text-muted-foreground py-10">No sellers found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="py-3 px-2 font-semibold text-foreground">Name</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden sm:table-cell">Department</th>
                      <th className="py-3 px-2 font-semibold text-foreground">Status</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden md:table-cell">Reports</th>
                      <th className="py-3 px-2 font-semibold text-foreground text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sellers.map((seller) => (
                      <tr key={seller.user_id} className={`border-b border-border/50 ${seller.suspended ? "bg-destructive/5" : seller.report_count >= 3 ? "bg-amber-500/10" : ""}`}>
                        <td className="py-3 px-2">
                          <div className="flex items-center gap-2">
                            {seller.report_count >= 3 && <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />}
                            <span className="font-medium">{seller.full_name}</span>
                          </div>
                        </td>
                        <td className="py-3 px-2 hidden sm:table-cell text-muted-foreground">{seller.department}</td>
                        <td className="py-3 px-2">{sellerStatusBadge(seller)}</td>
                        <td className="py-3 px-2 hidden md:table-cell">
                          <span className={`font-semibold ${seller.report_count >= 3 ? "text-amber-500" : "text-muted-foreground"}`}>
                            {seller.report_count}
                          </span>
                        </td>
                        <td className="py-3 px-2">
                          <div className="flex items-center justify-end gap-1">
                            {/* Verify / Unverify */}
                            <Button
                              variant="ghost" size="icon"
                              onClick={() => setConfirm({ type: "verify", sellerId: seller.user_id, sellerName: seller.full_name, currently: seller.verified })}
                              className={`h-8 w-8 ${seller.verified ? "text-emerald-500" : "text-muted-foreground hover:text-emerald-500"}`}
                              title={seller.verified ? "Remove verification" : "Verify seller"}
                            >
                              {seller.verified ? <ShieldCheck className="w-4 h-4" /> : <ShieldOff className="w-4 h-4" />}
                            </Button>
                            {/* Suspend / Unsuspend */}
                            {seller.suspended ? (
                              <Button
                                variant="ghost" size="icon"
                                onClick={() => setConfirm({ type: "unsuspend", sellerId: seller.user_id, sellerName: seller.full_name })}
                                className="text-emerald-500 hover:text-emerald-600 h-8 w-8"
                                title="Unsuspend seller"
                              >
                                <ShieldCheck className="w-4 h-4" />
                              </Button>
                            ) : (
                              <Button
                                variant="ghost" size="icon"
                                onClick={() => setConfirm({ type: "suspend", sellerId: seller.user_id, sellerName: seller.full_name })}
                                className="text-destructive hover:text-destructive h-8 w-8"
                                title="Suspend seller"
                              >
                                <Ban className="w-4 h-4" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          {/* ═══ REQUESTS TAB ═══ */}
          <TabsContent value="requests" className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-foreground mb-3">Verification Requests</h2>
              {sellers.filter((s) => s.verification_status === "pending").length === 0 ? (
                <p className="text-muted-foreground text-sm">No pending verification requests.</p>
              ) : (
                <div className="space-y-3">
                  {sellers.filter((s) => s.verification_status === "pending").map((seller) => (
                    <div key={seller.user_id} className="border border-border rounded-xl p-4 flex flex-col sm:flex-row gap-4 sm:items-center justify-between">
                      <div className="flex items-center gap-3">
                        {seller.id_photo_url && (
                          <a href={seller.id_photo_url} target="_blank" rel="noopener noreferrer">
                            <img src={seller.id_photo_url} alt="Student ID" className="w-16 h-16 rounded-lg object-cover border border-border" />
                          </a>
                        )}
                        <div>
                          <p className="font-semibold text-foreground">{seller.full_name}</p>
                          <p className="text-sm text-muted-foreground">Matric: {seller.matric_number || "—"}</p>
                          <p className="text-xs text-muted-foreground">{seller.department}</p>
                        </div>
                      </div>
                      <div className="flex gap-2 self-end sm:self-center">
                        <Button size="sm" variant="outline" className="text-destructive" onClick={() => setConfirm({ type: "reject_verification", sellerId: seller.user_id, sellerName: seller.full_name })}>
                          Reject
                        </Button>
                        <Button size="sm" onClick={() => setConfirm({ type: "approve_verification", sellerId: seller.user_id, sellerName: seller.full_name })}>
                          Approve
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h2 className="text-xl font-bold text-foreground mb-3">Mart101 Pay Requests</h2>
              {sellers.filter((s) => s.payment_status === "pending").length === 0 ? (
                <p className="text-muted-foreground text-sm">No pending payment requests.</p>
              ) : (
                <div className="space-y-3">
                  {sellers.filter((s) => s.payment_status === "pending").map((seller) => (
                    <div key={seller.user_id} className="border border-border rounded-xl p-4 flex flex-col sm:flex-row gap-4 sm:items-center justify-between">
                      <div>
                        <p className="font-semibold text-foreground flex items-center gap-1.5">
                          {seller.full_name}
                          {!seller.verified && (
                            <span className="text-[10px] font-medium bg-amber-500/15 text-amber-600 px-1.5 py-0.5 rounded-full">Not verified</span>
                          )}
                        </p>
                        <p className="text-sm text-muted-foreground">{seller.bank_name} • {seller.account_number}</p>
                        <p className="text-xs text-muted-foreground">{seller.account_name}</p>
                      </div>
                      <div className="flex gap-2 self-end sm:self-center">
                        <Button size="sm" variant="outline" className="text-destructive" onClick={() => setConfirm({ type: "reject_payment", sellerId: seller.user_id, sellerName: seller.full_name })}>
                          Reject
                        </Button>
                        <Button
                          size="sm"
                          disabled={!seller.verified}
                          title={!seller.verified ? "Seller must be verified first" : undefined}
                          onClick={() => setConfirm({ type: "approve_payment", sellerId: seller.user_id, sellerName: seller.full_name })}
                        >
                          Approve
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </TabsContent>

          {/* ═══ REPORTS TAB ═══ */}
          <TabsContent value="reports" className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold text-foreground">Reports ({pendingReports.length} pending)</h2>
              <Select value={reportTypeFilter} onValueChange={setReportTypeFilter}>
                <SelectTrigger className="w-[160px] h-9">
                  <SelectValue placeholder="Report Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Reports</SelectItem>
                  <SelectItem value="item">Item Reports</SelectItem>
                  <SelectItem value="seller">Seller Reports</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(() => {
              const filtered = reportTypeFilter === "All" ? reports : reports.filter(r => r.report_type === reportTypeFilter);
              return filtered.length === 0 ? (
              <p className="text-center text-muted-foreground py-10">No reports found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="py-3 px-2 font-semibold text-foreground">Type</th>
                      <th className="py-3 px-2 font-semibold text-foreground">Item</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden sm:table-cell">Seller</th>
                      <th className="py-3 px-2 font-semibold text-foreground hidden md:table-cell">Reason</th>
                      <th className="py-3 px-2 font-semibold text-foreground">Status</th>
                      <th className="py-3 px-2 font-semibold text-foreground text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((report) => (
                      <tr key={report.id} className={`border-b border-border/50 ${report.status === "pending" ? "" : "opacity-60"}`}>
                        <td className="py-3 px-2">
                          <Badge variant={report.report_type === "seller" ? "secondary" : "outline"} className="text-xs capitalize">
                            {report.report_type}
                          </Badge>
                        </td>
                        <td className="py-3 px-2">
                          <span className="truncate max-w-[120px] block">{report.product_name}</span>
                          <span className="text-xs text-muted-foreground">{new Date(report.created_at).toLocaleDateString()}</span>
                        </td>
                        <td className="py-3 px-2 hidden sm:table-cell text-muted-foreground">{report.seller_name || "—"}</td>
                        <td className="py-3 px-2 hidden md:table-cell text-muted-foreground max-w-[200px] truncate">{report.reason || "No reason given"}</td>
                        <td className="py-3 px-2">
                          {report.status === "pending" && <Badge variant="outline" className="border-amber-500 text-amber-500 text-xs">Pending</Badge>}
                          {report.status === "dismissed" && <Badge variant="secondary" className="text-xs">Dismissed</Badge>}
                          {report.status === "actioned" && <Badge variant="destructive" className="text-xs">Actioned</Badge>}
                        </td>
                        <td className="py-3 px-2">
                          {report.status === "pending" && (
                            <div className="flex items-center justify-end gap-1">
                              <Button variant="ghost" size="sm" onClick={() => setConfirm({ type: "dismiss_report", reportId: report.id })} className="text-muted-foreground h-8 text-xs">
                                Dismiss
                              </Button>
                              {report.report_type === "item" && report.product_id && (
                                <Button variant="ghost" size="sm" onClick={() => setConfirm({
                                  type: "action_report",
                                  reportId: report.id,
                                  productId: report.product_id!,
                                  productName: report.product_name || "Unknown",
                                  sellerId: report.seller_id || "",
                                  sellerName: report.seller_name || "Unknown",
                                })} className="text-destructive h-8 text-xs">
                                  Delete Listing
                                </Button>
                              )}
                              {report.report_type === "seller" && report.seller_id && (
                                <Button variant="ghost" size="sm" onClick={() => setConfirm({
                                  type: "suspend_from_report",
                                  reportId: report.id,
                                  sellerId: report.seller_id!,
                                  sellerName: report.seller_name || "Unknown",
                                })} className="text-destructive h-8 text-xs">
                                  Suspend Seller
                                </Button>
                              )}
                              {report.seller_id && report.report_type === "item" && (
                                <Button variant="ghost" size="sm" onClick={() => setConfirm({ type: "suspend", sellerId: report.seller_id!, sellerName: report.seller_name || "Unknown" })} className="text-orange-500 h-8 text-xs">
                                  Suspend
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            })()}
          </TabsContent>

          {/* ═══ PURCHASE MONITORING TAB ═══ */}
          <TabsContent value="orders" className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-xl font-bold text-foreground">Purchase Monitoring</h2>
                <p className="text-sm text-muted-foreground">Search the complete order history, including purchases whose listings were later edited or deleted.</p>
                <p className="text-xs text-muted-foreground mt-1">{ordersTotalCount.toLocaleString()} matching purchase{ordersTotalCount === 1 ? "" : "s"}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setOrderRefreshKey((value) => value + 1)} disabled={ordersLoading}>
                <Activity className={`w-4 h-4 mr-2 ${ordersLoading ? "animate-pulse" : ""}`} /> Refresh
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_220px] gap-2">
              <input
                value={orderSearch}
                onChange={(event) => { setOrderSearch(event.target.value); setOrderPage(0); }}
                placeholder="Search product name, Paystack reference, or exact order / user ID"
                aria-label="Search purchases"
                className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Select value={orderStatusFilter} onValueChange={(value) => { setOrderStatusFilter(value); setOrderPage(0); }}>
                <SelectTrigger className="h-10"><SelectValue placeholder="Filter by status" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All statuses</SelectItem>
                  <SelectItem value="pending_payment">Pending payment</SelectItem>
                  <SelectItem value="paid_held">Payment held</SelectItem>
                  <SelectItem value="released">Buyer confirmed</SelectItem>
                  <SelectItem value="disputed">Disputed</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  <SelectItem value="abandoned">Abandoned</SelectItem>
                  <SelectItem value="refunded">Refunded</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {ordersLoading ? (
              <div className="py-12 text-center text-sm text-muted-foreground">Loading purchase records…</div>
            ) : orders.length === 0 ? (
              <p className="text-center text-muted-foreground py-10">{orderSearch || orderStatusFilter !== "All" ? "No purchases match your search or filter." : "No purchases found. If you expected orders here, check the orders query and admin RLS access."}</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-border bg-muted/40 text-left">
                    <th className="p-3">Product / Order</th><th className="p-3">Buyer</th><th className="p-3">Seller / Bank details</th><th className="p-3">Amount</th><th className="p-3">Payment / Order status</th><th className="p-3">Fulfilment</th><th className="p-3">Buyer proof</th><th className="p-3">Date</th>
                  </tr></thead>
                  <tbody>
                    {orders.map((order) => {
                      const buyer = sellers.find((person) => person.user_id === order.buyer_id);
                      const seller = sellers.find((person) => person.user_id === order.seller_id);
                      const snapshot = order.product_snapshot;
                      const snapshotName = snapshot?.name || order.product_name || "Deleted / unnamed listing";
                      const snapshotImage = snapshot?.image_url || order.product_image_url;
                      return (
                        <tr key={order.id} className="border-b border-border/60 align-top">
                          <td className="p-3 min-w-52">
                            <div className="flex items-start gap-2">
                              {snapshotImage && <img src={snapshotImage} alt="Purchased product" className="h-12 w-12 rounded-md object-cover border border-border shrink-0" />}
                              <div className="min-w-0"><p className="font-medium">{snapshotName}</p><p className="text-xs text-muted-foreground break-all">Order {order.id}</p><p className="text-xs text-muted-foreground">Product ID: {order.product_id || "Listing removed"}</p></div>
                            </div>
                            {snapshot && <details className="mt-2 text-xs"><summary className="cursor-pointer text-secondary">View purchased item details</summary><div className="mt-2 rounded-md bg-muted/40 p-2 space-y-1"><p><span className="font-medium">Original price:</span> ₦{Number(snapshot.price ?? order.item_amount).toLocaleString()}</p>{snapshot.category && <p><span className="font-medium">Category:</span> {snapshot.category}</p>}{snapshot.condition && <p><span className="font-medium">Condition:</span> {snapshot.condition}</p>}{snapshot.payment_type && <p><span className="font-medium">Payment type:</span> {snapshot.payment_type}</p>}{snapshot.delivery_timeframe && <p><span className="font-medium">Delivery:</span> {snapshot.delivery_timeframe}</p>}{snapshot.description && <p className="pt-1 whitespace-pre-wrap break-words">{snapshot.description}</p>}</div></details>}
                          </td>
                          <td className="p-3 min-w-36"><p>{buyer?.full_name || "Buyer profile unavailable"}</p>{buyer?.email && <p className="text-xs text-muted-foreground break-all">{buyer.email}</p>}<p className="text-xs text-muted-foreground break-all">{order.buyer_id}</p></td>
                          <td className="p-3 min-w-44"><p>{seller?.full_name || "Seller profile unavailable"}</p>{seller?.email && <p className="text-xs text-muted-foreground break-all">{seller.email}</p>}<p className="text-xs text-muted-foreground break-all">{order.seller_id}</p>{seller?.bank_name || seller?.account_number || seller?.account_name ? <div className="mt-2 rounded-md bg-muted/50 p-2 text-xs space-y-0.5"><p className="font-medium">Seller payout destination</p><p>{seller.bank_name || "Bank not provided"}</p><p className="break-all">{seller.account_number || "Account number missing"}</p><p>{seller.account_name || "Account name missing"}</p></div> : <p className="text-xs text-amber-600 mt-1">Bank details not provided</p>}</td>
                          <td className="p-3 whitespace-nowrap"><p>Buyer paid: ₦{Number(order.total_paid ?? order.item_amount).toLocaleString()}</p><p className="text-xs text-muted-foreground">Item: ₦{Number(order.item_amount).toLocaleString()}</p><p className="text-xs font-medium text-secondary mt-1">Seller payout (manual): ₦{Number(order.seller_payout ?? order.item_amount).toLocaleString()}</p></td>
                          <td className="p-3 min-w-36"><Badge variant={order.status === "paid_held" || order.status === "released" ? "default" : order.status === "disputed" ? "destructive" : "secondary"}>{order.status === "released" ? "buyer confirmed · payout due" : order.status.replaceAll("_", " ")}</Badge>{order.paystack_reference && <p className="text-xs text-muted-foreground mt-1 break-all">Ref: {order.paystack_reference}</p>}</td>
                          <td className="p-3 min-w-44"><Badge variant={order.fulfillment_status === "delivered" ? "default" : "secondary"}>{(order.fulfillment_status || "not_started").replaceAll("_", " ")}</Badge><OrderDeliveryCountdown paidAt={order.paid_at} deliveryTimeframe={order.product_snapshot?.delivery_timeframe} fulfillmentStatus={order.fulfillment_status} orderStatus={order.status} compact /></td>
                          <td className="p-3 min-w-28">{order.proof_image_url ? <a href={order.proof_image_url} target="_blank" rel="noreferrer" className="inline-flex flex-col gap-1 text-secondary hover:underline"><img src={order.proof_image_url} alt="Buyer proof of receipt" className="h-16 w-16 rounded-md object-cover border border-border"/><span className="text-xs">View photo</span></a> : <span className="text-xs text-muted-foreground">Not uploaded</span>}</td>
                          <td className="p-3 whitespace-nowrap text-xs">{order.created_at ? new Date(order.created_at).toLocaleString() : "—"}<p className="text-muted-foreground">{order.paid_at ? `Paid ${new Date(order.paid_at).toLocaleString()}` : "Not marked paid"}</p></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">Showing {ordersTotalCount === 0 ? 0 : orderPage * ORDERS_PAGE_SIZE + 1}–{Math.min((orderPage + 1) * ORDERS_PAGE_SIZE, ordersTotalCount)} of {ordersTotalCount.toLocaleString()}</p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={orderPage === 0 || ordersLoading} onClick={() => setOrderPage((page) => Math.max(0, page - 1))}>Previous</Button>
                <span className="text-xs text-muted-foreground">Page {orderPage + 1} of {Math.max(1, Math.ceil(ordersTotalCount / ORDERS_PAGE_SIZE))}</span>
                <Button variant="outline" size="sm" disabled={(orderPage + 1) * ORDERS_PAGE_SIZE >= ordersTotalCount || ordersLoading} onClick={() => setOrderPage((page) => page + 1)}>Next</Button>
              </div>
            </div>
          </TabsContent>

          {/* ═══ DISPUTE MANAGEMENT TAB ═══ */}
          <TabsContent value="disputes" className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-xl font-bold text-foreground">Dispute Management</h2>
                <p className="text-sm text-muted-foreground">Review buyer reports, seller responses and evidence before recording a decision.</p>
                <p className="text-xs text-muted-foreground mt-1">{disputes.filter((item) => item.status !== "resolved").length} unresolved · {disputes.length} total cases</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setDisputeRefreshKey((value) => value + 1)} disabled={disputesLoading}>
                <Activity className={`w-4 h-4 mr-2 ${disputesLoading ? "animate-pulse" : ""}`} /> Refresh disputes
              </Button>
            </div>
            {disputesLoading ? (
              <div className="py-10 text-center text-sm text-muted-foreground">Loading dispute cases…</div>
            ) : disputes.length === 0 ? (
              <div className="rounded-xl border border-border p-8 text-center text-sm text-muted-foreground">No dispute cases have been reported.</div>
            ) : (
              <div className="space-y-4">
                {disputes.map((dispute) => {
                  const buyer = sellers.find((person) => person.user_id === dispute.buyer_id);
                  const seller = sellers.find((person) => person.user_id === dispute.seller_id);
                  return (
                    <Card key={dispute.id}>
                      <CardContent className="p-4 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h3 className="font-semibold">{dispute.product_name || "Purchase dispute"}</h3>
                            <p className="text-xs text-muted-foreground break-all">Order: {dispute.order_id}</p>
                            <p className="text-xs text-muted-foreground mt-1">Buyer: {buyer?.full_name || dispute.buyer_id} · Seller: {seller?.full_name || dispute.seller_id}</p>
                            <p className="text-sm font-medium mt-2">Amount: ₦{Number(dispute.total_paid || 0).toLocaleString()}</p>
                          </div>
                          <Badge variant={dispute.status === "resolved" ? "default" : dispute.status === "under_review" ? "secondary" : "destructive"}>{dispute.status.replaceAll("_", " ")}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">Reported {new Date(dispute.created_at).toLocaleString()}</p>
                        <DisputeThread orderId={dispute.order_id} mode="admin" />
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* ═══ SELLER PAYOUT MANAGEMENT TAB ═══ */}
          <TabsContent value="payouts" className="space-y-4">
            <AdminPayoutManager
              sellers={sellers}
              onPayoutRecorded={async (details, sellerId) => {
                await logAction("seller_payout_recorded", details, sellerId);
              }}
            />
          </TabsContent>

          {/* ═══ ACTIVITY LOG TAB ═══ */}
          <TabsContent value="activity" className="space-y-4">
            <h2 className="text-xl font-bold text-foreground">Activity Log</h2>
            {activityLog.length === 0 ? (
              <p className="text-center text-muted-foreground py-10">No activity recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {activityLog.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-3 p-3 rounded-lg bg-muted/30 border border-border/50">
                    <div className="w-8 h-8 rounded-full bg-secondary/15 flex items-center justify-center shrink-0 mt-0.5">
                      <Activity className="w-4 h-4 text-secondary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground">
                        <span className="font-semibold">{entry.admin_name}</span>{" "}
                        <span className="text-muted-foreground">{ACTION_LABELS[entry.action_type] || entry.action_type}</span>
                      </p>
                      {entry.details && <p className="text-xs text-muted-foreground mt-0.5 truncate">{entry.details}</p>}
                      <p className="text-xs text-muted-foreground/60 mt-1">{new Date(entry.created_at).toLocaleString()}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </main>

      <ConfirmModal
        open={!!confirm}
        onOpenChange={(open) => { if (!open) setConfirm(null); }}
        title={modalProps.title}
        description={modalProps.description}
        confirmLabel={modalProps.confirmLabel}
        variant={modalProps.variant}
        onConfirm={executeConfirm}
      />
    </div>
  );
};

export default AdminDashboard;
