import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import type { FreshAuthentication } from "./approvals";
import type { LinkedSecretSource, LinkedSecretTarget } from "./linkedSource";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";
import { SecretVault } from "./vault";

// Intent: trusted-code-only linked source in the protected Secrets owner,
// sealed in a separate links/ folder so older builds never list or open a link,
// live read after the consumed journal line with no caching and zero-filled
// buffers, checkElsewhere parity, and vault/item/last-edited history metadata.
const VALUE_V1 = "op_invented_live_token_v1_9f4b2c";
const VALUE_V2 = "op_invented_live_token_v2_8e3a1d";

const auth: FreshAuthentication = {
  available: async () => true,
  confirm: async () => true,
};

function makeScript(dir: string): string {
  const path = join(dir, "check-token.sh");
  writeFileSync(
    path,
    `#!/bin/sh
case "$API_TOKEN" in
  "${VALUE_V1}") exit 11 ;;
  "${VALUE_V2}") exit 22 ;;
  *) exit 99 ;;
esac
`,
  );
  chmodSync(path, 0o755);
  return path;
}

const TARGET: LinkedSecretTarget = {
  source: "onepassword",
  connection: "c-op-conn-1",
  vaultId: "vault_abc123",
  vaultName: "Infinitary Staging",
  itemId: "item_def456",
  itemName: "Grafana Read-Only",
  fieldId: "field_ghi789",
  fieldName: "credential",
};

