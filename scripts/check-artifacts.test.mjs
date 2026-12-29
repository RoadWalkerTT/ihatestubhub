import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { inspectPackage, scanAsset } from "./check-artifacts.mjs";

const synthetic = "gh" + "p_" + "x".repeat(32);

test("checks ignored build directories and decoded source maps without echoing secrets", () => {
  const sample = Buffer.from(synthetic);
  for (const name of ["dist/index.js", ".next/static/chunks/app.js"]) {
    assert.throws(() => scanAsset(name, sample), { message: "Unverified build output" });
  }
  const source = JSON.stringify({ version: 3, sources: [synthetic] }).replace("_", "\\u005f");
  assert.throws(() => scanAsset("dist/index.js.map", Buffer.from(source)));
  assert.throws(() => scanAsset("dist/private.js", Buffer.from([1, 0, 2])));
  assert.throws(() => scanAsset("dist/data.zip", Buffer.from("archive")));
});

function entry(file, contents, type = "0", owner = "") {
  const data = Buffer.from(contents);
  const header = Buffer.alloc(512);
  header.write("package/" + file);
  header.write(data.length.toString(8), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write("ustar", 257);
  header.write(owner, 265);
  header.write(header.reduce((sum, value) => sum + value, 0).toString(8), 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function verify(entries, opts = {}) {
  const tar = Buffer.concat([entry("package.json", "{}"), ...entries, Buffer.alloc(1024)]);
  const tgz = gzipSync(tar);
  const report = {
    entryCount: entries.length + 1,
    integrity: "sha512-" + createHash("sha512").update(tgz).digest("base64"),
    ...opts
  };
  return inspectPackage(tgz, report, new Set(["index.js"]));
}

test("requires complete and checksum-matched package contents", () => {
  const file = entry("dist/index.js", "export {}");
  assert.equal(verify([file]), 2);
  assert.throws(() => verify([]));
  assert.throws(() => verify([file], { integrity: "different" }));
  assert.throws(() => verify([file], { entryCount: 1 }));
  const corrupt = Buffer.from(file);
  corrupt[100] = 1;
  assert.throws(() => verify([corrupt]));
});

test("rejects leaks, links, traversal, nested archives, duplicate names and archive owners", () => {
  const main = entry("dist/index.js", "export {}");
  for (const extra of [
    entry("dist/leak.js", synthetic), entry("dist/link.js", "", "2"),
    entry("dist/../other.js", ""), entry("dist/archive.tgz", "nested"),
    entry("dist/extra.js", "", "0", "unexpected"), main
  ]) {
    assert.throws(() => verify([main, extra]), { message: "Unverified build output" });
  }
});
