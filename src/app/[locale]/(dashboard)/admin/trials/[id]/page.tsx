import { ProductDetailsPage } from "@/components/admin/products/product-details-page";

export default async function AdminTrialDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProductDetailsPage productType="trial" productId={id} />;
}
