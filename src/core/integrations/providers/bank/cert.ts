import { createSign, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";

/**
 * Generates a 2048-bit RSA keypair and self-signed X.509 v3 certificate in
 * pure Node.js (no openssl binary needed on macOS, Linux or Windows).
 * The caller stores `privateKeyPem` inside Secrets and immediately zeroes the
 * buffer; only `certificatePem` is shown to the person to upload to Enable Banking.
 */

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: readonly Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  // Strip redundant leading zero bytes while keeping the sign bit positive.
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0 && (bytes[start + 1] ?? 0) < 0x80) start++;
  const trimmed = bytes.subarray(start);
  const needsZero = (trimmed[0] ?? 0) >= 0x80;
  return derTag(0x02, needsZero ? Buffer.concat([Buffer.from([0x00]), trimmed]) : trimmed);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const first = (parts[0] ?? 0) * 40 + (parts[1] ?? 0);
  const encoded: number[] = [first];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i] ?? 0;
    const stack: number[] = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      stack.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    encoded.push(...stack);
  }
  return derTag(0x06, Buffer.from(encoded));
}

function derUtf8(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, "utf8"));
}

function derGeneralizedTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const text =
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x18, Buffer.from(text, "ascii"));
}

function derToPem(label: string, der: Buffer): string {
  const b64 = der.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export function generateEnableBankingKeyAndCert(now: () => number = Date.now): {
  privateKeyDer: Buffer;
  certificatePem: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });

  // Positive 16-byte random serial number
  const serialBytes = randomBytes(16);
  serialBytes[0] = (serialBytes[0] ?? 0) & 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 1;

  // sha256WithRSAEncryption (1.2.840.113549.1.1.11) + NULL
  const sigAlg = derSequence([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  // CN=Infinitary Enable Banking (2.5.4.3)
  const name = derSequence([
    // i18n-exempt: X.509 certificate subject CN
    derSet([derSequence([derOid("2.5.4.3"), derUtf8("Infinitary Enable Banking")])]),
  ]);

  const startMs = now() - 5 * 60 * 1000;
  const endMs = startMs + 10 * 365 * 24 * 60 * 60 * 1000;
  const validity = derSequence([
    derGeneralizedTime(new Date(startMs)),
    derGeneralizedTime(new Date(endMs)),
  ]);

  const tbsCertificate = derSequence([
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // v3
    derInteger(serialBytes),
    sigAlg,
    name, // issuer
    validity,
    name, // subject
    publicKey, // SubjectPublicKeyInfo DER
  ]);

  const signer = createSign("RSA-SHA256");
  signer.update(tbsCertificate);
  signer.end();
  const signature = signer.sign({ key: privateKey, format: "der", type: "pkcs8" });

  const certDer = derSequence([tbsCertificate, sigAlg, derBitString(signature)]);
  const certificatePem = derToPem("CERTIFICATE", certDer);

  // Sanity-verify the generated certificate parses cleanly with Node's X509Certificate.
  new X509Certificate(certificatePem);

  return {
    privateKeyDer: privateKey,
    certificatePem,
  };
}
