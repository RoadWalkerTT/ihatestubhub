import { Portal } from "@/components/operations/Portal";
import { getDeploymentConfig } from "@/lib/site";

export const metadata = { title: "Gate staff", robots: { index: false, follow: false } };

export default function Page() {
  return <Portal mode="staff" defaults={getDeploymentConfig()} />;
}
