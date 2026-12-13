import { useEffect, useState, useRef, useCallback } from "react";
import { useNavigate, Link } from "react-router-dom";
import { ShoppingBag, Plus, Trash2, Upload, AlertTriangle, CalendarDays, Package, ShieldCheck, BadgeCheck, Clock, Pencil } from "lucide-react";
import AppHeader from "@/components/AppHeader";
import ConfirmModal from "@/components/ConfirmModal";
import DisputeThread from "@/components/DisputeThread";
import SellerPayoutPanel from "@/components/SellerPayoutPanel";
import ConditionBadge from "@/components/ConditionBadge";
import VerifiedBadge from "@/components/VerifiedBadge";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { CATEGORIES } from "@/lib/categories";
import { PRODUCT_CONDITIONS, isUsedCondition } from "@/lib/conditions";
import { sanitizeError } from "@/lib/errors";
import OrderDeliveryCountdown from "@/components/OrderDeliveryCountdown";

interface Product {
  id: string;
  name: string;
  price: number;
  description: string | null;
  image_url: string | null;
  category: string;
  condition: string;
  payment_type?: string;
  flagged?: boolean;
  delivery_timeframe?: string | null;
  stock_quantity?: number | null;
  quantity_sold?: number | null;
  defects_description?: string | null;
  extra_image_urls?: string[] | null;
}

const MAX_PRICE = 1000000;

const isHeicFile = (file: File): boolean => {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  return (
    type === "image/heic" ||
    type === "image/heif" ||
    name.endsWith(".heic") ||
    name.endsWith(".heif")
  );
};

// iPhones default to HEIC photos, which browsers can't display and which
// aren't in our allowed upload list. Convert them to JPEG in the browser
// first so sellers on any device can upload, and buyers on any device can
// actually see the image.
const convertHeicIfNeeded = async (file: File): Promise<File> => {
  if (!isHeicFile(file)) return file;

  const heic2any = (await import("heic2any")).default;
  const convertedBlob = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.85 });
  const blob = Array.isArray(convertedBlob) ? convertedBlob[0] : convertedBlob;
  const newName = file.name.replace(/\.(heic|heif)$/i, ".jpg");
  return new File([blob], newName, { type: "image/jpeg" });
};

