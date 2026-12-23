import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { OUTLOOK_CONSUMERS_TENANT } from "@shared/outlook";

/**
 * Local disposable Microsoft Entra OAuth 2.0 v2.0 + Microsoft Graph v1.0
 * stand-in server for unit, integration, and Careful live validation tests.
 * Never contacts Microsoft or any real mailbox.
 */

export type StandInAttachment = {
  id: string;
  /** Graph's `@odata.type`: a file, an attached Outlook item, or a link to a cloud file. */
  kind: "fileAttachment" | "itemAttachment" | "referenceAttachment";
  name: string;
  contentType: string | null;
  size: number;
  isInline: boolean;
  /** A file's own bytes, which `$value` answers. */
  bytes?: Buffer;
};

export type StandInMailMessage = {
  id: string;
  /** A folder's key: a well-known name such as `inbox`, or a custom folder's own key. */
  folder: string;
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
  /** Outlook on the web's page for the message; one is made from its id when left out. */
  webLink?: string;
  replyTo?: { emailAddress: { name: string; address: string } }[];
  conversationId?: string;
  internetMessageId?: string;
  flag?: { flagStatus: string };
  categories?: string[];
  attachments?: StandInAttachment[];
  /** MAPI properties saved with the message, by Graph id; a write's answer never returns them. */
  properties?: Record<string, string>;
};

export type StandInFolder = {
  /** Well-known name, or a key for a custom folder. */
  key: string;
  id: string;
  name: string;
  parentKey: string | null;
};

export type StandInRule = {
  id: string;
  displayName: string;
  sequence: number;
  isEnabled: boolean;
  isReadOnly?: boolean;
  conditions: Record<string, unknown>;
  actions: Record<string, unknown>;
};

/** Graph's own fields, only the ones a request may select. */
type GraphRecord = { id: string } & Record<string, unknown>;

export type StandInCalendar = GraphRecord & { events: GraphRecord[] };

/** One mailbox's data: the signed-in person's, or a shared one's. */
export type StandInMailbox = {
  address: string;
  folders: StandInFolder[];
  messages: StandInMailMessage[];
  rules: StandInRule[];
  mailboxSettings: Record<string, unknown>;
  contacts: GraphRecord[];
  calendars: StandInCalendar[];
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
  /** The signed-in mailbox's saved messages across folders (includes newly created drafts). */
  messages: StandInMailMessage[];
  /** The signed-in mailbox, with its folders, inbox rules and settings. */
  mailbox: StandInMailbox;
  /** A shared mailbox the signed-in account has Full Access to. */
  shared: StandInMailbox;
  /** The scope string each issued access token was granted, by token. */
  grantedScopes: Map<string, string>;
  /** Fault injection controls for adverse testing. */
  faults: {
    /** Grant exactly this scope string instead of what the sign-in asked for. */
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
    /** Save a draft without the MAPI property of this Graph id. */
    dropDraftProperty?: string;
    /** Answer reads of a message's source (`$value`) with this status. */
    failSourceStatus?: number;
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

/** Bytes that are not text: a file read as UTF-8 on its way would not come back the same. */
export const AGENDA_PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n%"),
  Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0xff, 0xfe]),
  Buffer.from("\n%%EOF\n"),
]);

/**
 * A message's source as `$value` answers it. In-Reply-To and References come
 * from the MAPI properties behind them, as read from a draft on a real
 * Microsoft 365 mailbox on 2026-11-21 (UCSLabs/mailcraft issue 1814).
 */
