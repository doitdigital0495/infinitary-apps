import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountRecord } from "../../src/core/pi/accountVault";

/**
 * INF-2394 measure 4: the vault layout and Pi credential envelope have one fixture owner.
 * Values, enabled states, labels and deliberately retired providers remain the journey's input.
 * @journey-area src/core/pi/accountVault.ts
 * @journey-area src/core/pi/piAccountBackend.ts
 */

type FixtureAccount = Omit<AccountRecord, "kind"> & { kind: string };
type FileOptions = { mode?: number };
type DirectoryOptions = { recursive?: boolean; mode?: number };

export function seedAccountRoot(userDataDir: string): void {
  mkdirSync(join(userDataDir, "accounts"), { recursive: true, mode: 0o700 });
}

export function seedAccountStore(
  userDataDir: string,
  providerId: string,
  accountId: string,
  options: DirectoryOptions = { recursive: true, mode: 0o700 },
): void {
  mkdirSync(join(userDataDir, "accounts", providerId, accountId), options);
}

export function seedAccountRegistry(
  userDataDir: string,
  accounts: readonly FixtureAccount[],
  pins: Record<string, string> = {},
  options: FileOptions = { mode: 0o600 },
): void {
  writeFileSync(
    join(userDataDir, "accounts", "registry.json"),
    JSON.stringify({ version: 1, accounts, pins }),
    options,
  );
}

/** Entries use the provider's actual Pi auth format, including expired or refused readings. */
export function seedAccountAuth(
  userDataDir: string,
  providerId: string,
  accountId: string,
  entries: Record<string, unknown>,
  options: FileOptions = { mode: 0o600 },
): void {
  writeFileSync(
    join(userDataDir, "accounts", providerId, accountId, "auth.json"),
    JSON.stringify(entries),
    options,
  );
}

/** The common launcher supplies a local provider catalog, never a signed-in account. */
export function seedMockModelCatalog(userDataDir: string, modelsJson: string): void {
  mkdirSync(join(userDataDir, "auth"), { recursive: true });
  writeFileSync(join(userDataDir, "auth", "models.json"), modelsJson);
}

/**
 * Where a seeded Grok sign-in's turns go unless the journey names a stand-in
 * xAI: a port nothing listens on (9, discard), never xAI with a made-up
 * sign-in (docs/e2e-contracts.md).
 */
export const CLOSED_XAI_ENV = { INFINITARY_XAI_URL: "http://127.0.0.1:9/v1" };

/**
 * The same for a packaged launch, which reads no stand-in from the
 * environment: its models.json names the closed port, beside whatever the
 * journey put there. An address the journey gave Grok itself stays.
 */
export function seedClosedXai(userDataDir: string): void {
  const path = join(userDataDir, "auth", "models.json");
  const seeded: { providers?: Record<string, object> } = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : {};
  seedMockModelCatalog(
    userDataDir,
    JSON.stringify({
      ...seeded,
      providers: {
        ...seeded.providers,
        xai: { baseUrl: CLOSED_XAI_ENV.INFINITARY_XAI_URL, ...seeded.providers?.xai },
      },
    }),
  );
}
