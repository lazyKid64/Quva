import { isAddress } from "viem";
import { PageHeader } from "@/components/ui/bits";
import { ReceiptClient } from "./ReceiptClient";

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ taskId: string }>;
  searchParams: Promise<{ vault?: string }>;
}) {
  const { taskId } = await params;
  const { vault } = await searchParams;
  if (!vault || !isAddress(vault) || !/^\d+$/.test(taskId)) {
    return <PageHeader title="Job receipt" sub="This link needs a task id and ?vault=0x… to show a receipt." />;
  }
  return <ReceiptClient vault={vault} taskId={taskId} />;
}
