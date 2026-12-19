import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isValidOutlookClientId,
  isValidOutlookTenantId,
  OUTLOOK_AREAS,
  OUTLOOK_CONSUMERS_TENANT,
  outlookCreateDraftInputSchema,
  outlookListMailInputSchema,
  outlookReadMailInputSchema,
  outlookRunsFor,
  outlookScopesFor,
  parseOutlookRuns,
} from "@shared/outlook";
import { afterEach, describe, expect, it } from "vitest";
import {
  type OutlookStandIn,
  startOutlookStandIn,
} from "../../../../../tests/helpers/outlookStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { localMcpServers } from "../../../homeMove/wiring";
import { IntegrationOutcomeUnknown } from "../../binding";
import { OutlookBridge } from "./outlookBridge";
import {
  executeOutlookGraph,
  OutlookGraphError,
  OutlookInvalidInputError,
  OutlookUnauthorizedError,
  sanitizeOutlookBody,
  verifyOutlookMailboxAccess,
} from "./outlookGraph";
import {
  OutlookSignInError,
  outlookAuthorityOf,
  parseOutlookIdentity,
  signInToOutlook,
  validateOutlookScopes,
} from "./outlookSignIn";
import { OutlookSignInStore } from "./outlookStore";

/**
 * Unit tests for the local Outlook read-and-draft connector:
 * - Single work tenant and personal /consumers authority validation
 * - PKCE S256 + state public-client sign-in, scope enforcement (never Mail.Send),
 *   exact `http://localhost:<port>` redirect URI matching Entra rules, and
 *   tenant/account identity binding
 * - Fixed Microsoft Graph v1.0 /me route allowlist, HTML sanitization, bounds,
 *   recipient-free draft creation, and fail-closed uncertain write handling
 * - 0600 metadata store persistence with zero tokens written
 * - Home move skips built-in Outlook rows when checking external local MCP programs.
 */

const WORK_TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

/** A work sign-in granted every area, the way the stand-in grants what setup asks for. */
const ACCESS = {
  account: "alex@contoso.example",
  mailboxType: "work" as const,
  scopes: outlookScopesFor(OUTLOOK_AREAS, "work").map((scope) => scope.toLowerCase()),
  areas: [...OUTLOOK_AREAS],
  mailboxes: [] as string[],
};
const NO_AREAS = { areas: [], mailboxes: [] };

const standIns: OutlookStandIn[] = [];
afterEach(async () => {
  while (standIns.length > 0) {
    await standIns.pop()?.close();
  }
});

