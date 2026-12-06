import { securityResults } from "@/lib/security";
import { LiveClient } from "./LiveClient";

export default function LivePage() {
  return <LiveClient tests={securityResults().tests} />;
}
