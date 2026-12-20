import { readFileSync } from "node:fs";
import { panelQuotaSnapshot, quotaSnapshotViewSchema } from "@shared/quota";
import { describe, expect, it } from "vitest";
import type { QuotaAccountRef } from "./auth";
import { createQuotaFetcher } from "./fetchQuota";
import { createQuotaHttp } from "./http";
import { stampPanelAccountLabels } from "./panelAccountLabels";

const FIXTURES = "../../../tests/fixtures/quota-credits/";
const usage = JSON.parse(
  readFileSync(new URL(`${FIXTURES}codex-usage-credits.json`, import.meta.url), "utf8"),
);
const details = JSON.parse(
  readFileSync(new URL(`${FIXTURES}codex-reset-details.json`, import.meta.url), "utf8"),
);
const { rate_limit_reset_credits: _unreported, ...usageWithoutCount } = usage;
const READ_AT = Date.parse("2026-07-14T00:00:00Z");
const CHATGPT = "https://chatgpt.com/backend-api/wham/";

type Seats = Record<string, { usage: unknown; details?: () => Response }>;

async function readPanel(seats: Seats, base = CHATGPT, asked: string[] = []) {
  const accounts: QuotaAccountRef[] = Object.keys(seats).map((label) => ({
    accountId: `codex-${label}`,
    accountLabel: label,
    quotaId: "codex",
    piId: "openai-codex",
    providerLabel: "Codex",
  }));
  const tokenFor = (id: string) => {
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: id } };
    return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.unused`;
  };
  const fetcher = createQuotaFetcher({
    auth: {
      accounts: () => accounts,
      resolve: async (accountId) => ({ apiKey: tokenFor(accountId), usingOAuth: true }),
    },
    http: createQuotaHttp(async (url, init) => {
      asked.push(String(url));
      const headers = new Headers(init?.headers);
      const id = headers.get("chatgpt-account-id");
      const account = accounts.find((row) => row.accountId === id);
      const seat = account && seats[account.accountLabel];
      if (!id || !seat || headers.get("authorization") !== `Bearer ${tokenFor(id)}`) {
        return new Response(null, { status: 401 });
      }
      if (init?.method !== "GET") throw new Error("a quota feed cannot write to ChatGPT");
      if (url === `${base}usage`) return Response.json(seat.usage);
      if (url === `${base}rate-limit-reset-credits` && seat.details) return seat.details();
      throw new Error(`unexpected quota request: ${String(url)}`);
    }),
    models: () => [],
    ...(base === CHATGPT ? {} : { endpoints: { codexUsageUrl: `${base}usage` } }),
    now: () => READ_AT,
  });
  const { snapshot } = await fetcher();
  const parsed = quotaSnapshotViewSchema.parse(stampPanelAccountLabels(snapshot, []));
  return panelQuotaSnapshot(parsed)?.providers ?? [];
}

describe("banked resets in the panel quota feed", () => {
  it("publishes each seat’s reported count and available expiry separately from its scheduled reset", async () => {
    const rows = await readPanel({
      Personal: { usage, details: () => Response.json(details) },
      Work: { usage: { ...usage, rate_limit_reset_credits: { available_count: 0 } } },
      Archive: { usage: usageWithoutCount },
    });
    expect(rows.map(({ accountLabel, savedResets }) => ({ accountLabel, savedResets }))).toEqual([
      {
        accountLabel: "Personal",
        savedResets: { available: 1, expiresAtMs: [Date.parse("2026-07-17T00:00:00Z")] },
      },
      { accountLabel: "Work", savedResets: { available: 0 } },
      { accountLabel: "Archive", savedResets: undefined },
    ]);
    expect(rows[2]).not.toHaveProperty("savedResets");
    expect(rows[0]?.windows.map(({ id, resetsAtMs }) => ({ id, resetsAtMs }))).toEqual([
      { id: "weekly", resetsAtMs: Date.parse("2026-07-16T11:43:29Z") },
    ]);
  });

  // A journey's stand-in usage address must take the details read with it:
  // a stub answering a saved-reset count otherwise sent its made-up sign-in
  // to ChatGPT (docs/quota.md, "Saved resets").
  it("asks the details read beside a stand-in usage address, never ChatGPT", async () => {
    const asked: string[] = [];
    const [row] = await readPanel(
      { Personal: { usage, details: () => Response.json(details) } },
      "http://127.0.0.1:4567/backend-api/wham/",
      asked,
    );
    expect(asked).toEqual([
      "http://127.0.0.1:4567/backend-api/wham/usage",
      "http://127.0.0.1:4567/backend-api/wham/rate-limit-reset-credits",
    ]);
    expect(row?.savedResets).toEqual({
      available: 1,
      expiresAtMs: [Date.parse("2026-07-17T00:00:00Z")],
    });
  });

  it("dates a reported reset count even when the provider gives no allowance window", async () => {
    const [row] = await readPanel({
      Personal: {
        usage: { ...usage, rate_limit: null, rate_limit_reset_credits: { available_count: 0 } },
      },
    });
    expect(row).toMatchObject({ measuredAt: READ_AT, savedResets: { available: 0 }, windows: [] });
  });

  it.each<[string, () => Response]>([
    ["the details read is refused", () => new Response(null, { status: 401 })],
    [
      "the details read times out",
      () => {
        throw new DOMException("request timed out", "TimeoutError");
      },
    ],
    ["ChatGPT reports a different count", () => Response.json({ ...details, available_count: 2 })],
    [
      "no available reset reports a date",
      () =>
        Response.json({
          ...details,
          credits: details.credits.map((credit: { expires_at: string }) => ({
            ...credit,
            expires_at: null,
          })),
        }),
    ],
  ])("retains the usage reading without guessing an expiry when %s", async (_case, details) => {
    const [row] = await readPanel({ Personal: { usage, details } });
    expect(row).toMatchObject({ status: "ok", stale: false, measuredAt: READ_AT });
    expect(row?.savedResets).toEqual({ available: 1 });
  });
});
