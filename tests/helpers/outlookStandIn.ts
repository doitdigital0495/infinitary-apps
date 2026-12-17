import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { OUTLOOK_CONSUMERS_TENANT } from "@shared/outlook";

/**
 * Local disposable Microsoft Entra OAuth 2.0 v2.0 + Microsoft Graph v1.0
 * stand-in server for unit, integration, and Careful live validation tests.
 * Never contacts Microsoft or any real mailbox.
 */

export type StandInMailMessage = {
  id: string;
  folder: "inbox" | "drafts" | "sentitems";
  subject: string;
  from: { emailAddress: { name: string; address: string } };
  toRecipients: { emailAddress: { name: string; address: string } }[];
  ccRecipients?: { emailAddress: { name: string; address: string } }[];
  receivedDateTime: string;
  sentDateTime?: string;
  lastModifiedDateTime?: string;
  isRead: boolean;
  isDraft: boolean;
  hasAttachments: boolean;
  bodyPreview: string;
  body: { contentType: "text" | "html"; content: string };
  webLink?: string;
};

export type RecordedGraphRequest = {
  method: string;
  url: string;
  authorization?: string;
  body?: unknown;
};

export type RecordedTokenRequest = {
  tenant: string;
  grantType: string;
  params: Record<string, string>;
};

export type OutlookStandIn = {
  origin: string;
  clientId: string;
  workTenantId: string;
  account: string;
  accountOid: string;
  /** All Graph HTTP requests received in order. */
  graphRequests: RecordedGraphRequest[];
  /** Any non-allowlisted Graph request received (should remain empty). */
  forbiddenGraphRequests: RecordedGraphRequest[];
  /** All OAuth token endpoint requests received in order. */
  tokenRequests: RecordedTokenRequest[];
  /** All issued access tokens (used to verify zero token leakage). */
  issuedAccessTokens: string[];
  /** All issued refresh tokens (used to verify rotation and zero leakage). */
  issuedRefreshTokens: string[];
  /** Currently valid access tokens. */
  activeAccessTokens: Set<string>;
  /** Currently valid refresh tokens. */
  activeRefreshTokens: Set<string>;
  /** All saved messages across folders (includes newly created drafts). */
  messages: StandInMailMessage[];
  /** Fault injection controls for adverse testing. */
  faults: {
    grantScopes?: string;
    idTokenOverrides?: Partial<{
      aud: string;
      tid: string;
      oid: string;
      sub: string;
      preferred_username: string;
      email: string;
    }>;
    omitRefreshToken?: boolean;
    omitIdTokenOnRefresh?: boolean;
    rejectRefresh?: boolean;
    failTokenStatus?: number;
    dropNextDraft?: boolean;
    failNextDraftStatus?: number;
    oversizedNextRead?: boolean;
    /** When true, return an error on /authorize callback instead of a code. */
    declineAuthorize?: boolean;
  };
  /** Simulate an interactive browser completing an /authorize URL. */
  completeAuthorize(authorizeUrl: string): Promise<{ status: number; body: string }>;
  /** Expire all currently active access tokens so the next Graph call returns 401. */
  expireAccessTokens(): void;
  /** Revoke all refresh tokens (simulates user revoking consent in Microsoft). */
  revokeAll(): void;
  close(): Promise<void>;
};

