#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { scanContent } from "./check-secrets.mjs";

const maxBytes = 32 * 1024 * 1024;
const maxFiles = 4096;
const decoder = new TextDecoder("utf-8", { fatal: true });

function check(condition) {
  if (!condition) throw new Error("Unverified build output");
}

// Only text formats shipped by these workspaces are supported. Reject nested
// archives, binaries, links and unknown formats rather than silently skip them.
export function scanAsset(file, data) {
  check(/\.(?:[cm]?[jt]s|css|json|map|md|txt)$/.test(file) && !data.includes(0));
  const text = decoder.decode(data);
  // Prefix the path so the source scanner's dist/ exclusion cannot apply.
  check(!scanContent("artifact/" + file, text).length);
  if (file.endsWith(".map")) {
    const map = JSON.parse(text);
    check(map.version === 3 && Array.isArray(map.sources));
    check(!scanContent("artifact/" + file, [...map.sources, ...(map.sourcesContent ?? [])].join("\n")).length);
  }
}

function inspectDirectory(dir) {
  const files = new Set();
  let bytes = 0;
  function visit(name) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const part of fs.readdirSync(file)) visit(name ? name + "/" + part : part);
      return;
    }
    bytes += stat.size;
    check(stat.isFile() && bytes <= maxBytes && files.size < maxFiles);
    scanAsset(name, fs.readFileSync(file));
    files.add(name);
  }
  visit("");
  check([...files].some(name => name.endsWith(".js")));
  return files;
}

// npm emits short-path USTAR regular files. Accept only that subset, in
// memory, without extracting anything or trusting filenames as disk paths.
export function inspectPackage(tgz, report, expected) {
  check(report.integrity === "sha512-" + createHash("sha512").update(tgz).digest("base64"));
  const bytes = gunzipSync(tgz, { maxOutputLength: maxBytes });
  const entries = new Set();
  let offset = 0;
  while (bytes[offset]) {
    const header = bytes.subarray(offset, offset + 512);
    check(header.length === 512 && header.toString("utf8", 257, 262) === "ustar");
    check(header[156] === 48 && !header.subarray(345).some(Boolean));
    // Link target, owner and group names must be absent. npm strips these.
    check(!header.subarray(157, 257).some(Boolean) && !header.subarray(265, 329).some(Boolean));
    check(/^[0 \0]+$/.test(header.toString("utf8", 108, 124)));
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    check(checksum === parseInt(header.toString("utf8", 148, 156), 8));
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0+$/, "");
    const size = header.toString("utf8", 124, 136).replace(/[ \0]+$/, "");
    check(/^[0-7]+$/.test(size) && /^package\/(?:dist\/[\w./-]+|package\.json|README\.md)$/.test(name));
    check(!name.split("/").some(part => part === "." || part === ".." || !part));
    check(!entries.has(name) && entries.size < maxFiles);
    entries.add(name);
    offset += 512;
    const end = offset + parseInt(size, 8);
    check(end <= bytes.length);
    scanAsset(name, bytes.subarray(offset, end));
    offset += Math.ceil((end - offset) / 512) * 512;
    check(!bytes.subarray(end, offset).some(Boolean));
  }
  check(bytes.length - offset === 1024 && !bytes.subarray(offset).some(Boolean));
  check(entries.size === report.entryCount && entries.has("package/package.json"));
  check(entries.has("package/dist/index.js"));
  for (const name of expected) check(entries.has("package/dist/" + name));
  return entries.size;
}

function checkBuild() {
  const workspaces = ["apps/api", "packages/core", "packages/bridge-pretix"];
  const output = fs.mkdtempSync(path.join(tmpdir(), "ticket-pack-"));
  try {
    let built = 0;
    let packed = 0;
    for (const workspace of workspaces) {
      const expected = inspectDirectory(workspace + "/dist");
      built += expected.size;
      const reports = JSON.parse(execFileSync("npm", [
        "pack", "--offline", "--ignore-scripts", "--json", "--workspace", workspace, "--pack-destination", output
      ], { stdio: ["ignore", "pipe", "pipe"], timeout: 60000 }));
      check(reports.length === 1 && /^[\w.-]+\.tgz$/.test(reports[0].filename));
      const archive = path.join(output, reports[0].filename);
      const stat = fs.lstatSync(archive);
      check(stat.isFile() && stat.size <= maxBytes);
      packed += inspectPackage(fs.readFileSync(archive), reports[0], expected);
    }
    const web = inspectDirectory("apps/web/public").size + inspectDirectory("apps/web/.next/static").size;
    console.log(`[security:artifacts] PASS (${built} build files, ${web} browser assets, ${packed} entries in ${workspaces.length} packages).`);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try {
    checkBuild();
  } catch {
    console.error("[security:artifacts] BLOCKED. Check build completeness, package contents and privacy rules locally.");
    process.exitCode = 1;
  }
}
