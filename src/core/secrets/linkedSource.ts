/**
 * Trusted-code-only linked credential source (docs/secrets.md, "Linked credentials").
 * Registered only at composition by core code, never from an agent, IPC or saved file.
 * Values are read live at the moment of use after the journal records consumption,
 * never cached, and every buffer is zero-filled immediately after delivery.
 */

export type LinkedSecretSourceId = "onepassword";

export type LinkedSecretTarget = {
  source: LinkedSecretSourceId;
  /** The Integrations connection reference (`c-...`) that owns this link. */
  connection: string;
  vaultId: string;
  /** Vault name as seen when the captain linked it. */
  vaultName: string;
  itemId: string;
  /** Item title as seen when the captain linked it. */
  itemName: string;
  fieldId: string;
  /** Field label as seen when the captain linked it. */
  fieldName: string;
  sectionId?: string;
  sectionName?: string;
};

export type LinkedSecretRead = {
  /** Live credential bytes; the protected owner zero-fills this buffer after delivery. */
  value: Buffer;
  /** Current vault name from the provider, when returned. */
  vaultName?: string;
  /** Current item title from the provider, when returned. */
  itemName?: string;
  /** Item's last-edited timestamp (epoch ms) from the provider, when returned. */
  itemUpdatedAt?: number;
};

/** Metadata written to the durable use journal for a linked credential. Never holds a value. */
export type LinkedSecretHistory = {
  ref: string;
  source: LinkedSecretSourceId;
  vaultId: string;
  vaultName: string;
  itemId: string;
  itemName: string;
  fieldId: string;
  fieldName: string;
  itemUpdatedAt?: number;
};

export type LinkedSecretSource = {
  id: LinkedSecretSourceId;
  /** The connection links read through now; undefined while none is set up or it is disconnecting. */
  connection?: () => string | undefined;
  /** Reads the current value live from the source. Returns undefined when unavailable. */
  read(target: LinkedSecretTarget): Promise<LinkedSecretRead | undefined>;
};

/**
 * A linked read that could not finish for a typed reason the crew is told: the
 * source waited on its own approval prompt and got no answer within the
 * request lifetime. `where` names the computer the prompt waits on.
 */
export class LinkedSecretUnavailable extends Error {
  constructor(
    readonly reason: "onepassword-prompt",
    readonly where: string,
  ) {
    // i18n-exempt: an error's text, never shown; callers read `reason` and `where`
    super("The linked credential source did not answer.");
  }
}