describe("Outlook shared configuration and strict schemas", () => {
  it("accepts single work tenant IDs and personal accounts, and rejects multi-tenant shortcuts or URL injection", () => {
    expect(isValidOutlookTenantId(WORK_TENANT)).toBe(true);
    expect(isValidOutlookTenantId("contoso.onmicrosoft.com")).toBe(true);
    expect(isValidOutlookTenantId("common")).toBe(false);
    expect(isValidOutlookTenantId("organizations")).toBe(false);
    expect(isValidOutlookTenantId("consumers")).toBe(false);
    expect(isValidOutlookTenantId(`${WORK_TENANT}/../common`)).toBe(false);
    expect(isValidOutlookTenantId("https://login.microsoftonline.com/common")).toBe(false);
    expect(isValidOutlookClientId(CLIENT_ID)).toBe(true);
    expect(isValidOutlookClientId("not-a-guid")).toBe(false);

    const workRuns = outlookRunsFor({ mailboxType: "work", tenantId: WORK_TENANT });
    expect(workRuns).toBe(`infinitary-outlook-mcp --tenant ${WORK_TENANT}`);
    expect(parseOutlookRuns(workRuns)).toEqual({
      mailboxType: "work",
      tenantId: WORK_TENANT,
      ...NO_AREAS,
    });

    const personalRuns = outlookRunsFor({ mailboxType: "personal" });
    expect(personalRuns).toBe("infinitary-outlook-mcp --personal");
    expect(parseOutlookRuns(personalRuns)).toEqual({
      mailboxType: "personal",
      tenantId: "consumers",
      ...NO_AREAS,
    });

    expect(parseOutlookRuns("infinitary-outlook-mcp --tenant common")).toBeUndefined();
    expect(
      parseOutlookRuns(`infinitary-outlook-mcp --tenant ${WORK_TENANT} --extra`),
    ).toBeUndefined();
  });

  it("enforces bounded list_mail, strict Graph message IDs, and create_draft recipients", () => {
    expect(outlookListMailInputSchema.parse({})).toEqual({
      folder: "inbox",
      limit: 10,
      skip: 0,
    });
    expect(outlookListMailInputSchema.safeParse({ folder: "../sendMail" }).success).toBe(false);
    expect(outlookListMailInputSchema.safeParse({ folder: "inbox", limit: 26 }).success).toBe(
      false,
    );
    expect(
      outlookListMailInputSchema.safeParse({ folder: "inbox", mailbox: "shared@contoso.com" })
        .success,
    ).toBe(true);
    expect(
      outlookListMailInputSchema.safeParse({ folder: "inbox", mailbox: "../users/other" }).success,
    ).toBe(false);

    expect(outlookReadMailInputSchema.safeParse({ message_id: "AAMkInboxMsg001=" }).success).toBe(
      true,
    );
    for (const bad of [
      "../sendMail",
      "AAMk001/attachments",
      "AAMk001?foo=bar",
      "AAMk001#frag",
      "AAMk001%2Fsend",
      "users/other@contoso.com/messages/1",
      "",
    ]) {
      expect(outlookReadMailInputSchema.safeParse({ message_id: bad }).success, bad).toBe(false);
    }

    expect(
      outlookCreateDraftInputSchema.safeParse({ subject: "Follow-up", body: "Plain text body." })
        .success,
    ).toBe(true);
    expect(
      outlookCreateDraftInputSchema.safeParse({
        subject: "Hi",
        body: "Text",
        to: ["a@b.com"],
        cc: ["c@d.com"],
        bcc: ["e@f.com"],
      }).success,
    ).toBe(true);
    for (const forbidden of [
      { subject: "Hi", body: "Text", toRecipients: [{ emailAddress: { address: "a@b.com" } }] },
      { subject: "Hi", body: "Text", ccRecipients: [] },
      { subject: "Hi", body: "Text", bccRecipients: [] },
      { subject: "Hi", body: "Text", to: ["not an address"] },
      { subject: "Hi", body: "Text", to: Array.from({ length: 26 }, (_, i) => `a${i}@b.com`) },
      { subject: "Hi", body: "Text", attachments: [{ name: "a.txt" }] },
      { subject: "Hi", body: "Text", send: true },
      { subject: "Line1\nLine2", body: "Text" },
      { subject: "Hi", body: "" },
    ]) {
      expect(
        outlookCreateDraftInputSchema.safeParse(forbidden).success,
        JSON.stringify(forbidden),
      ).toBe(false);
    }
  });
});

