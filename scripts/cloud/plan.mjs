// An additive batch prepares one Terraform root per scoped API. No command
// here holds cloud credentials or invokes a live infrastructure operation.
import { randomBytes } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { parseManagedRegistry, SiteConfigSchema } from "@ihatestubhub/core";
import { directoryFor, readPrivate, stateRoot, writePrivate } from "../company-stack.mjs";

const label = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const registry = z.string().regex(/^[a-z0-9][a-z0-9.-]*\.[a-z]+(\/[a-z0-9][a-z0-9._-]*)*$/);
const release = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/)
  .refine(value => value.toLowerCase() !== "latest");
const resource = z.string().regex(/^[a-zA-Z0-9_./-]+$/);
// Terraform treats these inputs as sets. Reordering the manifest is a no-op.
const asSet = values => [...new Set(values)].sort();
const common = {
  id: z.string(), host: z.string(),
  api: z.string().refine(value => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && value === url.origin &&
      /\.[a-z]+$/.test(url.hostname) && !url.hostname.endsWith(".localhost");
  }),
  name: z.string().regex(/^[a-z][a-z0-9-]{4,22}[a-z0-9]$/).refine(value => !value.includes("--")),
  registry, release, site_config: SiteConfigSchema.optional(),
  staff_login: z.boolean().default(false),
  payment_provider: z.enum(["mock", "stripe"]).default("mock"),
  identity_methods: z.array(z.enum(["sms", "kyc"])).max(2).default([]).transform(asSet)
};
const target = z.discriminatedUnion("target", [
  z.strictObject({
    ...common, target: z.literal("gcp"), project_id: label, region: label,
    network: resource, subnetwork: resource
  }),
  z.strictObject({
    ...common, target: z.literal("aws"), region: label,
    private_subnet_ids: z.array(z.string().regex(/^subnet-[0-9a-f]+$/)).min(1).transform(asSet),
    security_group_id: z.string().regex(/^sg-[0-9a-f]+$/),
    target_group_arn: z.string().regex(/^arn:aws:elasticloadbalancing:[a-z0-9-]+:\d{12}:targetgroup\/[a-zA-Z0-9-]+\/[0-9a-f]+$/),
    execution_role_arn: z.string().regex(/^arn:aws:iam::\d{12}:role\/[a-zA-Z0-9_+=,./-]+$/)
  }),
  z.strictObject({
    ...common, target: z.literal("azure"), resource_group_name: resource,
    container_app_environment_id: resource.regex(/^\/subscriptions\/.+\/providers\/Microsoft\.App\/managedEnvironments\/[^/]+$/i),
    identity_id: resource.regex(/^\/subscriptions\/.+\/providers\/Microsoft\.ManagedIdentity\/userAssignedIdentities\/[^/]+$/i),
    vault_uri: z.string().regex(/^https:\/\/[a-zA-Z0-9-]+\.vault\.azure\.net\/?$/)
  })
]);
const manifest = z.strictObject({ version: z.literal(1), companies: z.array(target).min(1) });
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const binding = "binding.private.json";
const variables = "terraform.tfvars.json";

function directory(path) {
  const info = stat(path);
  if (!info?.isDirectory() || info.mode & 0o077 || realpathSync(path) !== path)
    throw new Error("Check private cloud workspace paths and permissions.");
}

function inputs({ id, host, api, target, site_config, ...vars }) {
  return { ...vars, company_id: id, site_config_json: JSON.stringify(site_config ?? {}) };
}

function templates(provider) {
  const files = ["runtime/main.tf", ...["main.tf", "versions.tf", ".terraform.lock.hcl"].map(f => provider + "/" + f)];
  return files.map(name => [name, readFileSync(new URL("../../deploy/" + name, import.meta.url))]);
}

function readWorkspace(path, id) {
  directory(path);
  const saved = readPrivate(join(path, binding));
  if (saved?.id !== id || !["gcp", "aws", "azure"].includes(saved.target))
    throw new Error("Invalid cloud workspace binding.");
  const dir = join(path, saved.target);
  directory(dir);
  directory(join(path, "runtime"));
  const vars = readPrivate(join(dir, variables));
  const row = target.safeParse({ ...saved, release: vars?.release });
  if (!row.success || !isDeepStrictEqual(vars, inputs(row.data)))
    throw new Error("Cloud inputs changed outside the plan.");
  return row.data;
}

function checkTemplates(path, provider) {
  const sources = templates(provider);
  for (const folder of ["runtime", provider]) {
    for (const file of readdirSync(join(path, folder))) {
      if (file !== variables && /\.(?:tf|tfvars)(?:\.json)?$/.test(file) &&
          !sources.some(([name]) => name === folder + "/" + file))
        throw new Error("Unexpected Terraform configuration in a prepared workspace.");
    }
  }
  for (const [name, source] of sources) {
    const file = join(path, name);
    if (!stat(file)?.isFile() || !readFileSync(file).equals(source))
      throw new Error("Prepared Terraform sources changed. Review the existing state before upgrading.");
  }
}

