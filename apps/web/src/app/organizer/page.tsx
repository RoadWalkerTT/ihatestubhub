import { Portal } from "@/components/operations/Portal";
import { getDeploymentConfig } from "@/lib/site";

export const metadata = { title: "Organizer studio", robots: { index: false, follow: false } };

export default function Page() {
  return <Portal mode="organizer" defaults={getDeploymentConfig()} />;
}
