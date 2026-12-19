import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import type { RecoveryFiles } from "./recoveryArchive";

// File-format fields, not resource limits.
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * A section a copy or a move carries beside its recovery archive
 * (docs/devices.md, "Secrets in a move"), apart from it because every earlier
 * version reads an archive strictly and would refuse the values with it. It is
 * sealed under a key derived from the archive's own key and bound to that
 * exact archive, so whoever opens the archive opens the section, and neither
 * one can be swapped for another file's. `kind` names the section and its
 * format version: a section of one kind never opens as another.
 */
function sealing(files: RecoveryFiles, kind: string) {
  const digest = createHash("sha256").update(files.archive).digest();
  const magic = Buffer.from(`${kind}\n`);
  return {
    magic,
    aad: Buffer.concat([magic, digest]),
    key: Buffer.from(hkdfSync("sha256", files.key, digest, Buffer.from(kind), KEY_BYTES)),
  };
}

/** Seals `body` as base64 and clears it. */
export function sealBeside(files: RecoveryFiles, kind: string, body: Buffer): string {
  const { magic, aad, key } = sealing(files, kind);
  try {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([magic, nonce, cipher.getAuthTag(), encrypted]).toString("base64");
  } finally {
    key.fill(0);
    body.fill(0);
  }
}

/** The section's JSON; undefined when it was sealed for another archive or does not authenticate. */
export function openBeside(files: RecoveryFiles, kind: string, sealed: string): unknown {
  const { magic, aad, key } = sealing(files, kind);
  let body: Buffer | undefined;
  try {
    const bytes = Buffer.from(sealed, "base64");
    const tagStart = magic.length + NONCE_BYTES;
    const bodyStart = tagStart + TAG_BYTES;
    if (bytes.length <= bodyStart || !bytes.subarray(0, magic.length).equals(magic))
      return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(magic.length, tagStart));
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(tagStart, bodyStart));
    body = Buffer.concat([decipher.update(bytes.subarray(bodyStart)), decipher.final()]);
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  } finally {
    key.fill(0);
    body?.fill(0);
  }
}
