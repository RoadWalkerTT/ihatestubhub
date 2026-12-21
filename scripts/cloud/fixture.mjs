// Synthetic provider inputs for offline tests and the example in the runbook.
export const targets = { north: "gcp", south: "aws", west: "azure" };
export const ids = Object.keys(targets);

export function example(id, target) {
  const group = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/example/providers/";
  const providers = {
    gcp: {
      registry: "us-central1-docker.pkg.dev/example-project/tickets",
      project_id: "example-project", region: "us-central1",
      network: "example-network", subnetwork: "example-subnet"
    },
    aws: {
      registry: "000000000000.dkr.ecr.us-east-1.amazonaws.com", region: "us-east-1",
      private_subnet_ids: ["subnet-00000000000000000"], security_group_id: "sg-00000000000000000",
      target_group_arn: "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/" + id + "/0000000000000000",
      execution_role_arn: "arn:aws:iam::000000000000:role/" + id
    },
    azure: {
      registry: "example.azurecr.io", resource_group_name: "example",
      container_app_environment_id: group + "Microsoft.App/managedEnvironments/example",
      identity_id: group + "Microsoft.ManagedIdentity/userAssignedIdentities/" + id,
      vault_uri: "https://example.vault.azure.net/"
    }
  };
  return {
    id, host: id + ".example.invalid", api: "https://" + id + ".private.invalid",
    target, name: "tickets-" + id, release: "v1",
    site_config: { site: { title: "Venue " + id } }, ...providers[target]
  };
}