const Dashboard = () => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const extraFilesInputRef = useRef<HTMLInputElement>(null);

  const [user, setUser] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [sellerOrders, setSellerOrders] = useState<Array<{ id: string; product_name: string; status: string; total_paid: number; buyer_id: string; product_id: string | null; paid_at: string | null; product_snapshot?: { delivery_timeframe?: string | null } | null; buyer_name?: string; fulfillment_status?: string | null }>>([]);
  const [updatingFulfillmentId, setUpdatingFulfillmentId] = useState<string | null>(null);
  const [sellerDisputes, setSellerDisputes] = useState<Array<{ id: string; order_id: string; product_name: string | null; total_paid: number | null; reason: string; status: string }>>([]);

  const [newProduct, setNewProduct] = useState({ name: "", price: "", description: "", category: "", condition: "", defectsDescription: "", paymentType: "", deliveryTimeframe: "", stockQuantity: "1" });
  const [stockDrafts, setStockDrafts] = useState<Record<string, string>>({});
  const [deliveryDrafts, setDeliveryDrafts] = useState<Record<string, string>>({});
  const [savingStockId, setSavingStockId] = useState<string | null>(null);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editDraft, setEditDraft] = useState({ name: "", price: "", description: "", category: "", condition: "", defectsDescription: "", paymentType: "", deliveryTimeframe: "" });
  const [editImageFile, setEditImageFile] = useState<File | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [extraFiles, setExtraFiles] = useState<File[]>([]);
  const [extraPreviews, setExtraPreviews] = useState<string[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [convertingImage, setConvertingImage] = useState(false);

  const updateSellerFulfillment = async (orderId: string, nextStatus: string) => {
    setUpdatingFulfillmentId(orderId);
    const { error } = await supabase.rpc("seller_update_order_fulfillment", {
      _order_id: orderId,
      _new_status: nextStatus,
      _note: null,
    });
    setUpdatingFulfillmentId(null);
    if (error) {
      toast({ title: "Could not update order", description: error.message, variant: "destructive" });
      return;
    }
    setSellerOrders((current) => current.map((order) => order.id === orderId ? { ...order, fulfillment_status: nextStatus } : order));
    const labels: Record<string, string> = { accepted: "accepted", preparing: "marked as preparing", dispatched: "marked as dispatched", delivered: "marked as delivered" };
    toast({ title: "Order updated", description: `The order has been ${labels[nextStatus] || "updated"}. The buyer has been notified.` });
  };

  const isUsed = isUsedCondition(newProduct.condition);
  const totalImages = (selectedFile ? 1 : 0) + extraFiles.length;

  useEffect(() => {
    const checkAuth = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        navigate("/login");
        return;
      }
      setUser(session.user);

      const { data: profileData } = await supabase
        .from("profiles")
        .select("*")
        .eq("user_id", session.user.id)
        .single();
      setProfile(profileData);

      const { data: ordersData } = await supabase
        .from("orders")
        .select("id, product_name, product_id, buyer_id, status, total_paid, paid_at, product_snapshot, fulfillment_status")
        .eq("seller_id", session.user.id)
        .in("status", ["paid_held", "released", "disputed"])
        .order("created_at", { ascending: false })
        .limit(10);

      if (ordersData) {
        const buyerIds = [...new Set(ordersData.map((order) => order.buyer_id))];
        const { data: buyerProfiles } = buyerIds.length
          ? await supabase.rpc("get_seller_public_info", { seller_ids: buyerIds })
          : { data: [] };
        const buyerNames = new Map<string, string>((buyerProfiles || []).map((buyer: any) => [String(buyer.user_id), String(buyer.full_name || "")]));
        setSellerOrders(ordersData.map((order) => ({
          ...order,
          buyer_name: buyerNames.get(order.buyer_id) || "MART101 buyer",
        })));
      }

      const { data: disputeData, error: disputeLoadError } = await supabase
        .from("order_disputes")
        .select("id, order_id, product_name, total_paid, reason, status")
        .eq("seller_id", session.user.id)
        .order("created_at", { ascending: false });
      if (!disputeLoadError && disputeData) setSellerDisputes(disputeData);

      // OAuth users (e.g. Google) won't have WhatsApp/department/level yet — send them to onboarding.
      if (
        profileData &&
        (!profileData.whatsapp_number || !profileData.department || !profileData.level)
      ) {
        navigate("/complete-profile");
        return;
      }

      const { data: productsData } = await supabase
        .from("products")
        .select("*")
        .eq("seller_id", session.user.id)
        .order("created_at", { ascending: false });
      setProducts(productsData || []);
      setLoading(false);
    };
    checkAuth();
  }, [navigate]);

  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const MAX_FILE_SIZE_MB = 5;
  const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

  const validateImageFile = (file: File): string | null => {
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      return 'Only JPEG, PNG, WebP, and GIF images are allowed.';
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      return `File must be under ${MAX_FILE_SIZE_MB}MB.`;
    }
    return null;
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImageError(null);
    let processedFile = file;

    if (isHeicFile(file)) {
      setConvertingImage(true);
      try {
        processedFile = await convertHeicIfNeeded(file);
      } catch {
        setImageError("Couldn't process this iPhone photo. Please try a different image.");
        setConvertingImage(false);
        return;
      }
      setConvertingImage(false);
    }

    const error = validateImageFile(processedFile);
    if (error) {
      setImageError(error);
      return;
    }
    setSelectedFile(processedFile);
    setPreviewUrl(URL.createObjectURL(processedFile));
    setImageError(null);
  };

  const handleExtraFilesSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setImageError(null);
    setConvertingImage(true);
    let processedFiles: File[];
    try {
      processedFiles = await Promise.all(files.map((f) => convertHeicIfNeeded(f)));
    } catch {
      setImageError("Couldn't process one of these photos. Please try different images.");
      setConvertingImage(false);
      return;
    }
    setConvertingImage(false);

    const invalidFile = processedFiles.find((f) => validateImageFile(f) !== null);
    if (invalidFile) {
      setImageError(validateImageFile(invalidFile)!);
      return;
    }
    const maxExtra = isUsed ? 3 : 4; // used: 4 total (1 main + 3 extra), new: 5 total
    const combined = [...extraFiles, ...processedFiles].slice(0, maxExtra);
    setExtraFiles(combined);
    setExtraPreviews(combined.map((f) => URL.createObjectURL(f)));
    setImageError(null);
  };

  const removeExtraImage = (index: number) => {
    setExtraFiles((prev) => prev.filter((_, i) => i !== index));
    setExtraPreviews((prev) => prev.filter((_, i) => i !== index));
  };

  const minImages = 1;
  const maxImages = isUsed ? 4 : 5;
  const isFormValid =
    selectedFile !== null &&
    newProduct.name.trim() !== "" &&
    newProduct.price !== "" &&
    newProduct.category !== "" &&
    newProduct.condition !== "" &&
    newProduct.paymentType !== "" &&
    newProduct.deliveryTimeframe !== "" &&
    Number.isInteger(Number(newProduct.stockQuantity)) && Number(newProduct.stockQuantity) >= 1 &&
    newProduct.description.trim().length >= 10 &&
    totalImages >= minImages;

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    let hasError = false;
    if (!selectedFile) {
      setImageError("Please upload at least one product image before submitting.");
      hasError = true;
    }
    if (totalImages < 1) {
      setImageError("Please upload at least one product image.");
      hasError = true;
    }
    if (!newProduct.deliveryTimeframe) {
      toast({ title: "Delivery timeframe required", description: "Choose an expected delivery timeframe for this listing.", variant: "destructive" });
      hasError = true;
    }
    if (!Number.isInteger(Number(newProduct.stockQuantity)) || Number(newProduct.stockQuantity) < 1 || Number(newProduct.stockQuantity) > 10000) {
      toast({ title: "Invalid stock quantity", description: "Enter a whole number between 1 and 10,000.", variant: "destructive" });
      hasError = true;
    }
    if (newProduct.description.trim().length < 10) {
      setDescriptionError("Please add a proper product description.");
      hasError = true;
    }
    if (newProduct.description.trim().length > 2000) {
      setDescriptionError("Description must be under 2,000 characters.");
      hasError = true;
    }
    if (hasError) return;

    const price = parseFloat(newProduct.price);
    if (price > MAX_PRICE) {
      toast({ title: "Price too high", description: `Maximum listing price is ₦${MAX_PRICE.toLocaleString()}.`, variant: "destructive" });
      return;
    }

    if (profile?.suspended) {
      toast({ title: "Account suspended", description: "You are not allowed to upload products.", variant: "destructive" });
      return;
    }

    setUploading(true);

    // Upload main image.
    // We read the file into an ArrayBuffer before uploading (instead of
    // passing the raw File/Blob straight to Supabase) because Safari/WebKit's
    // fetch implementation is known to fail — with a bare "Load failed"
    // error — on streaming File/Blob request bodies. An ArrayBuffer body
    // sidesteps that entirely and works identically on every browser.
    let imageUrl: string | null = null;
    if (selectedFile) {
      const fileExt = selectedFile.name.split(".").pop();
      const filePath = `${user.id}/${Date.now()}.${fileExt}`;
      let fileBuffer: ArrayBuffer;
      try {
        fileBuffer = await selectedFile.arrayBuffer();
      } catch {
        toast({ title: "Upload failed", description: "Couldn't read the image file. Please try again.", variant: "destructive" });
        setUploading(false);
        return;
      }
      const { error: uploadError } = await supabase.storage
        .from("product-images")
        .upload(filePath, fileBuffer, { contentType: selectedFile.type });
      if (uploadError) {
        toast({ title: "Upload failed", description: sanitizeError(uploadError), variant: "destructive" });
        setUploading(false);
        return;
      }
      const { data: urlData } = supabase.storage.from("product-images").getPublicUrl(filePath);
      imageUrl = urlData.publicUrl;
    }

    // Upload extra images — same ArrayBuffer approach, for the same reason.
    const extraUrls: string[] = [];
    for (const file of extraFiles) {
      const fileExt = file.name.split(".").pop();
      const filePath = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${fileExt}`;
      try {
        const buffer = await file.arrayBuffer();
        const { error: uploadError } = await supabase.storage
          .from("product-images")
          .upload(filePath, buffer, { contentType: file.type });
        if (uploadError) continue;
        const { data: urlData } = supabase.storage.from("product-images").getPublicUrl(filePath);
        extraUrls.push(urlData.publicUrl);
      } catch {
        continue;
      }
    }

    const { data, error } = await supabase
      .from("products")
      .insert({
        seller_id: user.id,
        name: newProduct.name,
        price,
        description: newProduct.description,
        image_url: imageUrl,
        category: newProduct.category,
        condition: newProduct.condition,
        defects_description: isUsed ? newProduct.defectsDescription || null : null,
        extra_image_urls: extraUrls.length > 0 ? extraUrls : null,
        payment_type: newProduct.paymentType,
        delivery_timeframe: newProduct.deliveryTimeframe.trim(),
        stock_quantity: Number(newProduct.stockQuantity),
        quantity_sold: 0,
      })
      .select()
      .single();

    setUploading(false);

    if (error) {
      toast({ title: "Error", description: sanitizeError(error), variant: "destructive" });
    } else {
      setProducts([data, ...products]);
      setNewProduct({ name: "", price: "", description: "", category: "", condition: "", defectsDescription: "", paymentType: "", deliveryTimeframe: "", stockQuantity: "1" });
      setSelectedFile(null);
      setPreviewUrl(null);
      setExtraFiles([]);
      setExtraPreviews([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (extraFilesInputRef.current) extraFilesInputRef.current.value = "";
      toast({ title: "Product added!" });
    }
  };

  // Form dirty detection for beforeunload
  const isFormDirty = newProduct.name.trim() !== "" || newProduct.price !== "" || newProduct.description.trim() !== "" || selectedFile !== null;

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isFormDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isFormDirty]);

  const openProductEditor = (product: Product) => {
    setEditingProduct(product);
    setEditDraft({
      name: product.name || "",
      price: String(product.price ?? ""),
      description: product.description || "",
      category: product.category || "",
      condition: product.condition || "Brand New",
      defectsDescription: product.defects_description || "",
      paymentType: product.payment_type || "Pay on Delivery",
      deliveryTimeframe: product.delivery_timeframe || "Same day",
    });
    setEditImageFile(null);
  };

  const saveProductEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct || !user) return;
    const price = Number(editDraft.price);
    if (editDraft.name.trim().length < 2 || editDraft.name.trim().length > 100 || editDraft.description.trim().length < 10 || editDraft.description.trim().length > 2000 || !Number.isFinite(price) || price <= 0 || price > MAX_PRICE) {
      toast({ title: "Check your listing details", description: "Name must be 2–100 characters, description 10–2,000 characters, and price must be between ₦1 and ₦1,000,000.", variant: "destructive" });
      return;
    }
    setSavingEdit(true);
    let imageUrl = editingProduct.image_url;
    if (editImageFile) {
      const ext = editImageFile.name.split(".").pop() || "jpg";
      const path = `${user.id}/${Date.now()}-edit.${ext}`;
      const buffer = await editImageFile.arrayBuffer();
      const { error: uploadError } = await supabase.storage.from("product-images").upload(path, buffer, { contentType: editImageFile.type });
      if (uploadError) {
        setSavingEdit(false);
        toast({ title: "Image upload failed", description: sanitizeError(uploadError), variant: "destructive" });
        return;
      }
      imageUrl = supabase.storage.from("product-images").getPublicUrl(path).data.publicUrl;
    }
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      setSavingEdit(false);
      toast({ title: "Session expired", description: "Please sign in again.", variant: "destructive" });
      return;
    }
    try {
      const response = await fetch("/api/products/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          product_id: editingProduct.id,
          name: editDraft.name.trim(),
          price,
          description: editDraft.description.trim(),
          category: editDraft.category,
          condition: editDraft.condition,
          defects_description: editDraft.defectsDescription,
          payment_type: editDraft.paymentType,
          delivery_timeframe: editDraft.deliveryTimeframe,
          image_url: imageUrl,
          extra_image_urls: editingProduct.extra_image_urls || [],
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update listing.");
      setProducts((current) => current.map((item) => item.id === editingProduct.id ? result.product : item));
      setEditingProduct(null);
      setEditImageFile(null);
      toast({ title: "Listing updated", description: "New buyers will see these details. Existing purchases keep their original terms." });
    } catch (error: any) {
      toast({ title: "Could not update listing", description: error?.message || "Please try again.", variant: "destructive" });
    } finally {
      setSavingEdit(false);
    }
  };

  const saveStockQuantity = async (product: Product) => {
    const raw = stockDrafts[product.id] ?? String(product.stock_quantity ?? "");
    const quantity = Number(raw);
    if (!Number.isInteger(quantity) || quantity < Number(product.quantity_sold || 0) || quantity > 10000) {
      toast({ title: "Invalid stock quantity", description: `Enter a whole number at least equal to quantity sold (${Number(product.quantity_sold || 0)}).`, variant: "destructive" });
      return;
    }
    setSavingStockId(product.id);
    const deliveryTimeframe = deliveryDrafts[product.id] ?? product.delivery_timeframe ?? "";
    if (!deliveryTimeframe) {
      toast({ title: "Delivery timeframe required", description: "Select the expected delivery time for this listing.", variant: "destructive" });
      setSavingStockId(null);
      return;
    }
    const { data, error } = await supabase.from("products").update({ stock_quantity: quantity, delivery_timeframe: deliveryTimeframe }).eq("id", product.id).eq("seller_id", user.id).select("id,stock_quantity,quantity_sold,delivery_timeframe").single();
    setSavingStockId(null);
    if (error) { toast({ title: "Could not update stock", description: sanitizeError(error), variant: "destructive" }); return; }
    setProducts((current) => current.map((item) => item.id === product.id ? { ...item, ...data } : item));
    setStockDrafts((current) => { const next = { ...current }; delete next[product.id]; return next; });
    setDeliveryDrafts((current) => { const next = { ...current }; delete next[product.id]; return next; });
    toast({ title: "Listing details updated" });
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const { error } = await supabase.from("products").delete().eq("id", deleteTarget.id);
    if (!error) {
      setProducts(products.filter((p) => p.id !== deleteTarget.id));
      toast({ title: "Product deleted" });
    }
    setDeleteTarget(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-navy flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-secondary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const joinDate = profile?.created_at
    ? new Date(profile.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long" })
    : null;

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container mx-auto px-4 py-8 max-w-4xl">
        <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
          <h1 className="text-3xl font-bold text-foreground">Dashboard</h1>
          <Link
  to="/edit-profile"
  className="inline-flex items-center gap-2 px-3 py-2
  rounded-lg bg-secondary text-secondary-foreground
  text-sm font-semibold shadow-sm hover:opacity-90
  transition-all duration-200 whitespace-nowrap"
>
  <Pencil className="w-4 h-4" />
  Edit Profile
</Link>
        </div>

        {/* Profile Card */}
        <div className="glass-card p-6 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            {profile?.avatar_url ? (
              <img src={profile.avatar_url} alt={profile.full_name} className="w-16 h-16 rounded-full object-cover shrink-0 border border-border" />
            ) : (
              <div className="w-16 h-16 rounded-full bg-secondary/20 flex items-center justify-center text-secondary text-2xl font-bold shrink-0">
                {profile?.full_name?.charAt(0).toUpperCase() || "?"}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-xl font-bold text-foreground">{profile?.full_name || "Seller"}</h2>
                {profile?.verified && <VerifiedBadge />}
              </div>
              <p className="text-muted-foreground text-sm">
                {profile?.department}{profile?.level ? ` · Level ${profile.level}` : ""}
              </p>
              <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground flex-wrap">
                {joinDate && (
                  <span className="flex items-center gap-1">
                    <CalendarDays className="w-3.5 h-3.5" /> Joined {joinDate}
                  </span>
                )}
                <span className="flex items-center gap-1">
                  <Package className="w-3.5 h-3.5" /> {products.length} listing{products.length !== 1 ? "s" : ""}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Verification status */}
        <div className="glass-card p-5 mb-6 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <BadgeCheck className="w-6 h-6 text-secondary shrink-0" />
            <div>
              <p className="font-semibold text-foreground">Account Verification</p>
              <p className="text-sm text-muted-foreground">
                {profile?.verified
                  ? "You're verified."
                  : profile?.verification_status === "pending"
                  ? "Your request is under review."
                  : profile?.verification_status === "rejected"
                  ? "Last request wasn't approved — resubmit below."
                  : "Required before Mart101 Pay can be enabled."}
              </p>
            </div>
          </div>
          <Link to="/verify-account">
            <Button variant={profile?.verified ? "outline" : "secondary"} size="sm">
              {profile?.verified ? "View" : "Verify"}
            </Button>
          </Link>
        </div>

        {/* Mart101 Pay status */}
        <div className="glass-card p-5 mb-6 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <ShieldCheck className="w-6 h-6 text-secondary shrink-0" />
            <div>
              <p className="font-semibold text-foreground">Mart101 Pay</p>
              <p className="text-sm text-muted-foreground">
                {profile?.payment_status === "approved"
                  ? "Enabled — buyers can pay for your eligible listings securely."
                  : profile?.payment_status === "pending"
                  ? "Your request is under review."
                  : profile?.payment_status === "rejected"
                  ? "Last request wasn't approved — update your details to try again."
                  : "Let buyers pay securely through Mart101 instead of only WhatsApp."}
              </p>
            </div>
          </div>
          <Link to="/enable-payments">
            <Button variant={profile?.payment_status === "approved" ? "outline" : "secondary"} size="sm">
              {profile?.payment_status === "approved" ? "Manage" : "Upgrade"}
            </Button>
          </Link>
        </div>

        <SellerPayoutPanel />

        {/* Orders on your listings */}
        {sellerOrders.length > 0 && (
          <div className="glass-card p-5 mb-6">
            <h3 className="font-semibold text-foreground mb-3 flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-secondary" /> Orders on Your Listings
            </h3>
            <div className="space-y-3">
              {sellerOrders.map((order) => (
                <div key={order.id} className="border-t border-border/50 pt-3 first:border-t-0 first:pt-0">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground text-sm truncate">{order.product_name}</p>
                      <p className="text-xs text-muted-foreground">Buyer: <span className="font-medium text-foreground">{order.buyer_name || "MART101 buyer"}</span></p>
                      <p className="text-[10px] text-muted-foreground break-all">Order: {order.id}</p>
                      <p className="text-xs text-muted-foreground">
                        {order.status === "paid_held"
                          ? "Payment is held by MART101 while you fulfil this order"
                          : order.status === "released"
                          ? "Buyer confirmed — awaiting manual seller payout"
                          : order.status === "disputed"
                          ? "Buyer reported an issue — respond in the dispute below"
                          : "Payment pending"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {order.status === "paid_held" && <Clock className="w-4 h-4 text-blue-500" />}
                      <span className={`text-xs font-medium px-2 py-1 rounded-full ${
                        order.status === "released" ? "bg-emerald-500/10 text-emerald-600" :
                        order.status === "disputed" ? "bg-amber-500/10 text-amber-600" :
                        "bg-blue-500/10 text-blue-600"
                      }`}>
                        ₦{Number(order.total_paid).toLocaleString()}
                      </span>
                    </div>
                  </div>
                  <OrderDeliveryCountdown paidAt={order.paid_at} deliveryTimeframe={order.product_snapshot?.delivery_timeframe} fulfillmentStatus={order.fulfillment_status} orderStatus={order.status} compact />
                  {order.status === "paid_held" && order.fulfillment_status !== "delivered" && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-muted-foreground">Fulfilment: {(order.fulfillment_status || "not_started").replaceAll("_", " ")}</p>
                      <Button
                        size="sm"
                        className="h-8 text-xs"
                        disabled={updatingFulfillmentId === order.id}
                        onClick={() => { const next = ({ not_started: "accepted", accepted: "preparing", preparing: "dispatched", dispatched: "delivered" } as Record<string, string>)[order.fulfillment_status || "not_started"]; if (next) updateSellerFulfillment(order.id, next); }}
                      >
                        {updatingFulfillmentId === order.id ? "Updating…" : ({ not_started: "Accept order", accepted: "Mark preparing", preparing: "Mark dispatched", dispatched: "Mark delivered" } as Record<string, string>)[order.fulfillment_status || "not_started"]}
                      </Button>
                    </div>
                  )}
                  {order.status === "paid_held" && order.fulfillment_status === "delivered" && (
                    <p className="mt-3 text-xs font-medium text-emerald-600">Marked delivered · waiting for buyer to confirm receipt</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {sellerDisputes.length > 0 && (
          <div className="glass-card p-5 mb-6">
            <h3 className="font-semibold text-foreground mb-2 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-500" /> Dispute Cases
            </h3>
            <p className="text-xs text-muted-foreground mb-4">Respond to the buyer's report and provide any evidence. Funds remain held while the case is unresolved.</p>
            <div className="space-y-4">
              {sellerDisputes.map((dispute) => (
                <div key={dispute.id} className="border-t border-border/50 pt-3 first:border-t-0 first:pt-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-sm">{dispute.product_name || "Purchase dispute"}</p>
                      <p className="text-xs text-muted-foreground break-all">Order: {dispute.order_id}</p>
                      <p className="text-xs text-muted-foreground mt-1">Amount: ₦{Number(dispute.total_paid || 0).toLocaleString()}</p>
                    </div>
                    <span className={`rounded-full px-2 py-1 text-[11px] font-medium ${dispute.status === "resolved" ? "bg-emerald-500/10 text-emerald-600" : dispute.status === "under_review" ? "bg-blue-500/10 text-blue-600" : "bg-amber-500/10 text-amber-600"}`}>{dispute.status.replaceAll("_", " ")}</span>
                  </div>
                  <DisputeThread orderId={dispute.order_id} mode="seller" />
                </div>
              ))}
            </div>
          </div>
        )}

        {profile?.suspended && (
          <div className="bg-destructive/10 border border-destructive/30 rounded-xl p-4 mb-6 flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-destructive shrink-0" />
            <p className="text-destructive font-medium text-sm">Your account has been suspended. You cannot upload new products.</p>
          </div>
        )}

        {/* Add product form */}
        <div className="glass-card p-6 mb-8">
          <h2 className="text-xl font-semibold text-foreground mb-2 flex items-center gap-2">
            <Plus className="w-5 h-5 text-secondary" /> Add New Product
          </h2>
          <p className="text-sm text-muted-foreground mb-4 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-secondary shrink-0 mt-0.5" />
            MART101 is strictly for student-related items within campus. Irrelevant listings may be removed.
          </p>
          <form onSubmit={handleAddProduct} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="productName">Product Name</Label>
                <Input id="productName" required value={newProduct.name} onChange={(e) => setNewProduct({ ...newProduct, name: e.target.value })} placeholder="HP probook 11 G2" />
              </div>
              <div>
                <Label htmlFor="productPrice">Price (₦) — Max ₦{MAX_PRICE.toLocaleString()}</Label>
                <Input id="productPrice" type="number" min="0" max={MAX_PRICE} step="0.01" required value={newProduct.price} onChange={(e) => setNewProduct({ ...newProduct, price: e.target.value })} placeholder="12000" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="productCategory">Category <span className="text-destructive">*</span></Label>
                <Select required value={newProduct.category} onValueChange={(val) => setNewProduct({ ...newProduct, category: val })}>
                  <SelectTrigger><SelectValue placeholder="Select a category" /></SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="productCondition">Condition <span className="text-destructive">*</span></Label>
                <Select required value={newProduct.condition} onValueChange={(val) => setNewProduct({ ...newProduct, condition: val })}>
                  <SelectTrigger><SelectValue placeholder="Select condition" /></SelectTrigger>
                  <SelectContent>
                    {PRODUCT_CONDITIONS.map((c) => (
                      <SelectItem key={c} value={c}>{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="paymentType">Payment Type <span className="text-destructive">*</span></Label>
                <Select required value={newProduct.paymentType} onValueChange={(val) => setNewProduct({ ...newProduct, paymentType: val })}>
                  <SelectTrigger><SelectValue placeholder="Select payment type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Pay on Delivery">Pay on Delivery</SelectItem>
                    <SelectItem value="Pre-order">Pre-order</SelectItem>
                    <SelectItem value="Flexible">Flexible</SelectItem>
                  </SelectContent>
                </Select>
                {newProduct.paymentType === "Pre-order" && (
                  <p className="text-xs text-amber-400 mt-1.5 flex items-start gap-1">
                    <span>🕳</span> Only use pre-order if you are trustworthy. Failure to deliver after payment may lead to account suspension.
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="deliveryTimeframe">Expected Delivery Time <span className="text-destructive">*</span></Label>
                <Select required value={newProduct.deliveryTimeframe} onValueChange={(val) => setNewProduct({ ...newProduct, deliveryTimeframe: val })}>
                  <SelectTrigger><SelectValue placeholder="Select timeframe" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Same day">Same day</SelectItem>
                    <SelectItem value="1–3 days">1–3 days</SelectItem>
                    <SelectItem value="3–7 days">3–7 days</SelectItem>
                    <SelectItem value="1–2 weeks">1–2 weeks</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1.5">MART101 Pay is available only when delivery is expected within 3 days. Longer delivery times remain visible as regular listings but Pay Now will be disabled.</p>
              </div>
              <div>
                <Label htmlFor="stockQuantity">Available Quantity <span className="text-destructive">*</span></Label>
                <Input id="stockQuantity" type="number" min="1" max="10000" step="1" required value={newProduct.stockQuantity} onChange={(e) => setNewProduct({ ...newProduct, stockQuantity: e.target.value })} placeholder="e.g. 5" />
                <p className="text-xs text-muted-foreground mt-1.5">Enter how many units you currently have. MART101 tracks sold and remaining quantities.</p>
              </div>
            </div>

            <div>
              <Label htmlFor="productDescription">Product Description (min 10 characters)</Label>
              <Textarea id="productDescription" required value={newProduct.description} onChange={(e) => { setNewProduct({ ...newProduct, description: e.target.value }); if (e.target.value.trim().length >= 10) setDescriptionError(null); }} placeholder={"HP ProBook 11 G2 x360 EE\nIntel Core m3 – 7th Gen\n128GB SSD | 4GB RAM\nTouchscreen"} className={`min-h-[120px] ${descriptionError ? "border-destructive ring-destructive" : ""}`} />
              {descriptionError && <p className="text-sm text-destructive mt-1">{descriptionError}</p>}
            </div>

            {/* Defects field for used items */}
            {isUsed && (
              <div>
                <Label htmlFor="defectsDescription">Describe any defects or issues (optional but recommended)</Label>
                <Textarea
                  id="defectsDescription"
                  value={newProduct.defectsDescription}
                  onChange={(e) => setNewProduct({ ...newProduct, defectsDescription: e.target.value })}
                  placeholder="e.g. Minor scratch on the back cover, battery holds 4hrs..."
                  className="min-h-[80px]"
                />
              </div>
            )}

            {/* Main image */}
            <div>
              <Label>Product Image <span className="text-destructive">*</span></Label>
              {isUsed && (
                <p className="text-xs text-amber-400 mb-2">📸 Upload clear real pictures of the actual item. Max 4 images for used items.</p>
              )}
              <div onClick={() => !convertingImage && fileInputRef.current?.click()} className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer hover:border-secondary transition-colors ${imageError ? "border-destructive" : "border-border"}`}>
                {convertingImage ? (
                  <div className="flex flex-col items-center text-muted-foreground">
                    <div className="w-6 h-6 border-2 border-secondary border-t-transparent rounded-full animate-spin mb-2" />
                    <span>Processing image...</span>
                  </div>
                ) : previewUrl ? (
                  <img src={previewUrl} alt="Preview" className="w-32 h-32 object-cover rounded-lg mx-auto" />
                ) : (
                  <div className="flex flex-col items-center text-muted-foreground">
                    <Upload className="w-8 h-8 mb-2" />
                    <span>Click to upload main image</span>
                  </div>
                )}
                <input ref={fileInputRef} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={handleFileSelect} />
              </div>
              {imageError && <p className="text-sm text-destructive mt-1">{imageError}</p>}
            </div>

            {/* Extra images */}
            {selectedFile && (
              <div>
                <Label>Additional Images {isUsed && <span className="text-destructive">*</span>}</Label>
                <div className="flex flex-wrap gap-3 mt-2">
                  {extraPreviews.map((url, i) => (
                    <div key={i} className="relative w-20 h-20">
                      <img src={url} alt={`Extra ${i + 1}`} className="w-full h-full object-cover rounded-lg border border-border" />
                      <button type="button" onClick={() => removeExtraImage(i)} className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-destructive text-destructive-foreground rounded-full flex items-center justify-center text-xs">×</button>
                    </div>
                  ))}
                  {extraFiles.length < (isUsed ? 3 : 4) && (
                    <div onClick={() => !convertingImage && extraFilesInputRef.current?.click()} className="w-20 h-20 border-2 border-dashed border-border rounded-lg flex items-center justify-center cursor-pointer hover:border-secondary transition-colors">
                      {convertingImage ? (
                        <div className="w-4 h-4 border-2 border-secondary border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Plus className="w-5 h-5 text-muted-foreground" />
                      )}
                    </div>
                  )}
                </div>
                <input ref={extraFilesInputRef} type="file" accept="image/*,.heic,.heif" multiple className="hidden" onChange={handleExtraFilesSelect} />
                <p className="text-xs text-muted-foreground mt-1">{totalImages} of {isUsed ? "4 max" : "5 max"} images</p>
              </div>
            )}

            <Button
              type="submit"
              variant="secondary"
              className="font-semibold"
              disabled={uploading || convertingImage || profile?.suspended || !isFormValid}
            >
              {uploading
                ? "Uploading..."
                : convertingImage
                  ? "Processing image..."
                  : profile?.suspended
                    ? "Account suspended"
                    : !selectedFile
                      ? "Add an image"
                      : !newProduct.name.trim()
                        ? "Enter product name"
                        : !newProduct.price
                          ? "Enter price"
                          : !newProduct.category
                            ? "Select category"
                            : !newProduct.condition
                              ? "Select condition"
                              : !newProduct.paymentType
                                ? "Select payment type"
                                : newProduct.description.trim().length < 10
                                  ? "Add a longer description"
                                  : "Add Product"}
            </Button>
          </form>
        </div>

        {/* My Products */}
        <h2 className="text-xl font-semibold text-foreground mb-4">My Products</h2>
        {products.length === 0 ? (
          <p className="text-muted-foreground text-center py-10">You haven't listed any products yet.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
            {products.map((product) => (
              <div key={product.id} className="glass-card overflow-hidden">
                <div className="aspect-square bg-muted">
                  {product.image_url ? (
                    <img src={product.image_url} alt={product.name} className="w-full h-full object-cover" loading="lazy" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <ShoppingBag className="w-10 h-10 text-muted-foreground" />
                    </div>
                  )}
                </div>
                <div className="p-4">
                  <div className="flex items-center justify-between">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold text-foreground truncate">{product.name}</h3>
                      <p className="text-secondary font-bold">₦{Number(product.price).toLocaleString()}</p>
                    </div>
                    <Button variant="ghost" size="icon" onClick={() => openProductEditor(product)} className="shrink-0" aria-label={`Edit ${product.name}`}>
                      <Pencil className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => setDeleteTarget({ id: product.id, name: product.name })} className="text-destructive hover:text-destructive shrink-0">
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                  <ConditionBadge condition={product.condition || "Brand New"} className="mt-2" />
                  <div className="mt-3 space-y-1.5">
                    {profile?.suspended ? (
                      <p className="text-[11px] font-medium text-destructive">● MART101 Pay disabled — account restricted</p>
                    ) : profile?.payment_status !== "approved" ? (
                      <p className="text-[11px] font-medium text-amber-600">● MART101 Pay disabled — seller approval required</p>
                    ) : product.flagged ? (
                      <p className="text-[11px] font-medium text-amber-600">● MART101 Pay disabled — listing under review</p>
                    ) : product.payment_type === "Pre-order" ? (
                      <p className="text-[11px] font-medium text-amber-600">● Pay Now unavailable — pre-order listing</p>
                    ) : !product.delivery_timeframe ? (
                      <p className="text-[11px] font-medium text-amber-600">● Pay Now disabled — delivery timeframe missing</p>
                    ) : !["Same day", "1–3 days"].includes(product.delivery_timeframe) ? (
                      <p className="text-[11px] font-medium text-amber-600">● Pay Now disabled — delivery exceeds 3 days ({product.delivery_timeframe})</p>
                    ) : product.stock_quantity == null ? (
                      <p className="text-[11px] font-medium text-amber-600">● Pay Now disabled — set your stock quantity</p>
                    ) : Number(product.stock_quantity) <= Number(product.quantity_sold || 0) ? (
                      <p className="text-[11px] font-medium text-destructive">● Sold out — Pay Now disabled</p>
                    ) : (
                      <p className="text-[11px] font-medium text-emerald-600">● Pay Now eligible — delivery within 3 days</p>
                    )}
                    <p className="text-[10px] text-muted-foreground">{product.payment_type || "Payment type not set"} · Delivery: {product.delivery_timeframe || "Not set"}</p>
                    <div className="rounded-lg bg-muted/40 p-2 mt-2 space-y-1">
                      <p className="text-xs">Sold: <strong>{Number(product.quantity_sold || 0)}</strong> · Remaining: <strong>{product.stock_quantity == null ? "Not set" : Math.max(0, Number(product.stock_quantity) - Number(product.quantity_sold || 0))}</strong></p>
                      <div className="flex gap-2 items-center">
                        <Input aria-label={`Stock quantity for ${product.name}`} type="number" min={Number(product.quantity_sold || 0)} max="10000" step="1" className="h-8 text-xs" value={stockDrafts[product.id] ?? (product.stock_quantity == null ? "" : String(product.stock_quantity))} onChange={(e) => setStockDrafts((current) => ({ ...current, [product.id]: e.target.value }))} placeholder="Set total stock" />
                        <Select value={deliveryDrafts[product.id] ?? product.delivery_timeframe ?? ""} onValueChange={(value) => setDeliveryDrafts((current) => ({ ...current, [product.id]: value }))}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Delivery time" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Same day">Same day</SelectItem>
                            <SelectItem value="1–3 days">1–3 days</SelectItem>
                            <SelectItem value="3–7 days">3–7 days</SelectItem>
                            <SelectItem value="1–2 weeks">1–2 weeks</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Button type="button" size="sm" variant="outline" className="h-8 w-full text-xs" disabled={savingStockId === product.id || ((stockDrafts[product.id] ?? String(product.stock_quantity ?? "")) === String(product.stock_quantity ?? "") && (deliveryDrafts[product.id] ?? product.delivery_timeframe ?? "") === (product.delivery_timeframe ?? ""))} onClick={() => saveStockQuantity(product)}>{savingStockId === product.id ? "Saving…" : "Save stock & delivery"}</Button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {editingProduct && (
        <div className="fixed inset-0 z-[100] bg-black/70 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="edit-product-title">
          <form onSubmit={saveProductEdit} className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl bg-background border border-border shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 id="edit-product-title" className="text-lg font-bold">Edit Product</h2>
                <p className="text-xs text-muted-foreground">Updates apply to future buyers only.</p>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditingProduct(null)}>Close</Button>
            </div>
            <div className="rounded-lg border border-secondary/30 bg-secondary/5 p-3 text-xs text-muted-foreground">Existing orders keep their original product details, price and delivery terms. Editing this listing will not rewrite a buyer’s purchase.</div>
            <div className="space-y-1"><Label>Product name</Label><Input required maxLength={100} value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} /></div>
            <div className="space-y-1"><Label>Price (₦)</Label><Input required type="number" min="1" max={MAX_PRICE} value={editDraft.price} onChange={(e) => setEditDraft({ ...editDraft, price: e.target.value })} /></div>
            <div className="space-y-1"><Label>Description</Label><Textarea required minLength={10} maxLength={2000} rows={4} value={editDraft.description} onChange={(e) => setEditDraft({ ...editDraft, description: e.target.value })} /></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1"><Label>Category</Label><Select value={editDraft.category} onValueChange={(v) => setEditDraft({ ...editDraft, category: v })}><SelectTrigger><SelectValue placeholder="Category" /></SelectTrigger><SelectContent>{CATEGORIES.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label>Condition</Label><Select value={editDraft.condition} onValueChange={(v) => setEditDraft({ ...editDraft, condition: v })}><SelectTrigger><SelectValue placeholder="Condition" /></SelectTrigger><SelectContent>{PRODUCT_CONDITIONS.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label>Payment type</Label><Select value={editDraft.paymentType} onValueChange={(v) => setEditDraft({ ...editDraft, paymentType: v })}><SelectTrigger><SelectValue placeholder="Payment type" /></SelectTrigger><SelectContent><SelectItem value="Pay on Delivery">Pay on Delivery</SelectItem><SelectItem value="Pre-order">Pre-order</SelectItem><SelectItem value="Flexible">Flexible</SelectItem></SelectContent></Select></div>
              <div className="space-y-1"><Label>Delivery timeframe</Label><Select value={editDraft.deliveryTimeframe} onValueChange={(v) => setEditDraft({ ...editDraft, deliveryTimeframe: v })}><SelectTrigger><SelectValue placeholder="Delivery time" /></SelectTrigger><SelectContent><SelectItem value="Same day">Same day</SelectItem><SelectItem value="1–3 days">1–3 days</SelectItem><SelectItem value="3–7 days">3–7 days</SelectItem><SelectItem value="1–2 weeks">1–2 weeks</SelectItem></SelectContent></Select></div>
            </div>
            {editDraft.condition.startsWith("Used") && <div className="space-y-1"><Label>Defects / wear description</Label><Textarea rows={2} maxLength={1000} value={editDraft.defectsDescription} onChange={(e) => setEditDraft({ ...editDraft, defectsDescription: e.target.value })} /></div>}
            <div className="space-y-2"><Label>Replace main image (optional)</Label>{editingProduct.image_url && <img src={editingProduct.image_url} alt="Current listing" className="w-24 h-24 rounded-lg object-cover" />}<Input type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(e) => setEditImageFile(e.target.files?.[0] || null)} />{editImageFile && <p className="text-xs text-muted-foreground">New image: {editImageFile.name}</p>}</div>
            <div className="flex gap-2 justify-end pt-2"><Button type="button" variant="outline" onClick={() => setEditingProduct(null)} disabled={savingEdit}>Cancel</Button><Button type="submit" variant="secondary" disabled={savingEdit}>{savingEdit ? "Saving…" : "Save Changes"}</Button></div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="Delete Product"
        description="Are you sure you want to delete this item? This action cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="destructive"
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
};

export default Dashboard;
