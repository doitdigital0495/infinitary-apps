import { createVerify, X509Certificate } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ENABLE_BANKING_API_URL,
  ENABLE_BANKING_BROKER,
  type EnableBankingBrokerResponse,
  enableBankingSecretBroker,
  isAllowedEnableBankingBaseUrl,
  isAllowedEnableBankingRoute,
} from "./broker";
import { generateEnableBankingKeyAndCert } from "./cert";

/**
 * Verifies the Enable Banking Secrets broker (INA-105):
 * - declares `signIn: true`
 * - signs a 1-hour RS256 JWT inside the protected owner
 * - allows only the read/session allow-list
 * - refuses /payments, non-GET account routes, path traversal, and redirects
 */

describe("enable-banking Secrets broker", () => {
  const { privateKeyDer, certificatePem } = generateEnableBankingKeyAndCert();
  const cert = new X509Certificate(certificatePem);
  const seenRequests: { method: string; url: string; auth?: string }[] = [];
  let server: ReturnType<typeof createServer>;
  let baseUrl = "";

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      seenRequests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        auth: req.headers.authorization,
      });
      if (req.url === "/aspsps?country=NL&redirect=1") {
        res.writeHead(302, { Location: `${baseUrl}/aspsps?country=NL` });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it("allows only read and session routes and rejects payment and traversal routes", () => {
    expect(isAllowedEnableBankingRoute("GET", "/aspsps")).toBe(true);
    expect(isAllowedEnableBankingRoute("POST", "/auth")).toBe(true);
    expect(isAllowedEnableBankingRoute("POST", "/sessions")).toBe(true);
    expect(isAllowedEnableBankingRoute("GET", "/sessions/sess-123")).toBe(true);
    expect(isAllowedEnableBankingRoute("DELETE", "/sessions/sess-123")).toBe(true);
    expect(isAllowedEnableBankingRoute("GET", "/accounts/acc_1/details")).toBe(true);
    expect(isAllowedEnableBankingRoute("GET", "/accounts/acc_1/balances")).toBe(true);
    expect(isAllowedEnableBankingRoute("GET", "/accounts/acc_1/transactions")).toBe(true);

    // No payment path, mutation on accounts, or traversal is ever allowed.
    expect(isAllowedEnableBankingRoute("POST", "/payments")).toBe(false);
    expect(isAllowedEnableBankingRoute("GET", "/payments/pay-1")).toBe(false);
    expect(isAllowedEnableBankingRoute("POST", "/accounts/acc_1/balances")).toBe(false);
    expect(isAllowedEnableBankingRoute("DELETE", "/accounts/acc_1/transactions")).toBe(false);
    expect(isAllowedEnableBankingRoute("GET", "/accounts/../payments")).toBe(false);
    expect(isAllowedEnableBankingRoute("GET", "/sessions/a%2fb")).toBe(false);
  });

  it("pins production origin to api.enablebanking.com and refuses non-Enable-Banking origins", () => {
    expect(isAllowedEnableBankingBaseUrl(ENABLE_BANKING_API_URL)).toBe(true);
    expect(isAllowedEnableBankingBaseUrl("https://evil.example")).toBe(false);
    expect(isAllowedEnableBankingBaseUrl("https://evil.example", true)).toBe(false);
    expect(isAllowedEnableBankingBaseUrl("http://127.0.0.1:9999", false)).toBe(false);
    expect(isAllowedEnableBankingBaseUrl("http://127.0.0.1:9999", true)).toBe(true);
    expect(() =>
      enableBankingSecretBroker({ baseUrl: "https://evil.example", allowLoopbackBaseUrl: true }),
    ).toThrow(/api\.enablebanking\.com/);
    expect(() => enableBankingSecretBroker({ baseUrl: "http://127.0.0.1:9999" })).toThrow(
      /api\.enablebanking\.com/,
    );
  });

  it("declares signIn, signs a verifiable 1-hour RS256 JWT, and refuses disallowed routes before sending", async () => {
    seenRequests.length = 0;
    const nowMs = Date.UTC(2026, 11, 17, 12, 0, 0);
    const broker = enableBankingSecretBroker({
      baseUrl,
      allowLoopbackBaseUrl: true,
      now: () => nowMs,
    });
    expect(broker.id).toBe(ENABLE_BANKING_BROKER);
    expect(broker.signIn).toBe(true);

    // Payment path is refused at prepare() with zero HTTP calls.
    const refusedPayment = await broker.prepare({
      keyRef: "eb-key",
      appId: "app-123",
      method: "POST",
      path: "/payments",
      body: { amount: "10.00" },
    });
    expect(refusedPayment).toBeUndefined();
    expect(seenRequests).toHaveLength(0);

    // Allowed route prepares cleanly and signs a verifiable RS256 JWT.
    const prepared = await broker.prepare({
      keyRef: "eb-key",
      appId: "app-123",
      method: "GET",
      path: "/aspsps",
      query: { country: "NL" },
    });
    expect(prepared).toBeDefined();
    expect(prepared?.facts.secrets).toEqual({ key: "eb-key" });
    expect(prepared?.facts.read).toBe(true);

    const response = (await prepared?.run({ key: privateKeyDer })) as EnableBankingBrokerResponse;
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(seenRequests).toHaveLength(1);

    const auth = seenRequests[0]?.auth ?? "";
    expect(auth.startsWith("Bearer ")).toBe(true);
    const jwt = auth.slice("Bearer ".length);
    const [headB64, payloadB64, sigB64] = jwt.split(".");
    expect(headB64 && payloadB64 && sigB64).toBeTruthy();

    const header = JSON.parse(Buffer.from(headB64 as string, "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(payloadB64 as string, "base64url").toString("utf8"));
    expect(header).toEqual({ typ: "JWT", alg: "RS256", kid: "app-123" });
    expect(payload).toEqual({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: Math.floor(nowMs / 1000),
      exp: Math.floor(nowMs / 1000) + 3600,
    });

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${headB64}.${payloadB64}`);
    verifier.end();
    expect(verifier.verify(cert.publicKey, Buffer.from(sigB64 as string, "base64url"))).toBe(true);
  });

  it("refuses HTTP redirects on signed requests", async () => {
    const broker = enableBankingSecretBroker({ baseUrl, allowLoopbackBaseUrl: true });
    const prepared = await broker.prepare({
      keyRef: "eb-key",
      appId: "app-123",
      method: "GET",
      path: "/aspsps",
      query: { country: "NL", redirect: "1" },
    });
    expect(prepared).toBeDefined();
    await expect(prepared?.run({ key: privateKeyDer })).rejects.toThrow();
  });
});