describe("Outlook OAuth PKCE, scope checks, and account binding", () => {
  it("builds strict Microsoft v2.0 authorities and validates scopes (never Mail.Send)", () => {
    expect(outlookAuthorityOf({ mailboxType: "work", tenantId: WORK_TENANT })).toEqual({
      authority: `https://login.microsoftonline.com/${WORK_TENANT}/oauth2/v2.0`,
      authorizeEndpoint: `https://login.microsoftonline.com/${WORK_TENANT}/oauth2/v2.0/authorize`,
      tokenEndpoint: `https://login.microsoftonline.com/${WORK_TENANT}/oauth2/v2.0/token`,
    });
    expect(outlookAuthorityOf({ mailboxType: "personal", tenantId: "consumers" })).toEqual({
      authority: "https://login.microsoftonline.com/consumers/oauth2/v2.0",
      authorizeEndpoint: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
      tokenEndpoint: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    });
    expect(() =>
      outlookAuthorityOf({ mailboxType: "work", tenantId: WORK_TENANT }, "http://evil.example.com"),
    ).toThrow(OutlookSignInError);

    expect(
      validateOutlookScopes(
        "openid profile offline_access https://graph.microsoft.com/Mail.Read Mail.ReadWrite",
      ),
    ).toEqual(["openid", "profile", "offline_access", "mail.read", "mail.readwrite"]);

    expect(() =>
      validateOutlookScopes("openid offline_access Mail.Read Mail.ReadWrite Mail.Send"),
    ).toThrow(/Mail\.Send/);
    expect(() =>
      validateOutlookScopes("openid offline_access Mail.Read.Shared Mail.ReadWrite"),
    ).toThrow(/shared/i);
    expect(() => validateOutlookScopes("openid offline_access Mail.ReadWrite.All")).toThrow(
      /does not use/i,
    );
    expect(() => validateOutlookScopes("openid offline_access Mail.Read")).toThrow(
      /Mail\.ReadWrite/,
    );
  });

  it("binds tenant and account identity and fails closed on tenant, client, or account mismatch", () => {
    const jwt = (payload: Record<string, unknown>) =>
      `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(
        JSON.stringify(payload),
      ).toString("base64url")}.sig`;

    const workToken = jwt({
      aud: CLIENT_ID,
      tid: WORK_TENANT,
      oid: "oid-1",
      preferred_username: "alex@contoso.example",
    });
    expect(
      parseOutlookIdentity(workToken, {
        clientId: CLIENT_ID,
        mailboxType: "work",
        tenantId: WORK_TENANT,
      }),
    ).toEqual({
      boundTenantId: WORK_TENANT,
      accountId: "oid-1",
      account: "alex@contoso.example",
    });

    // Wrong tenant for work
    expect(() =>
      parseOutlookIdentity(
        jwt({
          aud: CLIENT_ID,
          tid: OUTLOOK_CONSUMERS_TENANT,
          oid: "oid-1",
          preferred_username: "alex@outlook.com",
        }),
        { clientId: CLIENT_ID, mailboxType: "work", tenantId: WORK_TENANT },
      ),
    ).toThrow(/personal account/);

    // Account switch on renewal
    expect(() =>
      parseOutlookIdentity(
        jwt({
          aud: CLIENT_ID,
          tid: WORK_TENANT,
          oid: "oid-other",
          preferred_username: "other@contoso.example",
        }),
        {
          clientId: CLIENT_ID,
          mailboxType: "work",
          tenantId: WORK_TENANT,
          boundTenantId: WORK_TENANT,
          accountId: "oid-1",
        },
      ),
    ).toThrow(/different account/);

    // Wrong or missing audience
    expect(() =>
      parseOutlookIdentity(
        jwt({
          aud: "99999999-9999-9999-9999-999999999999",
          tid: WORK_TENANT,
          oid: "oid-1",
          preferred_username: "alex@contoso.example",
        }),
        { clientId: CLIENT_ID, mailboxType: "work", tenantId: WORK_TENANT },
      ),
    ).toThrow(/another client ID/);
    expect(() =>
      parseOutlookIdentity(
        jwt({
          tid: WORK_TENANT,
          oid: "oid-1",
          preferred_username: "alex@contoso.example",
        }),
        { clientId: CLIENT_ID, mailboxType: "work", tenantId: WORK_TENANT },
      ),
    ).toThrow(/another client ID/);
  });

  it("completes loopback PKCE S256 sign-in for work and personal accounts without a client secret, and rejects Mail.Send grants", async () => {
    const standIn = await startOutlookStandIn({ workTenantId: WORK_TENANT, clientId: CLIENT_ID });
    standIns.push(standIn);

    const work = await signInToOutlook({
      name: "Outlook",
      config: { mailboxType: "work", tenantId: WORK_TENANT, ...NO_AREAS },
      clientId: CLIENT_ID,
      authBaseUrl: standIn.origin,
      signal: AbortSignal.timeout(10_000),
      now: () => 1_700_000_000_000,
      open: async (url) => {
        const res = await standIn.completeAuthorize(url);
        expect(res.status).toBe(200);
      },
    });
    expect(work.identity.account).toBe(standIn.account);
    expect(work.identity.boundTenantId).toBe(WORK_TENANT);
    expect(work.refreshToken).toBeTruthy();
    expect(standIn.tokenRequests[0]?.params.client_secret).toBeUndefined();
    expect(standIn.tokenRequests[0]?.params.code_verifier).toBeTruthy();
    expect(standIn.tokenRequests[0]?.params.redirect_uri).toMatch(/^http:\/\/localhost:\d+$/);

    // Personal /consumers flow
    const personal = await signInToOutlook({
      name: "Outlook Personal",
      config: { mailboxType: "personal", tenantId: "consumers", ...NO_AREAS },
      clientId: CLIENT_ID,
      authBaseUrl: standIn.origin,
      signal: AbortSignal.timeout(10_000),
      now: () => 1_700_000_000_000,
      open: async (url) => {
        const res = await standIn.completeAuthorize(url);
        expect(res.status).toBe(200);
      },
    });
    expect(personal.identity.boundTenantId).toBe(OUTLOOK_CONSUMERS_TENANT);
    expect(personal.identity.account).toBe("alex.personal@outlook.example");

    // Reject if server ever grants Mail.Send
    standIn.faults.grantScopes = "openid profile offline_access Mail.Read Mail.ReadWrite Mail.Send";
    await expect(
      signInToOutlook({
        name: "Outlook",
        config: { mailboxType: "work", tenantId: WORK_TENANT, ...NO_AREAS },
        clientId: CLIENT_ID,
        authBaseUrl: standIn.origin,
        signal: AbortSignal.timeout(10_000),
        now: () => 1_700_000_000_000,
        open: async (url) => {
          await standIn.completeAuthorize(url);
        },
      }),
    ).rejects.toThrow(/Mail\.Send/);
  });
});