const DEFAULT_WORK_TENANT = "11111111-2222-3333-4444-555555555555";
const DEFAULT_CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.standin-sig`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text, "utf8")),
  });
  res.end(text);
}

export async function startOutlookStandIn(
  options: {
    workTenantId?: string;
    clientId?: string;
    account?: string;
    accountOid?: string;
    personalAccount?: string;
    personalOid?: string;
  } = {},
): Promise<OutlookStandIn> {
  const workTenantId = options.workTenantId ?? DEFAULT_WORK_TENANT;
  const clientId = options.clientId ?? DEFAULT_CLIENT_ID;
  const workAccount = options.account ?? "alex@contoso.example";
  const workOid = options.accountOid ?? "oid-work-alex-001";
  const personalAccount = options.personalAccount ?? "alex.personal@outlook.example";
  const personalOid = options.personalOid ?? "oid-personal-alex-001";

  const graphRequests: RecordedGraphRequest[] = [];
  const forbiddenGraphRequests: RecordedGraphRequest[] = [];
  const tokenRequests: RecordedTokenRequest[] = [];
  const issuedAccessTokens: string[] = [];
  const issuedRefreshTokens: string[] = [];
  const activeAccessTokens = new Set<string>();
  const activeRefreshTokens = new Set<string>();
  const refreshMetadata = new Map<string, { tenant: string; clientId: string }>();
  const pendingCodes = new Map<
    string,
    { tenant: string; clientId: string; redirectUri: string; codeChallenge: string; scope: string }
  >();

  const messages: StandInMailMessage[] = [
    {
      id: "AAMkInboxMsg001=",
      folder: "inbox",
      subject: "Q4 Project Sync",
      from: { emailAddress: { name: "Sam Lee", address: "sam@contoso.example" } },
      toRecipients: [{ emailAddress: { name: "Alex", address: workAccount } }],
      ccRecipients: [{ emailAddress: { name: "Taylor", address: "taylor@contoso.example" } }],
      receivedDateTime: "2026-12-16T09:15:00Z",
      sentDateTime: "2026-12-16T09:14:55Z",
      isRead: false,
      isDraft: false,
      hasAttachments: true,
      bodyPreview: "Agenda for Thursday sync and budget review.",
      body: {
        contentType: "html",
        content:
          "<div><p>Hi Alex,</p><script>alert('xss')</script><style>.h{display:none}</style><p>Agenda: Q4 timeline &amp; review.</p></div>",
      },
    },
    {
      id: "AAMkDraftMsg001=",
      folder: "drafts",
      subject: "Existing Draft",
      from: { emailAddress: { name: "Alex", address: workAccount } },
      toRecipients: [],
      receivedDateTime: "2026-12-15T14:00:00Z",
      lastModifiedDateTime: "2026-12-15T14:05:00Z",
      isRead: true,
      isDraft: true,
      hasAttachments: false,
      bodyPreview: "Notes in progress.",
      body: { contentType: "text", content: "Notes in progress." },
    },
    {
      id: "AAMkSentMsg001=",
      folder: "sentitems",
      subject: "Re: Architecture review",
      from: { emailAddress: { name: "Alex", address: workAccount } },
      toRecipients: [{ emailAddress: { name: "Jordan", address: "jordan@contoso.example" } }],
      receivedDateTime: "2026-12-14T11:30:00Z",
      sentDateTime: "2026-12-14T11:30:00Z",
      isRead: true,
      isDraft: false,
      hasAttachments: false,
      bodyPreview: "Looks good from my side.",
      body: { contentType: "text", content: "Looks good from my side." },
    },
  ];

  const faults: OutlookStandIn["faults"] = {};
  let tokenSeq = 0;
  let draftSeq = 0;

  const issueTokens = (
    tenant: string,
    reqClientId: string,
    includeRefresh: boolean,
    isRefresh: boolean,
  ) => {
    tokenSeq += 1;
    const accessToken = `eyJ-outlook-access-${tokenSeq}-${randomBytes(8).toString("hex")}`;
    issuedAccessTokens.push(accessToken);
    activeAccessTokens.add(accessToken);

    let refreshToken: string | undefined;
    if (includeRefresh && !faults.omitRefreshToken) {
      refreshToken = `0.outlook-refresh-${tokenSeq}-${randomBytes(8).toString("hex")}`;
      issuedRefreshTokens.push(refreshToken);
      activeRefreshTokens.add(refreshToken);
      refreshMetadata.set(refreshToken, { tenant, clientId: reqClientId });
    }

    const isPersonal = tenant.toLowerCase() === "consumers";
    const defaultClaims = {
      aud: reqClientId,
      tid: isPersonal ? OUTLOOK_CONSUMERS_TENANT : workTenantId,
      oid: isPersonal ? personalOid : workOid,
      sub: isPersonal ? personalOid : workOid,
      preferred_username: isPersonal ? personalAccount : workAccount,
      email: isPersonal ? personalAccount : workAccount,
    };
    const idToken =
      isRefresh && faults.omitIdTokenOnRefresh
        ? undefined
        : makeJwt({ ...defaultClaims, ...(faults.idTokenOverrides ?? {}) });

    const scope = faults.grantScopes ?? "openid profile offline_access Mail.Read Mail.ReadWrite";
    return {
      token_type: "Bearer",
      scope,
      expires_in: 3600,
      access_token: accessToken,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      ...(idToken ? { id_token: idToken } : {}),
    };
  };

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    // 1. OAuth authorize endpoint
    const authMatch = /^\/([^/]+)\/oauth2\/v2\.0\/authorize$/.exec(pathname);
    if (method === "GET" && authMatch) {
      const tenant = decodeURIComponent(authMatch[1] as string);
      const reqClientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge") ?? "";
      const methodChallenge = url.searchParams.get("code_challenge_method") ?? "";
      const scope = url.searchParams.get("scope") ?? "";

      if (!redirectUri || methodChallenge !== "S256" || !codeChallenge || !reqClientId) {
        sendJson(res, 400, { error: "invalid_request" });
        return;
      }
      const target = new URL(redirectUri);
      // Mirror Entra's Mobile and desktop redirect rule for `http://localhost`:
      // any ephemeral port is accepted, while the path must match `/`.
      if (
        target.protocol !== "http:" ||
        target.hostname !== "localhost" ||
        target.pathname !== "/"
      ) {
        sendJson(res, 400, {
          error: "invalid_request",
          error_description: "AADSTS50011: redirect URI path must match http://localhost",
        });
        return;
      }
      target.searchParams.set("state", state);
      if (faults.declineAuthorize) {
        target.searchParams.set("error", "access_denied");
      } else {
        const code = `code-${randomBytes(8).toString("hex")}`;
        pendingCodes.set(code, {
          tenant,
          clientId: reqClientId,
          redirectUri,
          codeChallenge,
          scope,
        });
        target.searchParams.set("code", code);
      }
      res.writeHead(302, { location: target.href });
      res.end();
      return;
    }

    // 2. OAuth token endpoint
    const tokenMatch = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(pathname);
    if (method === "POST" && tokenMatch) {
      const tenant = decodeURIComponent(tokenMatch[1] as string);
      const raw = await readBody(req);
      const form = new URLSearchParams(raw);
      const params = Object.fromEntries(form.entries());
      const grantType = params.grant_type ?? "";
      tokenRequests.push({ tenant, grantType, params });

      if (faults.failTokenStatus !== undefined) {
        sendJson(res, faults.failTokenStatus, { error: "temporarily_unavailable" });
        return;
      }

      if (grantType === "authorization_code") {
        const code = params.code ?? "";
        const pending = pendingCodes.get(code);
        pendingCodes.delete(code);
        if (!pending) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        const verifier = params.code_verifier ?? "";
        const computed = createHash("sha256").update(verifier).digest().toString("base64url");
        if (
          computed !== pending.codeChallenge ||
          params.redirect_uri !== pending.redirectUri ||
          params.client_id !== pending.clientId ||
          pending.tenant !== tenant
        ) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        sendJson(res, 200, issueTokens(tenant, pending.clientId, true, false));
        return;
      }

      if (grantType === "refresh_token") {
        const refresh = params.refresh_token ?? "";
        if (faults.rejectRefresh || !activeRefreshTokens.has(refresh)) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        const meta = refreshMetadata.get(refresh);
        if (!meta || meta.clientId !== params.client_id || meta.tenant !== tenant) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        // Rotate refresh token: invalidate old token and issue a fresh one.
        activeRefreshTokens.delete(refresh);
        refreshMetadata.delete(refresh);
        sendJson(res, 200, issueTokens(tenant, meta.clientId, true, true));
        return;
      }

      sendJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    // 3. Microsoft Graph v1.0 endpoints
    if (pathname.startsWith("/v1.0/")) {
      const auth = req.headers.authorization;
      const rawBody =
        method === "POST" || method === "PATCH" || method === "PUT" ? await readBody(req) : "";
      let parsedBody: unknown;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody;
        }
      }
      const recorded: RecordedGraphRequest = {
        method,
        url: `${pathname}${url.search}`,
        ...(auth ? { authorization: auth } : {}),
        ...(parsedBody !== undefined ? { body: parsedBody } : {}),
      };
      graphRequests.push(recorded);

      const bearer = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
      if (!bearer || !activeAccessTokens.has(bearer)) {
        sendJson(res, 401, { error: { code: "InvalidAuthenticationToken", message: "Expired" } });
        return;
      }

      // Allowed route 1: GET /v1.0/me/mailFolders/{inbox|drafts|sentitems}/messages
      const folderMatch = /^\/v1\.0\/me\/mailFolders\/(inbox|drafts|sentitems)\/messages$/.exec(
        pathname,
      );
      if (method === "GET" && folderMatch) {
        const folder = folderMatch[1] as "inbox" | "drafts" | "sentitems";
        const top = Number(url.searchParams.get("$top") ?? "10");
        const skip = Number(url.searchParams.get("$skip") ?? "0");
        const filtered = messages.filter((msg) => msg.folder === folder).slice(skip, skip + top);
        sendJson(res, 200, { value: filtered });
        return;
      }

      // Allowed route 2: GET /v1.0/me/messages/{id}
      const readMatch = /^\/v1\.0\/me\/messages\/([^/]+)$/.exec(pathname);
      if (method === "GET" && readMatch) {
        if (faults.oversizedNextRead) {
          faults.oversizedNextRead = false;
          sendJson(res, 200, {
            id: decodeURIComponent(readMatch[1] as string),
            subject: "Huge",
            body: { contentType: "text", content: "x".repeat(600 * 1024) },
          });
          return;
        }
        const id = decodeURIComponent(readMatch[1] as string);
        const found = messages.find((msg) => msg.id === id);
        if (!found) {
          sendJson(res, 404, { error: { code: "ErrorItemNotFound", message: "Not found" } });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      // Allowed route 3: POST /v1.0/me/messages
      if (method === "POST" && pathname === "/v1.0/me/messages") {
        if (faults.dropNextDraft) {
          faults.dropNextDraft = false;
          // Destroy socket mid-flight to simulate an uncertain network drop after POST arrived.
          req.socket.destroy();
          return;
        }
        if (faults.failNextDraftStatus !== undefined) {
          const status = faults.failNextDraftStatus;
          faults.failNextDraftStatus = undefined;
          sendJson(res, status, { error: { code: "ServiceUnavailable" } });
          return;
        }
        const payload = (parsedBody ?? {}) as Record<string, unknown>;
        draftSeq += 1;
        const id = `AAMkDraftCreated${draftSeq}=`;
        const subject = typeof payload.subject === "string" ? payload.subject : "";
        const bodyObj = (payload.body ?? {}) as { content?: unknown };
        const content = typeof bodyObj.content === "string" ? bodyObj.content : "";
        const created: StandInMailMessage = {
          id,
          folder: "drafts",
          subject,
          from: { emailAddress: { name: "Alex", address: workAccount } },
          toRecipients: [],
          receivedDateTime: new Date().toISOString(),
          lastModifiedDateTime: new Date().toISOString(),
          isRead: true,
          isDraft: true,
          hasAttachments: false,
          bodyPreview: content.slice(0, 120),
          body: { contentType: "text", content },
          webLink: `https://outlook.office.com/mail/drafts/id/${id}`,
        };
        messages.unshift(created);
        sendJson(res, 201, created);
        return;
      }

      // Any other Graph route is forbidden.
      forbiddenGraphRequests.push(recorded);
      sendJson(res, 403, { error: { code: "AccessDenied", message: "Forbidden route" } });
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to bind Outlook stand-in");
  const origin = `http://127.0.0.1:${addr.port}`;

  return {
    origin,
    clientId,
    workTenantId,
    account: workAccount,
    accountOid: workOid,
    graphRequests,
    forbiddenGraphRequests,
    tokenRequests,
    issuedAccessTokens,
    issuedRefreshTokens,
    activeAccessTokens,
    activeRefreshTokens,
    messages,
    faults,
    async completeAuthorize(authorizeUrl: string) {
      const first = await fetch(authorizeUrl, { redirect: "manual" });
      const location = first.headers.get("location");
      if (first.status !== 302 || !location) {
        return { status: first.status, body: await first.text() };
      }
      // Replace localhost with 127.0.0.1 so test callbacks never depend on IPv6 resolution.
      const callbackUrl = new URL(location);
      if (callbackUrl.hostname === "localhost") callbackUrl.hostname = "127.0.0.1";
      const second = await fetch(callbackUrl.href, { redirect: "manual" });
      return { status: second.status, body: await second.text() };
    },
    expireAccessTokens() {
      activeAccessTokens.clear();
    },
    revokeAll() {
      activeAccessTokens.clear();
      activeRefreshTokens.clear();
      refreshMetadata.clear();
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
