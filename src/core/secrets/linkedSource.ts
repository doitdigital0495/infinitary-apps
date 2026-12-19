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
  /** Returns whether `connection` is still active and not disconnecting. */
  hasConnection?: (connection: string) => boolean;
  /** The connection links read through now; undefined while none is set up. */
  connection?: () => string | undefined;
  /** Reads the current value live from the source. Returns undefined when unavailable. */
  read(target: LinkedSecretTarget): Promise<LinkedSecretRead | undefined>;
};