describe("linked credentials in ProtectedSecrets", () => {
  it("seals links in links/ separate from values/, reads live after consumed, never caches, zero-fills buffers and records history", async () => {
    const dir = scratchDir("secrets-links-");
    const cwd = realpathSync(scratchDir("secrets-links-cwd-"));
    const script = makeScript(cwd);
    const custody = disposableCustody();
    let currentValue = VALUE_V1;
    let currentUpdatedAt = 1_760_000_000_000;
    let readCalls = 0;
    const allocatedBuffers: Buffer[] = [];
    let consumedBeforeRead = false;

    const source: LinkedSecretSource = {
      id: "onepassword",
      read: async (target) => {
        readCalls += 1;
        // Verify the consumed journal line is already on disk before 1Password is read.
        const historyRaw = readFileSync(join(dir, "history.jsonl"), "utf8");
        consumedBeforeRead = historyRaw.includes('"kind":"consumed"');
        expect(target.vaultId).toBe(TARGET.vaultId);
        expect(target.itemId).toBe(TARGET.itemId);
        expect(target.fieldId).toBe(TARGET.fieldId);
        const buf = Buffer.from(currentValue, "utf8");
        allocatedBuffers.push(buf);
        return {
          value: buf,
          vaultName: target.vaultName,
          itemName: "Grafana Read-Only (renamed)",
          itemUpdatedAt: currentUpdatedAt,
        };
      },
    };

    const owner = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: auth,
      environment: hostEnv,
      initialize: true,
      linkedSources: [source],
    });
    expect(owner.availability).toBe("available");

    const entry = await owner.putLink("grafana-token", "Grafana token", TARGET, {
      environment: "Staging",
      discoverable: true,
    });
    expect(entry).toBeDefined();
    expect(entry?.linked.vaultName).toBe("Infinitary Staging");
    expect(entry?.linked.itemName).toBe("Grafana Read-Only");
    expect(entry?.linked.fieldName).toBe("credential");

    // Sealed in links/, NOT in values/ — an older build reading values/ sees nothing.
    expect(existsSync(join(dir, "links"))).toBe(true);
    expect(readdirSync(join(dir, "links")).filter((f) => f.endsWith(".json"))).toHaveLength(1);
    expect(await SecretVault.hasRecords(dir)).toBe(false);

    // Crew catalog lists the link's metadata, never its value or 1Password IDs.
    const catalog = await owner.list();
    expect(catalog).toEqual([
      { ref: "grafana-token", label: "Grafana token", version: "1", environment: "Staging" },
    ]);

    // First use: Asks you -> local confirmation -> receives VALUE_V1 (exit 11).
    const requests = new SecretRequests(owner);
    const first = await requests.inject({
      id: "use-1",
      reason: "Check dashboard metrics",
      env: { API_TOKEN: "grafana-token" },
      argv: [script],
      cwd,
    });
    expect(first.state).toBe("waiting");
    const pending1 = requests.pending(first.request);
    expect(pending1).toBeDefined();
    const proof1 = await owner.confirmUse(
      first.request,
      pending1!.digest,
      pending1!.expires,
      "Allow",
    );
    const done1 = await requests.approve(first.request, proof1);
    expect(done1?.state).toBe("completed");
    expect(done1?.exitCode).toBe(11);
    expect(readCalls).toBe(1);
    expect(consumedBeforeRead).toBe(true);
    // Buffer zero-filled immediately after delivery.
    expect(allocatedBuffers[0]!.every((byte) => byte === 0)).toBe(true);

    // History records vault and item names, IDs, and item's last-edited time.
    const history = owner.history();
    const item1 = history.find((h) => h.request === first.request);
    expect(item1?.linked).toEqual([
      {
        ref: "grafana-token",
        source: "onepassword",
        vaultId: TARGET.vaultId,
        vaultName: TARGET.vaultName,
        itemId: TARGET.itemId,
        itemName: "Grafana Read-Only (renamed)",
        fieldId: TARGET.fieldId,
        fieldName: TARGET.fieldName,
        itemUpdatedAt: currentUpdatedAt,
      },
    ]);

    // Rotate value in 1Password -> second use reads live (no caching) -> receives VALUE_V2 (exit 22).
    currentValue = VALUE_V2;
    currentUpdatedAt = 1_760_000_060_000;
    const second = await requests.inject({
      id: "use-2",
      reason: "Check dashboard metrics after rotation",
      env: { API_TOKEN: "grafana-token" },
      argv: [script],
      cwd,
    });
    const pending2 = requests.pending(second.request);
    const proof2 = await owner.confirmUse(
      second.request,
      pending2!.digest,
      pending2!.expires,
      "Allow",
    );
    const done2 = await requests.approve(second.request, proof2);
    expect(done2?.state).toBe("completed");
    expect(done2?.exitCode).toBe(22);
    expect(readCalls).toBe(2);
    expect(allocatedBuffers[1]!.every((byte) => byte === 0)).toBe(true);

    // Neither value appears anywhere in the secrets directory.
    for (const file of [
      join(dir, "history.jsonl"),
      ...readdirSync(join(dir, "links")).map((f) => join(dir, "links", f)),
    ]) {
      const raw = readFileSync(file, "utf8");
      expect(raw).not.toContain(VALUE_V1);
      expect(raw).not.toContain(VALUE_V2);
    }
  });

  it("invalidates waiting uses on Stop sharing and removes all connection links on Disconnect", async () => {
    const dir = scratchDir("secrets-links-stop-");
    const cwd = realpathSync(scratchDir("secrets-links-stop-cwd-"));
    const script = makeScript(cwd);
    const custody = disposableCustody();
    const source: LinkedSecretSource = {
      id: "onepassword",
      read: async () => ({ value: Buffer.from(VALUE_V1, "utf8") }),
    };

    const owner = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: auth,
      environment: hostEnv,
      initialize: true,
      linkedSources: [source],
    });
    const firstEntry = await owner.putLink("link-a", "Link A", TARGET, { discoverable: true });
    await owner.putLink(
      "link-b",
      "Link B",
      { ...TARGET, itemId: "item_2", itemName: "Item 2" },
      { discoverable: true },
    );
    await owner.putLink(
      "link-other",
      "Other conn",
      { ...TARGET, connection: "c-op-other", itemId: "item_3", itemName: "Item 3" },
      { discoverable: true },
    );

    const requests = new SecretRequests(owner);
    const waiting = await requests.inject({
      id: "waiting-1",
      reason: "Use link A",
      env: { API_TOKEN: "link-a" },
      argv: [script],
      cwd,
    });
    expect(waiting.state).toBe("waiting");
    const pending = requests.pending(waiting.request)!;

    // Stop sharing link-a invalidates the waiting use.
    expect(await owner.forgetLink("link-a", firstEntry!.version, firstEntry!.revision)).toBe(true);
    const proof = await owner.confirmUse(waiting.request, pending.digest, pending.expires, "Allow");
    const afterStop = await requests.approve(waiting.request, proof);
    expect(afterStop?.state).toBe("invalidated");

    // Disconnect c-op-conn-1 removes link-b but keeps link-other.
    const removed = await owner.forgetLinksForConnection("c-op-conn-1");
    expect(removed).toEqual(["link-b"]);
    expect((await owner.list()).map((e) => e.ref)).toEqual(["link-other"]);
  });

  it("ends unavailable when the 1Password source fails or is unreachable", async () => {
    const dir = scratchDir("secrets-links-unavail-");
    const cwd = realpathSync(scratchDir("secrets-links-unavail-cwd-"));
    const script = makeScript(cwd);
    const custody = disposableCustody();
    const source: LinkedSecretSource = {
      id: "onepassword",
      read: async () => undefined,
    };

    const owner = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: auth,
      environment: hostEnv,
      initialize: true,
      linkedSources: [source],
    });
    await owner.putLink("broken-link", "Broken link", TARGET, { discoverable: true });

    const requests = new SecretRequests(owner);
    const req = await requests.inject({
      id: "unavail-1",
      reason: "Try broken link",
      env: { API_TOKEN: "broken-link" },
      argv: [script],
      cwd,
    });
    const pending = requests.pending(req.request)!;
    const proof = await owner.confirmUse(req.request, pending.digest, pending.expires, "Allow");
    const done = await requests.approve(req.request, proof);
    expect(done?.state).toBe("unavailable");
  });

  // A link picked just before a disconnect or a reconnect must not be kept for
  // a connection that is gone: that disconnect already removed its links, and
  // the next 1Password connected here would take this one over.
  it("refuses a link through a connection other than the one set up now", async () => {
    let connection: string | undefined = TARGET.connection;
    const owner = await ProtectedSecrets.open({
      dir: scratchDir("secrets-links-connection-"),
      custody: disposableCustody(),
      authentication: auth,
      environment: hostEnv,
      initialize: true,
      linkedSources: [
        { id: "onepassword", connection: () => connection, read: async () => undefined },
      ],
    });
    expect(await owner.putLink("grafana", "Grafana token", TARGET)).toBeDefined();
    for (const now of ["c-op-conn-2", undefined]) {
      connection = now;
      expect(await owner.putLink("late", "Late token", TARGET), String(now)).toBeUndefined();
    }
    expect((await owner.metadata()).map(({ ref }) => ref)).toEqual(["grafana"]);
  });

  it("recognizes linked credentials in checkElsewhere pre-checks", async () => {
    const dir = scratchDir("secrets-links-elsewhere-");
    const custody = disposableCustody();
    const owner = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: auth,
      environment: hostEnv,
      initialize: true,
    });
    await owner.putLink("remote-link", "Remote link", TARGET, { discoverable: true });

    const checked = await owner.checkElsewhere(
      { id: "work-mac-1", label: "Workstation" },
      {
        executable: { path: "/usr/bin/env", sha256: "a".repeat(64), copied: false },
        cwd: "/tmp/work",
        argv: ["/usr/bin/env"],
        env: { API_TOKEN: "remote-link" },
        inputs: [],
        delivery: "environment",
      },
    );
    expect(checked).toEqual({ decision: "ask" });
  });
});
