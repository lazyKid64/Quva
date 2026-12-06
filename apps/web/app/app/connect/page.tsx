import { deploymentRecord } from "@/lib/deployment";
import { ConnectClient } from "./ConnectClient";

export default function ConnectPage() {
  return <ConnectClient registry={deploymentRecord()?.identityRegistry} />;
}
