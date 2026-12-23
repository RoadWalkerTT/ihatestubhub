import { Portal } from "@/components/operations/Portal";
import { getDeploymentConfig, getSiteConfig } from "@/lib/site";

export const metadata = { title: null, robots: { index: false, follow: false } };

export default async function Page() {
  return <Portal mode="staff" initialConfig={await getSiteConfig()} defaults={await getDeploymentConfig()} />;
}
