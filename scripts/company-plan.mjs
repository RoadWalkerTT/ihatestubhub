// Additive provisioning only. The operator reserves new registrations while building.
// Existing sites, credentials and activation state remain operator-managed.
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { checkCloudReservations } from "./cloud/plan.mjs";
import { parseManagedRegistry } from "@ihatestubhub/core";
import {
  directoryFor,
  loopbackOrigin,
  manageStack,
  openState,
  readPrivate,
  settings,
  stateRoot
} from "./company-stack.mjs";

const manifest = z.strictObject({
  version: z.literal(1),
  companies: z
    .array(
      z.strictObject({
        id: z.string(),
        host: z.string(),
        port: z.number().int().min(1024).max(65535)
      })
    )
    .min(1)
});

function prepare(file, registry) {
  const root = stateRoot(file);
  const result = manifest.safeParse(readPrivate(join(root, "provision.private.json")));
  if (!result.success)
    throw new Error(
      "Check provision.private.json. Use version 1 and only id, host and port for each company."
    );
  // Validate all names and duplicates before looking up any tenant paths.
  const entries = result.data.companies.map(({ id, host, port }) => ({
    id,
    host,
    api: loopbackOrigin(String(port)),
    status: "pending",
    challenge: randomBytes(24).toString("hex")
  }));
  parseManagedRegistry(JSON.stringify({ version: 1, companies: entries }));
  const current = new Map(registry.companies.map((row) => [row.id, row]));
  const additions = entries.filter((entry) => !current.has(entry.id));
  parseManagedRegistry(JSON.stringify({ version: 1, companies: [...registry.companies, ...additions] }));

  checkCloudReservations(file, additions);
  return entries.map((entry) => {
    const prior = current.get(entry.id);
    if (prior && (prior.host !== entry.host || prior.api !== entry.api))
      throw new Error(
        "Existing registration differs for " +
          entry.id +
          ". Review the plan without changing the original mapping."
      );
    if (existsSync(file + "." + entry.id + ".move"))
      throw new Error("Finish the migration for " + entry.id + " first.");
    try {
      let state;
      if (lstatSync(join(root, entry.id), { throwIfNoEntry: false })) {
        const dir = directoryFor(file, entry.id, false);
        if (lstatSync(join(dir, "instance.private.json"), { throwIfNoEntry: false }))
          state = openState(dir, entry, false);
        if (!prior) settings(dir);
      }
      if (state?.move || (prior && !state?.initialized)) throw new Error();
      return { entry, step: prior ? "keep" : state ? "retry" : "create", status: prior?.status ?? "pending" };
    } catch {
      throw new Error(
        "Check the private stack and settings for " +
          entry.id +
          ". Restore matching state or remove this company from the plan."
      );
    }
  });
}

export async function provisionPlan(file, registry, command, ready, publish, provision = manageStack) {
  const plan = prepare(file, registry);
  const rows = [];
  const failed = [];
  for (const { entry, step, status } of plan) {
    const { id, host, api } = entry;
    const report = { id, host, port: Number(new URL(api).port), step, status };
    if (command === "apply" && step !== "keep") {
      try {
        await provision(file, entry, "provision", undefined, ready);
      } catch {
        failed.push(id);
        continue;
      }
      // Checkpoint only ready stacks. Stop on a registry write failure.
      publish(entry);
      report.step = "created";
    }
    rows.push(report);
  }
  if (failed.length)
    throw new Error(
      "Provisioning incomplete for " +
        failed.join(", ") +
        ". Ready stacks were saved. Check Docker, ports and private settings, then repeat plan and apply."
    );
  return JSON.stringify({ command, companies: rows }, null, 2);
}
