import { AdminGroupDetailsPage } from "@/components/admin/products/group-details/admin-group-details-page";

export default async function AdminTrialGroupDetailsPage({
  params,
}: {
  params: Promise<{ id: string; groupId: string }>;
}) {
  const { id, groupId } = await params;
  return (
    <AdminGroupDetailsPage
      productType="trial"
      productId={id}
      groupId={groupId}
    />
  );
}