export function sourceOf(message: StandInMailMessage): string {
  const properties = message.properties ?? {};
  const list = (people: StandInMailMessage["toRecipients"] | undefined) =>
    (people ?? []).map((entry) => entry.emailAddress.address).join(", ");
  const inReplyTo = properties["String 0x1042"];
  // Exchange folds a long header at its spaces.
  const references = properties["String 0x1039"]?.replaceAll(" ", "\r\n ");
  return [
    `From: ${message.from.emailAddress.address}`,
    `To: ${list(message.toRecipients)}`,
    `Subject: ${message.subject}`,
    ...(references ? [`References: ${references}`] : []),
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: text/${message.body.contentType === "html" ? "html" : "plain"}; charset="utf-8"`,
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(message.body.content, "utf8").toString("base64"),
    "",
  ].join("\r\n");
}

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
  const refreshMetadata = new Map<string, { tenant: string; clientId: string; scope: string }>();
  const pendingCodes = new Map<
    string,
    { tenant: string; clientId: string; redirectUri: string; codeChallenge: string; scope: string }
  >();

  const folderIdOf = (key: string) => `AAMkFolder${key.replace(/[^A-Za-z0-9]/g, "")}=`;
  const makeFolders = (): StandInFolder[] => [
    ...(
      [
        ["inbox", "Inbox"],
        ["drafts", "Drafts"],
        ["sentitems", "Sent Items"],
        ["deleteditems", "Deleted Items"],
        ["archive", "Archive"],
        ["junkemail", "Junk Email"],
        ["outbox", "Outbox"],
      ] as const
    ).map(([key, name]) => ({ key, id: folderIdOf(key), name, parentKey: "msgfolderroot" })),
    // Top of the mailbox's own folders; Recoverable Items sit beside it, never under it.
    {
      key: "msgfolderroot",
      id: folderIdOf("msgfolderroot"),
      name: "Top of Information Store",
      parentKey: null,
    },
    {
      key: "recoverableitems",
      id: folderIdOf("recoverableitems"),
      name: "Recoverable Items",
      parentKey: null,
    },
    {
      key: "recoverableitemsdeletions",
      id: folderIdOf("recoverableitemsdeletions"),
      name: "Deletions",
      parentKey: "recoverableitems",
    },
    {
      key: "recoverableitemspurges",
      id: folderIdOf("recoverableitemspurges"),
      name: "Purges",
      parentKey: "recoverableitems",
    },
    { key: "projects", id: folderIdOf("projects"), name: "Projects", parentKey: "inbox" },
    { key: "trashold", id: folderIdOf("trashold"), name: "Old stuff", parentKey: "deleteditems" },
  ];

  const makeMessages = (account: string): StandInMailMessage[] => [
    {
      id: "AAMkInboxMsg001=",
      folder: "inbox",
      subject: "Q4 Project Sync",
      from: { emailAddress: { name: "Sam Lee", address: "sam@contoso.example" } },
      toRecipients: [{ emailAddress: { name: "Alex", address: account } }],
      ccRecipients: [{ emailAddress: { name: "Taylor", address: "taylor@contoso.example" } }],
      replyTo: [{ emailAddress: { name: "Project desk", address: "projects@contoso.example" } }],
      conversationId: "AAQkAGConversation001=",
      internetMessageId: "<AM0PR04MB0001@eurprd04.prod.outlook.com>",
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
      attachments: [
        {
          id: "AAMkAttachAgenda001=",
          kind: "fileAttachment",
          name: "Agenda.pdf",
          contentType: "application/pdf",
          size: AGENDA_PDF.length,
          isInline: false,
          bytes: AGENDA_PDF,
        },
        {
          id: "AAMkAttachMail001=",
          kind: "itemAttachment",
          name: "Budget thread",
          contentType: null,
          size: 5120,
          isInline: false,
        },
        {
          id: "AAMkAttachLink001=",
          kind: "referenceAttachment",
          name: "Q4 plan.xlsx",
          contentType: null,
          size: 382,
          isInline: false,
        },
      ],
    },
    {
      id: "AAMkDraftMsg001=",
      folder: "drafts",
      subject: "Existing Draft",
      from: { emailAddress: { name: "Alex", address: account } },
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
      from: { emailAddress: { name: "Alex", address: account } },
      toRecipients: [{ emailAddress: { name: "Jordan", address: "jordan@contoso.example" } }],
      conversationId: "AAQkAGConversation002=",
      receivedDateTime: "2026-12-14T11:30:00Z",
      sentDateTime: "2026-12-14T11:30:00Z",
      isRead: true,
      isDraft: false,
      hasAttachments: false,
      bodyPreview: "Looks good from my side.",
      body: { contentType: "text", content: "Looks good from my side." },
    },
  ];

  const SHARED_ADDRESS = "team@contoso.example";
  const makeCalendars = (address: string): StandInCalendar[] => [
    {
      id: "AAMkCalendarOwn=",
      name: "Calendar",
      isDefaultCalendar: true,
      owner: { name: "Alex", address },
      events: [
        {
          id: "e1",
          subject: "Budget review",
          start: { dateTime: "2026-12-21T09:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-21T10:00:00.0000000", timeZone: "UTC" },
          location: { displayName: "Room 4" },
          organizer: { emailAddress: { name: "Sam Lee", address: "sam@contoso.example" } },
          attendees: [
            {
              type: "required",
              status: { response: "accepted", time: "2026-12-16T10:00:00Z" },
              emailAddress: { name: "Jordan Fox", address: "jordan@contoso.example" },
            },
          ],
          responseStatus: { response: "tentativelyAccepted", time: "2026-12-16T10:05:00Z" },
          onlineMeeting: { joinUrl: "https://teams.example/l/meetup-join/budget" },
          webLink: "https://outlook.office365.com/owa/?itemid=e1&exvsurl=1&path=/calendar/item",
          body: { contentType: "text", content: "Bring the Q4 numbers." },
          bodyPreview: "Bring the Q4 numbers.",
          sensitivity: "normal",
          categories: ["Finance"],
          hasAttachments: false,
          isAllDay: false,
          isCancelled: false,
          showAs: "busy",
        },
      ],
    },
    {
      id: "AAMkCalendarTravel=",
      name: "Travel",
      isDefaultCalendar: false,
      owner: { name: "Alex", address },
      events: [
        {
          id: "e2",
          subject: "Train to Utrecht",
          start: { dateTime: "2026-12-21T12:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-21T13:00:00.0000000", timeZone: "UTC" },
          isAllDay: false,
          isCancelled: false,
          showAs: "oof",
        },
      ],
    },
  ];
  const makeContacts = (): GraphRecord[] => [
    {
      id: "c1",
      displayName: "Sam Lee",
      givenName: "Sam",
      surname: "Lee",
      emailAddresses: [{ address: "sam@contoso.example" }],
      companyName: "Contoso",
      jobTitle: "Manager",
      mobilePhone: "+31 6 0000 0001",
      businessPhones: ["+31 20 000 0001"],
      homePhones: [],
      businessAddress: { street: "Stationsplein 1", city: "Utrecht", postalCode: "3511 ED" },
      homeAddress: {},
      birthday: "1985-04-12T11:59:00Z",
      categories: [],
      personalNotes: "Prefers a call before noon.",
    },
    {
      id: "c2",
      displayName: "Riley Chen",
      emailAddresses: [{ address: "riley@fabrikam.example" }],
      companyName: "Fabrikam",
      jobTitle: "CFO",
      mobilePhone: "",
      businessPhones: [],
    },
  ];
  const makeMailbox = (address: string): StandInMailbox => ({
    address,
    contacts: makeContacts(),
    calendars: makeCalendars(address),
    folders: makeFolders(),
    messages: makeMessages(address),
    rules: [],
    mailboxSettings: {
      timeZone: "W. Europe Standard Time",
      language: { locale: "en-US" },
      automaticRepliesSetting: {
        status: "disabled",
        externalAudience: "all",
        internalReplyMessage: "",
        externalReplyMessage: "",
      },
      workingHours: {
        daysOfWeek: ["monday", "tuesday"],
        startTime: "08:00:00",
        endTime: "17:00:00",
      },
    },
  });
  const ownBox = makeMailbox(workAccount);
  const sharedBox = makeMailbox(SHARED_ADDRESS);
  const messages = ownBox.messages;
  const grantedScopes = new Map<string, string>();
  let ruleSeq = 0;
  let folderSeq = 0;
  let moveSeq = 0;

  const faults: OutlookStandIn["faults"] = {};
  let tokenSeq = 0;
  let draftSeq = 0;

  const issueTokens = (
    tenant: string,
    reqClientId: string,
    includeRefresh: boolean,
    isRefresh: boolean,
    granted: string,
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
      refreshMetadata.set(refreshToken, { tenant, clientId: reqClientId, scope: granted });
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

    // Entra returns what was granted, without offline_access.
    const scope =
      faults.grantScopes ??
      granted
        .split(/\s+/)
        .filter((word) => word && word !== "offline_access")
        .join(" ");
    grantedScopes.set(accessToken, scope);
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
        sendJson(res, 200, issueTokens(tenant, pending.clientId, true, false, pending.scope));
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
        // Entra refuses a renewal that asks for a permission the sign-in was never granted.
        const had = new Set(meta.scope.toLowerCase().split(/\s+/).filter(Boolean));
        const asked = (params.scope ?? meta.scope).toLowerCase().split(/\s+/).filter(Boolean);
        if (asked.some((word) => !had.has(word))) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "AADSTS65001: consent" });
          return;
        }
        // Rotate refresh token: invalidate old token and issue a fresh one.
        activeRefreshTokens.delete(refresh);
        refreshMetadata.delete(refresh);
        sendJson(
          res,
          200,
          issueTokens(tenant, meta.clientId, true, true, params.scope ?? meta.scope),
        );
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

      const granted = (grantedScopes.get(bearer) ?? "").toLowerCase().split(/\s+/);
      const deny = () =>
        sendJson(res, 403, { error: { code: "ErrorAccessDenied", message: "Missing permission" } });
      const lacks = (...scopes: string[]) => !scopes.every((scope) => granted.includes(scope));
      const q = url.searchParams;
      const firstQuoted = (text: string | null): string =>
        /'((?:[^']|'')*)'/.exec(text ?? "")?.[1] ?? "";

      if (method === "GET" && pathname === "/v1.0/me") {
        if (lacks("user.read")) return deny();
        sendJson(res, 200, {
          id: workOid,
          displayName: "Alex Doe",
          givenName: "Alex",
          surname: "Doe",
          mail: workAccount,
          userPrincipalName: workAccount,
          jobTitle: "Engineer",
          department: "Platform",
          companyName: "Contoso",
          officeLocation: "Amsterdam",
          mobilePhone: "+31 6 1234 5678",
          businessPhones: ["+31 20 123 4567"],
        });
        return;
      }
      if (method === "GET" && pathname === "/v1.0/users") {
        if (lacks("user.readbasic.all")) return deny();
        const start = firstQuoted(q.get("$filter")).toLowerCase();
        const everyone = [
          {
            id: "u1",
            displayName: "Sam Lee",
            mail: "sam@contoso.example",
            userPrincipalName: "sam@contoso.example",
          },
          {
            id: "u2",
            displayName: "Taylor Kim",
            mail: "taylor@contoso.example",
            userPrincipalName: "taylor@contoso.example",
          },
        ];
        sendJson(res, 200, {
          value: everyone.filter(
            (user) =>
              user.displayName.toLowerCase().startsWith(start) || user.mail.startsWith(start),
          ),
        });
        return;
      }
      if (method === "GET" && pathname === "/v1.0/me/people") {
        if (lacks("people.read")) return deny();
        const search = (q.get("$search") ?? "").replace(/"/g, "").toLowerCase();
        const people = [
          {
            id: "p1",
            displayName: "Sam Lee",
            scoredEmailAddresses: [{ address: "sam@contoso.example", relevanceScore: 9 }],
            jobTitle: "Manager",
            companyName: "Contoso",
            department: "Sales",
            officeLocation: "Utrecht",
          },
          {
            id: "p2",
            displayName: "Jordan Fox",
            scoredEmailAddresses: [{ address: "jordan@contoso.example", relevanceScore: 5 }],
            jobTitle: "Designer",
            companyName: "Contoso",
            department: "Design",
            officeLocation: "Utrecht",
          },
        ];
        sendJson(res, 200, {
          value: people.filter((entry) => entry.displayName.toLowerCase().includes(search)),
        });
        return;
      }

      if (method === "GET" && pathname === "/v1.0/me/outlook/masterCategories") {
        if (lacks("mailboxsettings.readwrite")) return deny();
        sendJson(res, 200, {
          value: [
            { id: "cat1", displayName: "Finance", color: "preset4" },
            { id: "cat2", displayName: "Travel", color: "preset7" },
          ],
        });
        return;
      }

      const routeMatch = /^\/v1\.0\/(?:(me)|users\/([^/]+))\/(.+)$/.exec(pathname);
      if (routeMatch) {
        const isMe = routeMatch[1] === "me";
        const named = isMe ? workAccount : decodeURIComponent(routeMatch[2] as string);
        const box =
          named.toLowerCase() === workAccount.toLowerCase()
            ? ownBox
            : named.toLowerCase() === SHARED_ADDRESS
              ? sharedBox
              : undefined;
        if (!box) {
          sendJson(res, 404, { error: { code: "ErrorInvalidUser", message: "No such mailbox" } });
          return;
        }
        const viaShared = !isMe && box === sharedBox;
        const rest = routeMatch[3] as string;
        const mailDenied = () => lacks(viaShared ? "mail.readwrite.shared" : "mail.readwrite");
        const folderBy = (ref: string) =>
          box.folders.find((folder) => folder.key === ref.toLowerCase() || folder.id === ref);
        const folderJson = (folder: StandInFolder) => ({
          id: folder.id,
          displayName: folder.name,
          parentFolderId: folder.parentKey
            ? (folderBy(folder.parentKey)?.id ?? "")
            : "AAMkFolderRoot=",
          childFolderCount: box.folders.filter((child) => child.parentKey === folder.key).length,
          unreadItemCount: box.messages.filter((msg) => msg.folder === folder.key && !msg.isRead)
            .length,
          totalItemCount: box.messages.filter((msg) => msg.folder === folder.key).length,
        });
        const messageJson = ({
          attachments: _apart,
          properties: _unseen,
          ...msg
        }: StandInMailMessage) => ({
          webLink: `https://outlook.office365.com/owa/?ItemID=${encodeURIComponent(msg.id)}&exvsurl=1&viewmodel=ReadMessageItem`,
          ...msg,
          parentFolderId: folderBy(msg.folder)?.id ?? "",
        });
        // Graph answers a read with the $select fields alone, and a write with the whole message.
        const picked = (record: Record<string, unknown>) => {
          const fields = q.get("$select")?.split(",");
          return Object.fromEntries(
            Object.entries(record).filter(
              ([key]) => !fields || fields.includes(key) || key.startsWith("@odata."),
            ),
          );
        };
        const selected = (msg: StandInMailMessage) => picked(messageJson(msg));
        const notFound = () =>
          sendJson(res, 404, { error: { code: "ErrorItemNotFound", message: "Not found" } });
        const search = (q.get("$search") ?? "").replace(/"/g, "").toLowerCase();
        /** One page of a message list, by Graph's own rules for $search, $skip, $orderby and $filter. */
        const page = (messages: StandInMailMessage[]) => {
          const orderBy = q.get("$orderby");
          const filter = q.get("$filter");
          if (search && (orderBy || q.has("$skip")))
            return sendJson(res, 400, { error: { code: "SearchWithOrderBy" } });
          const sortedBy = orderBy?.split(" ")[0] as
            | "receivedDateTime"
            | "lastModifiedDateTime"
            | undefined;
          if (filter && sortedBy && !filter.startsWith(sortedBy))
            return sendJson(res, 400, { error: { code: "InefficientFilter" } });
          const conversation = filter && /conversationId eq '([^']*)'/.exec(filter)?.[1];
          const skip = Number(q.get("$skip") ?? "0");
          const top = Number(q.get("$top") ?? "10");
          const by = sortedBy ?? "receivedDateTime";
          const found = messages
            .filter((msg) => !conversation || msg.conversationId === conversation)
            .filter(
              (msg) =>
                !search || `${msg.subject} ${msg.bodyPreview}`.toLowerCase().includes(search),
            )
            .sort((a, b) => (b[by] ?? "").localeCompare(a[by] ?? ""));
          return sendJson(res, 200, {
            value: found.slice(skip, skip + top).map(selected),
            ...(found.length > skip + top ? { "@odata.nextLink": `${pathname}?$skiptoken=1` } : {}),
          });
        };
        const addresses = (value: unknown) =>
          (Array.isArray(value) ? value : []).map((entry) => ({
            emailAddress: {
              name: "",
              address: String(
                (entry as { emailAddress?: { address?: unknown } }).emailAddress?.address ?? "",
              ),
            },
          }));
        const newDraft = (fields: Partial<StandInMailMessage>): StandInMailMessage => {
          draftSeq += 1;
          const id = `AAMkDraftCreated${draftSeq}=`;
          const content = fields.body?.content ?? "";
          return {
            id,
            folder: "drafts",
            subject: "",
            from: { emailAddress: { name: "Alex", address: box.address } },
            toRecipients: [],
            receivedDateTime: new Date().toISOString(),
            lastModifiedDateTime: new Date().toISOString(),
            isRead: true,
            isDraft: true,
            hasAttachments: false,
            bodyPreview: content.slice(0, 120),
            body: { contentType: "text", content },
            webLink: `https://outlook.office.com/mail/drafts/id/${id}`,
            ...fields,
          };
        };
        const payload = (parsedBody ?? {}) as Record<string, unknown>;

        // Folders
        if (/^mailFolders(?:\/|$)/.test(rest) || /^messages(?:\/|$)/.test(rest)) {
          if (mailDenied()) return deny();
        }
        if (method === "GET" && rest === "mailFolders") {
          const top = Number(q.get("$top") ?? "50");
          sendJson(res, 200, {
            value: box.folders
              .filter((folder) => folder.parentKey === "msgfolderroot")
              .slice(0, top)
              .map(folderJson),
          });
          return;
        }
        const folderMatch = /^mailFolders\/([^/]+)$/.exec(rest);
        if ((method === "GET" || method === "PATCH") && folderMatch) {
          const folder = folderBy(decodeURIComponent(folderMatch[1] as string));
          if (!folder) {
            sendJson(res, 404, {
              error: { code: "ErrorItemNotFound", message: "Folder not found" },
            });
            return;
          }
          if (method === "PATCH") folder.name = String(payload.displayName ?? folder.name);
          sendJson(res, 200, folderJson(folder));
          return;
        }
        const childMatch = /^mailFolders\/([^/]+)\/childFolders$/.exec(rest);
        if (childMatch) {
          const parent = folderBy(decodeURIComponent(childMatch[1] as string));
          if (!parent) {
            sendJson(res, 404, {
              error: { code: "ErrorItemNotFound", message: "Folder not found" },
            });
            return;
          }
          if (method === "GET") {
            sendJson(res, 200, {
              value: box.folders
                .filter((folder) => folder.parentKey === parent.key)
                .map(folderJson),
            });
            return;
          }
          if (method === "POST") {
            folderSeq += 1;
            const created: StandInFolder = {
              key: `custom${folderSeq}`,
              id: `AAMkFolderCustom${folderSeq}=`,
              name: String(payload.displayName ?? ""),
              parentKey: parent.key,
            };
            box.folders.push(created);
            sendJson(res, 201, folderJson(created));
            return;
          }
        }
        if (method === "POST" && rest === "mailFolders") {
          folderSeq += 1;
          const created: StandInFolder = {
            key: `custom${folderSeq}`,
            id: `AAMkFolderCustom${folderSeq}=`,
            name: String(payload.displayName ?? ""),
            parentKey: "msgfolderroot",
          };
          box.folders.push(created);
          sendJson(res, 201, folderJson(created));
          return;
        }
        const listMatch = /^mailFolders\/([^/]+)\/messages$/.exec(rest);
        if (method === "GET" && listMatch) {
          const folder = folderBy(decodeURIComponent(listMatch[1] as string));
          if (!folder) {
            sendJson(res, 404, {
              error: { code: "ErrorItemNotFound", message: "Folder not found" },
            });
            return;
          }
          page(box.messages.filter((msg) => msg.folder === folder.key));
          return;
        }
        if (method === "GET" && rest === "messages") {
          page(box.messages);
          return;
        }

        // Inbox rules
        if (/^mailFolders\/inbox\/messageRules/.test(rest)) {
          if (lacks("mailboxsettings.readwrite") || (viaShared && mailDenied())) return deny();
          if (method === "GET" && rest === "mailFolders/inbox/messageRules") {
            sendJson(res, 200, { value: box.rules });
            return;
          }
          const actions = (payload.actions ?? {}) as Record<string, unknown>;
          const unsafe = [
            "forwardTo",
            "forwardAsAttachmentTo",
            "redirectTo",
            "copyToFolder",
            "delete",
            "permanentDelete",
          ];
          if (unsafe.some((key) => Object.hasOwn(actions, key))) {
            forbiddenGraphRequests.push(recorded);
            sendJson(res, 400, { error: { code: "ErrorInvalidRuleAction" } });
            return;
          }
          if (method === "POST" && rest === "mailFolders/inbox/messageRules") {
            ruleSeq += 1;
            const rule: StandInRule = {
              id: `AQMkRule${ruleSeq}=`,
              displayName: String(payload.displayName ?? ""),
              sequence: Number(payload.sequence ?? 1),
              isEnabled: payload.isEnabled !== false,
              conditions: (payload.conditions ?? {}) as Record<string, unknown>,
              actions,
            };
            box.rules.push(rule);
            sendJson(res, 201, rule);
            return;
          }
          const ruleMatch = /^mailFolders\/inbox\/messageRules\/([^/]+)$/.exec(rest);
          const at = box.rules.findIndex(
            (rule) => rule.id === decodeURIComponent(ruleMatch?.[1] ?? ""),
          );
          const rule = box.rules[at];
          if (ruleMatch && !rule) {
            notFound();
            return;
          }
          if (method === "GET" && rule) {
            sendJson(res, 200, rule);
            return;
          }
          if (method === "PATCH" && rule) {
            // Graph replaces conditions and actions whole when a request names them.
            Object.assign(rule, payload);
            sendJson(res, 200, rule);
            return;
          }
          if (method === "DELETE" && rule) {
            box.rules.splice(at, 1);
            res.writeHead(204);
            res.end();
            return;
          }
        }

        // Messages
        if (method === "POST" && rest === "messages") {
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
          const headers = (payload.internetMessageHeaders ?? []) as { name?: string }[];
          if (headers.some((header) => !/^x-/i.test(header.name ?? ""))) {
            sendJson(res, 400, { error: { code: "InvalidInternetMessageHeader" } });
            return;
          }
          const bodyObj = (payload.body ?? {}) as { content?: unknown; contentType?: unknown };
          const properties = (
            (payload.singleValueExtendedProperties ?? []) as { id: string; value: string }[]
          ).filter((property) => property.id !== faults.dropDraftProperty);
          const created = newDraft({
            ...(properties.length > 0
              ? { properties: Object.fromEntries(properties.map(({ id, value }) => [id, value])) }
              : {}),
            subject: typeof payload.subject === "string" ? payload.subject : "",
            toRecipients: addresses(payload.toRecipients),
            ccRecipients: addresses(payload.ccRecipients),
            body: {
              contentType: String(bodyObj.contentType).toLowerCase() === "html" ? "html" : "text",
              content: typeof bodyObj.content === "string" ? bodyObj.content : "",
            },
          });
          box.messages.unshift(created);
          sendJson(res, 201, messageJson(created));
          return;
        }
        const attachmentMatch = /^messages\/([^/]+)\/attachments(?:\/([^/]+)(\/\$value)?)?$/.exec(
          rest,
        );
        if (method === "GET" && attachmentMatch) {
          const [messageId, attachmentId] = [attachmentMatch[1], attachmentMatch[2]].map((part) =>
            decodeURIComponent(part ?? ""),
          );
          const message = box.messages.find((msg) => msg.id === messageId);
          const attachments = message?.attachments ?? [];
          const json = ({ kind, bytes: _apart, ...facts }: StandInAttachment) =>
            picked({ "@odata.type": `#microsoft.graph.${kind}`, ...facts });
          if (message && !attachmentId) {
            sendJson(res, 200, { value: attachments.map(json) });
            return;
          }
          const one = attachments.find((attachment) => attachment.id === attachmentId);
          if (!one) {
            notFound();
          } else if (attachmentMatch[3]) {
            res.writeHead(200, { "content-type": "application/octet-stream" });
            res.end(one.bytes ?? Buffer.alloc(0));
          } else {
            sendJson(res, 200, json(one));
          }
          return;
        }
        const sourceMatch = /^messages\/([^/]+)\/\$value$/.exec(rest);
        if (method === "GET" && sourceMatch) {
          const id = decodeURIComponent(sourceMatch[1] as string);
          const found = box.messages.find((msg) => msg.id === id);
          if (faults.failSourceStatus !== undefined) {
            sendJson(res, faults.failSourceStatus, { error: { code: "Unavailable" } });
          } else if (!found) {
            notFound();
          } else {
            res.writeHead(200, { "content-type": "text/plain" });
            res.end(sourceOf(found));
          }
          return;
        }
        const messageMatch =
          /^messages\/([^/]+)(?:\/(move|createReply|createReplyAll|createForward))?$/.exec(rest);
        if (messageMatch) {
          const id = decodeURIComponent(messageMatch[1] as string);
          const action = messageMatch[2];
          const found = box.messages.find((msg) => msg.id === id);
          if (method === "GET" && !action) {
            if (faults.oversizedNextRead) {
              faults.oversizedNextRead = false;
              sendJson(res, 200, {
                id,
                subject: "Huge",
                body: { contentType: "text", content: "x".repeat(600 * 1024) },
              });
              return;
            }
            if (!found) {
              sendJson(res, 404, { error: { code: "ErrorItemNotFound", message: "Not found" } });
              return;
            }
            sendJson(res, 200, selected(found));
            return;
          }
          if (method === "PATCH" && !action) {
            if (!found) {
              sendJson(res, 404, { error: { code: "ErrorItemNotFound", message: "Not found" } });
              return;
            }
            if (typeof payload.subject === "string") found.subject = payload.subject;
            if (typeof payload.isRead === "boolean") found.isRead = payload.isRead;
            if (payload.flag) found.flag = payload.flag as { flagStatus: string };
            if (Array.isArray(payload.categories))
              found.categories = payload.categories as string[];
            if (payload.toRecipients) found.toRecipients = addresses(payload.toRecipients);
            if (payload.ccRecipients) found.ccRecipients = addresses(payload.ccRecipients);
            if (payload.body) {
              const next = payload.body as { contentType?: unknown; content?: unknown };
              found.body = {
                contentType: String(next.contentType).toLowerCase() === "html" ? "html" : "text",
                content: String(next.content ?? ""),
              };
              found.bodyPreview = found.body.content.slice(0, 120);
            }
            sendJson(res, 200, messageJson(found));
            return;
          }
          if (method === "POST" && action === "move") {
            const target = folderBy(String(payload.destinationId ?? ""));
            if (!found || !target) {
              sendJson(res, 404, { error: { code: "ErrorItemNotFound", message: "Not found" } });
              return;
            }
            // A move makes a new copy with a new id.
            moveSeq += 1;
            const moved = {
              ...found,
              id: `${id.replace(/=+$/, "")}M${moveSeq}=`,
              folder: target.key,
            };
            box.messages.splice(box.messages.indexOf(found), 1, moved);
            sendJson(res, 201, messageJson(moved));
            return;
          }
          if (
            method === "POST" &&
            found &&
            (action === "createReply" || action === "createReplyAll")
          ) {
            const everyone =
              action === "createReplyAll"
                ? [found.from, ...found.toRecipients, ...(found.ccRecipients ?? [])]
                : [found.from];
            const comment = String(payload.comment ?? "");
            const draft = newDraft({
              subject: `RE: ${found.subject}`,
              toRecipients: everyone,
              body: { contentType: "text", content: comment },
            });
            box.messages.unshift(draft);
            sendJson(res, 201, messageJson(draft));
            return;
          }
          if (method === "POST" && found && action === "createForward") {
            const draft = newDraft({
              subject: `FW: ${found.subject}`,
              toRecipients: addresses(payload.toRecipients),
              body: { contentType: "text", content: String(payload.comment ?? "") },
            });
            box.messages.unshift(draft);
            sendJson(res, 201, messageJson(draft));
            return;
          }
        }

        // Contacts, calendar, mailbox settings
        const contactMatch = /^contacts(?:\/([^/]+))?$/.exec(rest);
        if (method === "GET" && contactMatch) {
          if (lacks(viaShared ? "contacts.read.shared" : "contacts.read")) return deny();
          if (contactMatch[1]) {
            const id = decodeURIComponent(contactMatch[1]);
            const contact = box.contacts.find((entry) => entry.id === id);
            if (contact) sendJson(res, 200, picked(contact));
            else notFound();
            return;
          }
          const start = firstQuoted(q.get("$filter")).toLowerCase();
          sendJson(res, 200, {
            value: box.contacts
              .filter((entry) => String(entry.displayName).toLowerCase().startsWith(start))
              .map(picked),
          });
          return;
        }
        const viewMatch = /^(?:calendars\/([^/]+)\/)?calendarView$/.exec(rest);
        const eventMatch = /^events\/([^/]+)$/.exec(rest);
        if (method === "GET" && (rest === "calendars" || viewMatch || eventMatch)) {
          if (lacks(viaShared ? "calendars.read.shared" : "calendars.read")) return deny();
          if (rest === "calendars") {
            sendJson(res, 200, {
              value: box.calendars.map(({ events: _apart, ...calendar }) => picked(calendar)),
            });
            return;
          }
          if (eventMatch) {
            const id = decodeURIComponent(eventMatch[1] as string);
            const event = box.calendars.flatMap((entry) => entry.events).find((e) => e.id === id);
            if (event) sendJson(res, 200, picked(event));
            else notFound();
            return;
          }
          const named = viewMatch?.[1] ? decodeURIComponent(viewMatch[1]) : undefined;
          const calendar = box.calendars.find((entry) =>
            named ? entry.id === named : entry.isDefaultCalendar,
          );
          const from = q.get("startDateTime");
          const to = q.get("endDateTime");
          if (!calendar || !from || !to) {
            sendJson(res, 400, { error: { code: "ErrorInvalidRequest" } });
            return;
          }
          const at = (value: unknown) => String((value as { dateTime?: string }).dateTime);
          sendJson(res, 200, {
            value: calendar.events
              .filter(
                (event) =>
                  at(event.start) < to.replace("Z", "") && at(event.end) > from.replace("Z", ""),
              )
              .map(picked),
          });
          return;
        }
        if (method === "POST" && rest === "calendar/getSchedule") {
          if (lacks(viaShared ? "calendars.read.shared" : "calendars.read")) return deny();
          const schedules = Array.isArray(payload.schedules) ? (payload.schedules as string[]) : [];
          sendJson(res, 200, {
            value: schedules.map((scheduleId) => ({
              scheduleId,
              availabilityView: "0022",
              scheduleItems: [
                {
                  status: "busy",
                  start: { dateTime: "2026-12-21T09:00:00.0000000", timeZone: "UTC" },
                  end: { dateTime: "2026-12-21T10:00:00.0000000", timeZone: "UTC" },
                },
              ],
            })),
          });
          return;
        }
        if (rest === "mailboxSettings" && (method === "GET" || method === "PATCH")) {
          if (lacks("mailboxsettings.readwrite") || (viaShared && mailDenied())) return deny();
          if (method === "PATCH") {
            const next = (payload.automaticRepliesSetting ?? {}) as Record<string, unknown>;
            box.mailboxSettings.automaticRepliesSetting = {
              ...(box.mailboxSettings.automaticRepliesSetting as Record<string, unknown>),
              ...next,
            };
          }
          sendJson(res, 200, box.mailboxSettings);
          return;
        }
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
    mailbox: ownBox,
    shared: sharedBox,
    grantedScopes,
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
