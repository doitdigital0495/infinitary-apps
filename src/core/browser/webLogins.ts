import { randomUUID } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import type { SecretConsumer } from "@shared/secrets";
import type { IntegrationKeys } from "../integrations/secrets";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import { type KeptLoginRefs, type SignedInSite, siteHostname, type WebSignIns } from "./webSignIns";

/** The broker the task browser's `signin` reads a kept login through (docs/secrets.md, "App sign-ins"). */
export const WEB_LOGIN_BROKER = "web-login";

/** The Secrets owner of the entries, which Settings → Secrets names. */
const WEB_LOGIN_CONSUMER = "web-login" satisfies SecretConsumer;

/** What the captain typed in Add a login (docs/task-browser.md, "A kept login"). */
export type WebLoginInput = {
  site: string;
  username: string;
  password: string;
  automatic: boolean;
};

export type WebLoginResult = { ok: true } | { ok: false; text: string };

/** A kept login's two values, for the one caller that types them and never returns them. */
export type WebLoginValues = { username: string; password: string };

type LoginStore = Pick<WebSignIns, "records" | "recordsIfWhole" | "setLogin" | "get">;

const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

/**
 * The site a login is kept under, from what the captain typed: a name such
 * as `example.com` or a page's address, reduced to its host as typed (no
 * `www.`, no path, subdomains kept) - or, only for a page on this computer, `localhost` or
 * `127.0.0.1` with its port. Undefined when it names no such site.
 */
export function loginSiteOf(typed: string): string | undefined {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return undefined;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const name = siteHostname(url.host).replace(/^www\./, "");
  if (LOOPBACK.has(name)) return url.port ? `${name}:${url.port}` : name;
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name)) return undefined;
  return name;
}

/**
 * The website logins this computer keeps (docs/task-browser.md, "A kept
 * login"): each a pair of hidden Secrets entries of the `web-login`
 * consumer, named by the site's entry in the signed-in sites list and read
 * only through this broker by the task browser, which types them. Adding the
 * login is the captain's consent to that, as signing in is to a sign-in's,
 * so the use asks nothing of Secrets; the site's rule decides whether a task
 * asks the captain first.
 */
export class WebLogins {
  constructor(
    private readonly keys: IntegrationKeys,
    private readonly store: LoginStore,
  ) {
    keys.registerBroker(this.broker());
  }

  canKeep(): boolean {
    return this.keys.shown();
  }

  async add(input: WebLoginInput): Promise<WebLoginResult> {
    const site = loginSiteOf(input.site);
    if (!site) return { ok: false, text: m.settingsWebLoginProblemSite() };
    if (!input.username || !input.password) {
      return { ok: false, text: m.settingsWebLoginProblemEmpty() };
    }
    if (!this.keys.shown()) return { ok: false, text: m.settingsWebLoginProblemNoSecrets() };
    const username = await this.keys.keepHidden({
      label: m.settingsWebLoginUsernameLabel({ site }),
      value: Buffer.from(input.username, "utf8"),
      consumer: WEB_LOGIN_CONSUMER,
    });
    if (!username) return { ok: false, text: m.settingsWebLoginProblemLocked() };
    const password = await this.keys.keepHidden({
      label: m.settingsWebLoginPasswordLabel({ site }),
      value: Buffer.from(input.password, "utf8"),
      consumer: WEB_LOGIN_CONSUMER,
    });
    if (!password) {
      await this.keys.forgetHidden(username).catch(() => false);
      return { ok: false, text: m.settingsWebLoginProblemLocked() };
    }
    let replaced: KeptLoginRefs | undefined;
    try {
      replaced = this.store.setLogin(site, { username, password }, input.automatic).replaced;
    } catch (caught) {
      await this.forget({ username, password });
      throw caught;
    }
    if (replaced) await this.forget(replaced);
    return { ok: true };
  }

  /** Forget a login's two entries; a forget refused now leaves them unnamed, for Secrets to forget when it next opens. */
  async forget(login: KeptLoginRefs | undefined): Promise<void> {
    if (!login) return;
    await this.keys.forgetHidden(login.username).catch(() => false);
    await this.keys.forgetHidden(login.password).catch(() => false);
  }

  /** The values of the login a site's entry keeps, for the one caller that types them. */
  async read(entry: SignedInSite): Promise<WebLoginValues | undefined> {
    if (!entry.login) return undefined;
    const used = await this.keys.use({
      id: randomUUID(),
      reason: m.settingsWebLoginUseReason({ site: entry.site }),
      broker: WEB_LOGIN_BROKER,
      input: { entry: entry.id },
    });
    const result = used.result as Partial<WebLoginValues> | undefined;
    if (
      used.state !== "completed" ||
      typeof result?.username !== "string" ||
      typeof result.password !== "string"
    ) {
      return undefined;
    }
    return { username: result.username, password: result.password };
  }

  private broker(): SecretBroker {
    return {
      id: WEB_LOGIN_BROKER,
      signIn: true,
      keeps: {
        consumer: WEB_LOGIN_CONSUMER,
        named: () =>
          this.store
            .recordsIfWhole()
            ?.flatMap((one) => (one.login ? [one.login.username, one.login.password] : [])),
      },
      prepare: async (input) => {
        const asked =
          input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
        const id = asked?.entry;
        if (typeof id !== "string") return undefined;
        const entry = this.store.records().find((one) => one.id === id && one.login);
        if (!entry?.login) return undefined;
        const { username, password } = entry.login;
        return {
          facts: {
            broker: WEB_LOGIN_BROKER,
            label: m.settingsWebLoginHeading(),
            destination: `https://${entry.site}`,
            operation: m.settingsWebLoginUseOperation({ site: entry.site }),
            inputDigest: sha256(canonical({ entry: id })),
            read: true,
            result: m.settingsWebLoginUseResult(),
            secrets: { username, password },
          },
          async run(values) {
            const name = values.username;
            const word = values.password;
            // i18n-exempt: never shown; the caller turns a failed run into its own refusal.
            if (!name || !word) throw new Error("Credential unavailable.");
            return { username: name.toString("utf8"), password: word.toString("utf8") };
          },
        };
      },
    };
  }
}
