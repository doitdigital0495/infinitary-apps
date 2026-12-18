import { z } from "zod";

/**
 * Shared shapes and bounds for the read-only Bank accounts integration kind
 * (docs/integrations.md, "Banks"). Every connection uses the person's own
 * Enable Banking application, with the RSA private key kept inside Secrets as
 * a hidden entry and never returned to any caller or renderer.
 */

/** Label under which every bank answer is fenced as data from outside. */
export const BANK_DATA_FENCE = "bank-data";

/** How long fenced bank data stays in saved conversations before a note replaces it. */
// i18n-exempt: matched against settingsOutsideDataBankData in savedOutsideData.ts
export const BANK_DATA_KEPT = { days: 30, what: "bank data" } as const;

/** Enable Banking Control Panel page where the person registers their own application. */
export const ENABLE_BANKING_CONTROL_PANEL_URL = "https://enablebanking.com/cp/applications";

/**
 * Enable Banking rejects loopback http:// redirect URLs in production (PA-82),
 * so the app uses a reserved .invalid https address whose final URL the person
 * copies from the browser address bar and pastes into Settings.
 */
export const BANK_DEFAULT_REDIRECT_URL = "https://enablebanking-callback.invalid/callback";

/** PSD2 / Enable Banking maximum consent validity, in days. */
export const BANK_MAX_CONSENT_DAYS = 180;

/** Notice window before consent expiry, in days. */
export const BANK_CONSENT_NOTICE_DAYS = 7;

/** PSD2 unattended AISP read budget per account per rolling 24 hours. */
export const BANK_DAILY_READ_LIMIT = 4;

/** Short cache lifetime so repeated agent reads do not burn the 4/day budget. */
export const BANK_CACHE_TTL_MS = 15 * 60 * 1000;

export const bankPsuTypeSchema = z.enum(["personal", "business"]);
export type BankPsuType = z.infer<typeof bankPsuTypeSchema>;

export const bankAppPrepareResponseSchema = z
  .object({
    certificate: z.string().min(1).max(16_384),
    redirectUrl: z.string().min(1).max(512),
    appId: z.string().min(1).max(256).optional(),
  })
  .strict();
export type BankAppPrepareResponse = z.infer<typeof bankAppPrepareResponseSchema>;

export const bankAppSaveInputSchema = z
  .object({
    appId: z.string().trim().min(1).max(256),
    redirectUrl: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type BankAppSaveInput = z.infer<typeof bankAppSaveInputSchema>;

export const bankAspspSchema = z
  .object({
    name: z.string().min(1).max(200),
    country: z.string().regex(/^[A-Z]{2}$/),
    bic: z.string().min(1).max(32).optional(),
    psuTypes: z.array(bankPsuTypeSchema).min(1),
    maxConsentValidity: z.number().int().positive(),
  })
  .strict();
export type BankAspsp = z.infer<typeof bankAspspSchema>;

export const bankAspspsResponseSchema = z
  .object({
    banks: z.array(bankAspspSchema),
  })
  .strict();
export type BankAspspsResponse = z.infer<typeof bankAspspsResponseSchema>;

export const bankLinkStartInputSchema = z
  .object({
    bank: z.string().trim().min(1).max(200),
    country: z.string().regex(/^[A-Z]{2}$/),
    psuType: bankPsuTypeSchema,
    rowId: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,47}$/)
      .optional(),
  })
  .strict();
export type BankLinkStartInput = z.infer<typeof bankLinkStartInputSchema>;

export const bankLinkStartResponseSchema = z
  .object({
    linkId: z.string().min(1).max(64),
    url: z.string().min(1).max(4096),
    redirectUrl: z.string().min(1).max(512),
  })
  .strict();
export type BankLinkStartResponse = z.infer<typeof bankLinkStartResponseSchema>;

export const bankLinkFinishInputSchema = z
  .object({
    linkId: z.string().min(1).max(64),
    address: z.string().trim().min(1).max(4096),
  })
  .strict();
export type BankLinkFinishInput = z.infer<typeof bankLinkFinishInputSchema>;

export const bankLinkCancelInputSchema = z
  .object({
    linkId: z.string().min(1).max(64).optional(),
  })
  .strict();
export type BankLinkCancelInput = z.infer<typeof bankLinkCancelInputSchema>;

/** Bank-specific row facts rendered in Settings (never secrets or account balances). */
export const bankRowViewSchema = z
  .object({
    bank: z.string().min(1).max(200),
    country: z.string().regex(/^[A-Z]{2}$/),
    psuType: bankPsuTypeSchema,
    /** Consent deadline in epoch ms, or null when the bank did not return one. */
    validUntil: z.number().nullable(),
    /** App-enforced consent cutoff in epoch ms when validUntil is absent. */
    maxValidUntil: z.number().nullable().optional(),
    renewingSoon: z.boolean().optional(),
  })
  .strict();
export type BankRowView = z.infer<typeof bankRowViewSchema>;