function createWorkspace(root, row) {
  // Publish a complete workspace atomically. Never replace an existing state directory.
  const stage = mkdtempSync(join(root, ".cloud-stage-"));
  try {
    for (const dir of ["runtime", row.target]) mkdirSync(join(stage, dir), { mode: 0o700 });
    for (const [name, source] of templates(row.target))
      writeFileSync(join(stage, name), source, { mode: 0o600, flag: "wx" });
    const { release, ...fixed } = row;
    writePrivate(join(stage, binding), fixed);
    writePrivate(join(stage, row.target, variables), inputs(row));
    renameSync(stage, join(root, "cloud.v1", row.id));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const pending = ({ id, host, api }) => ({
  id, host, api, status: "pending", challenge: randomBytes(24).toString("hex")
});

function workspaces(base) {
  const saved = new Map();
  if (stat(base)) {
    directory(base);
    for (const id of readdirSync(base)) saved.set(id, readWorkspace(join(base, id), id));
  }
  return saved;
}

// A prepared target reserves its route before the remote API is running.
// Check manual registrations and local batches that share this operator state.
export function checkCloudReservations(file, additions) {
  const root = process.env.COMPANY_STATE_DIR;
  if (!root || !stat(join(root, "cloud.v1"))) return;
  const saved = workspaces(join(stateRoot(file), "cloud.v1"));
  for (const { id, host, api } of additions) {
    for (const row of saved.values()) {
      if (id === row.id || host === row.host || api === row.api ||
          host === new URL(row.api).hostname || new URL(api).hostname === row.host)
        throw new Error("A prepared cloud deployment reserves this company or address.");
    }
  }
}

// Include omitted workspaces in uniqueness checks. Omission can never mean
// retirement, reassignment of an API, or reuse of another company's target group.
function buildPlan(file, root, registry) {
  const parsed = manifest.safeParse(readPrivate(join(root, "cloud.private.json")));
  if (!parsed.success) throw new Error("Invalid cloud.private.json. Check target fields and private HTTPS origins.");
  const desired = parsed.data.companies;
  const validate = companies => parseManagedRegistry(JSON.stringify({ version: 1, companies }));
  validate(desired.map(pending));
  const base = join(root, "cloud.v1");
  const saved = workspaces(base);
  const existing = new Map(registry.companies.map(row => [row.id, row]));
  const reserved = new Map(saved);
  const plan = desired.map(row => {
    const { id, host, api, target, release } = row;
    const path = join(base, id);
    if (stat(file + "." + id + ".move") ||
        (stat(join(root, id)) && stat(join(directoryFor(file, id, false), "instance.private.json"))))
      throw new Error("A local stack or migration already owns " + id + ".");
    const previous = saved.get(id);
    const prior = existing.get(id);
    if ((prior && (!previous || prior.host !== host || prior.api !== api)) ||
        (previous && !isDeepStrictEqual({ ...previous, release }, row)))
      throw new Error("Cloud binding changed for " + id + ". Review the original workspace and registry.");
    if (previous) checkTemplates(path, target);
    reserved.set(id, row);
    const action = !previous ? "create" : previous.release === release ? "keep" : "update-release";
    return { row, path, action, status: prior?.status };
  });
  const all = [...reserved.values()];
  validate(all.map(pending));
  const combined = [...existing.values(), ...all.filter(row => !existing.has(row.id)).map(pending)];
  validate(combined);
  for (const key of ["name", "target_group_arn"]) {
    const values = all.map(row => row[key]).filter(Boolean);
    if (new Set(values).size !== values.length) throw new Error("Duplicate cloud service name or target group.");
  }
  const hosts = new Set(combined.map(row => row.host));
  const routes = new Set(combined.map(row => new URL(row.api).hostname));
  if (all.some(row => hosts.has(new URL(row.api).hostname) || routes.has(row.host)))
    throw new Error("Keep private API origins separate from public site hosts.");
  return plan;
}

export async function provisionPlan(file, registry, command, ready, publish) {
  const root = stateRoot(file);
  let plan;
  try {
    plan = buildPlan(file, root, registry);
  } catch (error) {
    // Provider values, local paths and validation input must not appear in logs.
    if (error.code || error instanceof z.ZodError || error instanceof TypeError)
      throw new Error("Check private cloud inputs, permissions and workspace integrity.");
    throw error;
  }
  const failed = [];
  if (command === "cloud-prepare") {
    mkdirSync(join(root, "cloud.v1"), { mode: 0o700, recursive: true });
    for (const { row, path, action } of plan) {
      if (action === "create") createWorkspace(root, row);
      if (action === "update-release") writePrivate(join(path, row.target, variables), inputs(row));
    }
  }
  if (command === "cloud-register") {
    if (plan.some(item => item.action !== "keep"))
      throw new Error("Run cloud-prepare and verify the reviewed deployment before registration.");
    for (const item of plan) {
      if (item.status) continue;
      const entry = pending(item.row);
      if (!(await ready(entry).catch(() => false))) {
        failed.push(entry.id);
        continue;
      }
      publish(entry);
      item.status = "pending";
    }
  }
  if (failed.length)
    throw new Error("Private API unavailable for " + failed.join(", ") + ". Ready sites saved. Retry cloud-register.");
  return JSON.stringify({
    command, companies: plan.map(({ row, action, status }) => ({
      id: row.id, target: row.target, action, status: status ?? "unregistered"
    }))
  }, null, 2);
}
