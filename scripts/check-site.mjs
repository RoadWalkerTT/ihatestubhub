import { parseSiteConfig } from "@ihatestubhub/core";

try {
  parseSiteConfig(process.env.SITE_CONFIG_JSON);
  console.log(process.env.SITE_CONFIG_JSON?.trim() ? "Website configuration is valid." : "Using the default website.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
