import type { McpPolicy } from "@shared/mcpPolicy";
import type { HostChildSpawner } from "../../../host";
import type { SignInReturnTo } from "../../../signInReturns";
import type { IntegrationCaller } from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import type { McpResolver } from "./guardedFetch";

export type McpIntegrationOptions = {
  /** The integrations' folder (`userData/integrations/`); the servers live in its `mcp.json`. */
  root: string;
  /** Every program's environment (`hostEnv()`). */
  env: () => NodeJS.ProcessEnv;
  /** The command to spawn so a program runs below the UI (`atUtilityQos`). */
  belowUi: (file: string, args: readonly string[]) => { file: string; args: string[] };
  cwd: () => string;
  /** The app's version, which the client gives as its own. */
  version: string;
  /** Something a row shows changed: a server's tools, or its health. */
  changed: () => void;
  /** DNS for an address's checks; tests answer it themselves. */
  resolve?: McpResolver;
  /** How long a program may sit unused before it is stopped. */
  idleMs?: number;
  /** How long an address's version probe waits before it connects the older way. */
  probeWaitMs?: number;
  /** Where a server's keys are kept; a run without Secrets keeps a line's values as written. */
  keys?: IntegrationKeys;
  /**
   * Opens a server's sign-in page in the person's browser, saying the port
   * the browser comes back to and when the sign-in stops waiting; without
   * it no server signs in.
   */
  open?: (url: string, to: SignInReturnTo) => Promise<void>;
  now?: () => number;
  /** The port the person's own app returns to; tests pass one of their own. */
  ownAppPort?: number;
  /**
   * Where a server saved at Slack's address is reached instead: a stand-in
   * Slack an unpackaged run names (`INFINITARY_SLACK_URL`). A packaged run
   * names none and reaches Slack.
   */
  slackReach?: string;
  /**
   * Where a server saved at Mollie's address is reached instead: a stand-in
   * Mollie an unpackaged run names (`INFINITARY_MOLLIE_URL`). A packaged run
   * names none and reaches Mollie.
   */
  mollieReach?: string;
  /**
   * Where a server saved at Rentman's address is reached instead: a stand-in
   * Rentman an unpackaged run names (`INFINITARY_RENTMAN_URL`). A packaged
   * run names none and reaches Rentman.
   */
  rentmanReach?: string;
  /**
   * The administrator's `restrictLoopbackMcp`, read at each check
   * (docs/managed-policy.md): an address on this computer is reached only at
   * localhost or 127.0.0.1 with a port from 1024 to 65535. Absent is off.
   */
  restrictLoopback?: () => boolean;
  /** Packaged local Outlook read-and-draft MCP child spawner (`HostCapabilities.outlookMcpProcess`). */
  outlookProcess?: HostChildSpawner;
  /** Unpackaged test stand-in override for Microsoft Entra OAuth authority. */
  outlookAuthUrl?: string;
  /** Unpackaged test stand-in override for Microsoft Graph v1.0 base URL. */
  outlookGraphUrl?: string;
  /** Test-only fixed loopback port override for Outlook OAuth PKCE callback. */
  outlookLoopbackPort?: number;
  /**
   * The administrator's `allowedMcpServers` and `deniedMcpTools`, read at
   * each check (docs/managed-policy.md, "MCP servers"): with no caller the
   * home's own, which every start, look and sign-in follows; with a call's
   * caller that caller's, a task's being its effective policy. Absent limits
   * nothing.
   */
  mcpPolicy?: (caller?: IntegrationCaller) => McpPolicy;
};