describe("Outlook fixed Graph v1.0 /me client", () => {
  it("lists inbox/drafts/sentitems, reads with HTML sanitization, and saves drafts with recipients and never sends", async () => {
    const standIn = await startOutlookStandIn();
    standIns.push(standIn);
    const issued = await signInToOutlook({
      name: "Outlook",
      config: { mailboxType: "work", tenantId: standIn.workTenantId, ...NO_AREAS },
      clientId: standIn.clientId,
      authBaseUrl: standIn.origin,
      signal: AbortSignal.timeout(10_000),
      now: Date.now,
      open: async (url) => {
        await standIn.completeAuthorize(url);
      },
    });
    const token = issued.accessToken;
    await verifyOutlookMailboxAccess(token, { graphBaseUrl: standIn.origin });

    const inbox = JSON.parse(
      await executeOutlookGraph("list_mail", { folder: "inbox", limit: 5 }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ) as { folder: string; count: number; messages: { id: string; subject: string }[] };
    expect(inbox.folder).toBe("inbox");
    expect(inbox.count).toBe(1);
    expect(inbox.messages[0]?.id).toBe("AAMkInboxMsg001=");

    const sent = JSON.parse(
      await executeOutlookGraph("list_mail", { folder: "sentitems", limit: 5 }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ) as { folder: string; count: number };
    expect(sent.folder).toBe("sentitems");
    expect(sent.count).toBe(1);

    const read = JSON.parse(
      await executeOutlookGraph("read_mail", { message_id: "AAMkInboxMsg001=" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ) as { id: string; body: string; hasAttachments: boolean };
    expect(read.id).toBe("AAMkInboxMsg001=");
    expect(read.body).toContain("Agenda: Q4 timeline & review.");
    expect(read.body).not.toContain("<script>");
    expect(read.body).not.toContain("alert(");

    const draft = JSON.parse(
      await executeOutlookGraph(
        "create_draft",
        { subject: "Pilot draft", body: "Saved for review.", to: ["sam@contoso.example"] },
        token,
        { graphBaseUrl: standIn.origin, access: ACCESS },
      ),
    ) as { id: string; isDraft: boolean; to: string[] };
    expect(draft.isDraft).toBe(true);
    expect(draft.to).toEqual(["sam@contoso.example"]);
    expect(draft.id).toMatch(/^AAMkDraftCreated/);

    // The Graph POST saves a draft with the given recipient and never sends.
    const postReq = standIn.graphRequests.find(
      (req) => req.method === "POST" && req.url === "/v1.0/me/messages",
    );
    expect(postReq?.body).toEqual({
      subject: "Pilot draft",
      body: { contentType: "Text", content: "Saved for review." },
      toRecipients: [{ emailAddress: { address: "sam@contoso.example" } }],
      ccRecipients: [],
      bccRecipients: [],
    });
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("throws IntegrationOutcomeUnknown on dropped or 503 draft writes, OutlookUnauthorizedError on 401, and rejects oversized or invalid requests", async () => {
    const standIn = await startOutlookStandIn();
    standIns.push(standIn);
    const issued = await signInToOutlook({
      name: "Outlook",
      config: { mailboxType: "work", tenantId: standIn.workTenantId, ...NO_AREAS },
      clientId: standIn.clientId,
      authBaseUrl: standIn.origin,
      signal: AbortSignal.timeout(10_000),
      now: Date.now,
      open: async (url) => {
        await standIn.completeAuthorize(url);
      },
    });
    const token = issued.accessToken;

    // Invalid inputs rejected before any HTTP call
    const beforeCount = standIn.graphRequests.length;
    await expect(
      executeOutlookGraph(
        "create_draft",
        { subject: "No", body: "Nope", toRecipients: [{ emailAddress: { address: "x@y.com" } }] },
        token,
        { graphBaseUrl: standIn.origin, access: ACCESS },
      ),
    ).rejects.toThrow(OutlookInvalidInputError);
    await expect(
      executeOutlookGraph("send_mail" as never, { subject: "No", body: "Nope" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ).rejects.toThrow(OutlookInvalidInputError);
    expect(standIn.graphRequests.length).toBe(beforeCount);

    // Oversized Graph read rejected
    standIn.faults.oversizedNextRead = true;
    await expect(
      executeOutlookGraph("read_mail", { message_id: "AAMkInboxMsg001=" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ).rejects.toThrow(OutlookGraphError);

    // Uncertain draft write: socket drop
    standIn.faults.dropNextDraft = true;
    await expect(
      executeOutlookGraph("create_draft", { subject: "Drop", body: "Test" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ).rejects.toThrow(IntegrationOutcomeUnknown);

    // Uncertain draft write: 503
    standIn.faults.failNextDraftStatus = 503;
    await expect(
      executeOutlookGraph("create_draft", { subject: "503", body: "Test" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ).rejects.toThrow(IntegrationOutcomeUnknown);

    // Expired access token -> 401
    standIn.expireAccessTokens();
    await expect(
      executeOutlookGraph("list_mail", { folder: "inbox" }, token, {
        graphBaseUrl: standIn.origin,
        access: ACCESS,
      }),
    ).rejects.toThrow(OutlookUnauthorizedError);

    expect(sanitizeOutlookBody("<p>Hi</p><script>bad()</script>", "html")).toBe("Hi");
  });
});

describe("OutlookSignInStore persistence and file mode", () => {
  it("skips built-in Outlook rows in home-move local MCP program checks while keeping external programs", () => {
    expect(
      localMcpServers([
        {
          kind: "mcp",
          name: "Outlook",
          runs: outlookRunsFor({ mailboxType: "work", tenantId: WORK_TENANT }),
        },
        {
          kind: "mcp",
          name: "Outlook Personal",
          runs: outlookRunsFor({ mailboxType: "personal" }),
        },
        {
          kind: "mcp",
          name: "Notes",
          runs: "node /usr/local/bin/notes-mcp.js",
        },
      ]),
    ).toEqual([{ name: "Notes", program: "node" }]);
  });

  it("writes 0600 metadata without secrets and leaves unreadable files intact", () => {
    const dir = scratchDir("outlook-store-");
    const store = new OutlookSignInStore(dir);
    expect(store.read()).toEqual([]);

    const record = {
      id: "mcp-outlook",
      mailboxType: "work" as const,
      tenantId: WORK_TENANT,
      boundTenantId: WORK_TENANT,
      accountId: "oid-1",
      account: "alex@contoso.example",
      clientId: CLIENT_ID,
      authority: `https://login.microsoftonline.com/${WORK_TENANT}/oauth2/v2.0`,
      tokenEndpoint: `https://login.microsoftonline.com/${WORK_TENANT}/oauth2/v2.0/token`,
      key: "sec-ref-1",
      scopes: ["openid", "profile", "offline_access", "mail.read", "mail.readwrite"],
      signedInAt: 1_700_000_000_000,
    };
    store.write([record]);

    const file = join(dir, "outlook-sign-ins.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("refresh_token");
    expect(store.read()).toEqual([record]);

    // Corrupted file reads as undefined so a build never clobbers unknown records
    chmodSync(file, 0o600);
    writeFileSync(file, "{bad json", { mode: 0o600 });
    expect(store.read()).toBeUndefined();
  });
});

describe("OutlookBridge reads a row's ticked areas from its runs line", () => {
  it("refuses an unticked area's actions and shared mailboxes, with no Graph request, though Microsoft granted every permission", async () => {
    const standIn = await startOutlookStandIn({ workTenantId: WORK_TENANT, clientId: CLIENT_ID });
    standIns.push(standIn);
    // Earlier or tenant-wide consent: Microsoft returns every permission whatever setup asked for.
    standIn.faults.grantScopes = outlookScopesFor(OUTLOOK_AREAS, "work")
      .filter((scope) => scope !== "offline_access")
      .join(" ");
    const runs = outlookRunsFor({ mailboxType: "work", tenantId: WORK_TENANT, ...NO_AREAS });
    const bridge = new OutlookBridge({
      root: scratchDir("outlook-bridge-areas"),
      keys: {
        shown: () => true,
        keepHidden: async () => "ref-1",
        forgetHidden: async () => true,
      } as never,
      open: async (url) => {
        await standIn.completeAuthorize(url);
      },
      now: Date.now,
      authBaseUrl: standIn.origin,
      graphBaseUrl: standIn.origin,
      nameOf: () => "Outlook",
      runsOf: () => runs,
      setHealth: () => {},
      onSignedOut: (id) => new Error(`signed out ${id}`),
      isSignedOutError: () => false,
      onConnectError: (message) => new Error(message),
    });
    await bridge.signInFor(
      "row-1",
      "Outlook",
      { mailboxType: "work", tenantId: WORK_TENANT, ...NO_AREAS },
      CLIENT_ID,
      { signal: AbortSignal.timeout(10_000), opened: () => {} },
    );
    expect(bridge.rowFacts("row-1").areas).toEqual([]);
    const call = (op: string, input: unknown) =>
      (
        bridge as unknown as {
          executeForChild: (
            id: string,
            op: string,
            input: unknown,
          ) => Promise<{ ok: boolean; message?: string }>;
        }
      ).executeForChild("row-1", op, input);
    const mark = standIn.graphRequests.length;
    const range = { start: "2026-12-21", end: "2026-12-22" };
    const results = [
      await call("list_events", range),
      await call("search_people", { query: "sam" }),
      await call("read_mailbox_settings", {}),
      await call("list_mail", { mailbox: "team@contoso.example" }),
    ];
    expect(results.map((result) => result.ok)).toEqual([false, false, false, false]);
    expect(results[0]?.message).toMatch(/calendar area/);
    expect(standIn.graphRequests.length).toBe(mark);
  });
});
