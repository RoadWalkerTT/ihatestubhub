import { Portal } from "@/components/operations/Portal";
import { getDeploymentConfig, getSiteConfig } from "@/lib/site";

// The portal owns its title so the saved workspace language survives hydration.
export const metadata = { title: null, robots: { index: false, follow: false } };

export default async function Page() {
  return (
    <Portal mode="organizer" initialConfig={await getSiteConfig()} defaults={await getDeploymentConfig()} />
  );
}
