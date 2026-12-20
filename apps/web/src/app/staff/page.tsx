import { Portal } from "@/components/operations/Portal";
import { getDeploymentConfig, getSiteConfig } from "@/lib/site";

export const metadata = { title: "Gate staff", robots: { index: false, follow: false } };

export default async function Page() {
  return (
    <Portal
      mode="staff"
      initialLocale={(await getSiteConfig()).site.locale}
      defaults={getDeploymentConfig()}
    />
  );
}
