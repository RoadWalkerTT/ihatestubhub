// A destination authorizes a single export over a separate trusted channel.
// The v1 package contains a nonce, authenticated metadata + pg_dump, then the tag.
import { createCipheriv, createDecipheriv, hash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";

export class PackageError extends Error {}

export const moveCommands = [
  "move-prepare",
  "move-pack",
  "move-stage",
  "move-activate",
  "move-rollback",
  "move-reopen",
  "move-finish"
];
export const moveHelp = "Separate servers · " + moveCommands.join(" | ") + ". See docs/MIGRATION.md.";

const maxDump = 128 * 1024 * 1024;
const maxHeader = 4096;
const nonceBytes = 12;
const tagBytes = 16;
const lifetime = 24 * 60 * 60 * 1000;
export const digest = (data) => hash("sha256", data);
const secret = () => randomBytes(32).toString("hex");
const binding = (request) => Buffer.from("fairfirst.move.v1:" + digest(JSON.stringify(request)));

export function createRequest(project, guided, site) {
  const release = secret();
  const request = {
    version: 1,
    id: randomBytes(12).toString("hex"),
    project,
    guided,
    site,
    key: secret(),
    expires: Date.now() + lifetime,
    releaseHash: digest(release)
  };
  return { request, release };
}

export function checkRequest(request, id, site) {
  if (
    request?.version !== 1 ||
    request.id !== id ||
    request.site !== site ||
    typeof request.guided !== "boolean" ||
    !/^fairfirst-[a-f0-9]{24}$/.test(request.project) ||
    !/^[a-f0-9]{64}$/.test(request.key) ||
    !/^[a-f0-9]{64}$/.test(request.releaseHash) ||
    !Number.isSafeInteger(request.expires) ||
    request.expires <= Date.now() ||
    request.expires > Date.now() + lifetime
  )
    throw new PackageError(
      "Invalid or expired transfer request. Check the hostname, inbox, defaults and server clocks."
    );
}

export function readTransfer(file, limit = 4096) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw new PackageError("Use an owned, private regular transfer file with mode 0600.");
  if (!stat.size || stat.size > limit)
    throw new PackageError("Invalid transfer size. The compressed dump limit is 128 MiB.");
  return readFileSync(file);
}

export function writeTransfer(file, data) {
  writeFileSync(file, data, { flag: "wx", mode: 0o600, flush: true });
}

export function seal(request, metadata, file, checksum) {
  const dump = readTransfer(file, maxDump);
  if (digest(dump) !== checksum) throw new PackageError("Backup checksum mismatch.");
  const header = Buffer.from(JSON.stringify(metadata));
  if (header.length > maxHeader) throw new Error();
  const size = Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(request.key, "hex"), nonce);
  cipher.setAAD(binding(request));
  return Buffer.concat([
    nonce,
    cipher.update(size),
    cipher.update(header),
    cipher.update(dump),
    cipher.final(),
    cipher.getAuthTag()
  ]);
}

export function unseal(request, file) {
  const bytes = readTransfer(file, maxDump + maxHeader + 4 + nonceBytes + tagBytes);
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(request.key, "hex"),
      bytes.subarray(0, nonceBytes),
      { authTagLength: tagBytes }
    );
    decipher.setAAD(binding(request));
    decipher.setAuthTag(bytes.subarray(-tagBytes));
    // No parsing, disk writes or restore until final authenticates the entire package.
    const plain = Buffer.concat([decipher.update(bytes.subarray(nonceBytes, -tagBytes)), decipher.final()]);
    const end = 4 + plain.readUInt32BE();
    if (end > maxHeader + 4 || end >= plain.length || plain.length - end > maxDump) throw new Error();
    return { metadata: JSON.parse(plain.toString("utf8", 4, end)), dump: plain.subarray(end) };
  } catch {
    throw new PackageError(
      "Package authentication failed. Check the transfer ID and recopy the encrypted file."
    );
  }
}
