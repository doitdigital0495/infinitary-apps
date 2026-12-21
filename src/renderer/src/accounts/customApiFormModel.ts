/**
 * The add-and-edit form's shapes and the pure helpers its body reads, kept
 * beside CustomApiForm.tsx so the component file holds what renders;
 * CustomApiForm.tsx re-exports FormModel for its importers.
 */
import {
  type CustomApiView,
  type CustomCapabilityProfile,
  type CustomStatedReasoning,
  customDefaultCacheRetention,
  customExactProfile,
} from "@shared/customApi";
import * as m from "@shared/i18n/messages.generated";
import type { StatusDotTone } from "../design";
import type { PriceText } from "./CustomModelPrice";
import { placeCustomApiFailure } from "./customApiFailures";

export type RowState = "run" | "ok" | "bad";
export const emptyModel = (): FormModel => ({
  id: "",
  context: 0,
  output: 0,
  uiId: crypto.randomUUID(),
});
export type FormModel = {
  id: string;
  context: number;
  output: number;
  uiId: string;
  state?: RowState;
  /**
   * A check that still stands saw it reason with no reasoning setting sent.
   * Dropped once the line or the connection's checked settings change.
   */
  reasonsOnItsOwn?: boolean;
  /** Its check that counts is the first mate's computer's; shown only while the line is Checked. */
  checkedOnHome?: boolean;
  reasoningProfile?: string;
  reasoningChoice?: "find" | "own";
  statedReasoning?: CustomStatedReasoning;
  /** A person chose this line's profile, or it was saved: an exact ID match never replaces it. */
  profileChosen?: boolean;
  cacheRetention?: "none" | "short" | "long";
  name?: string;
  prices?: PriceText;
};
/** A line nobody chose a profile for takes its exact catalog match, or none. */
export function withExactProfile(
  row: FormModel,
  protocol: CustomApiView["protocol"],
  profiles: readonly CustomCapabilityProfile[],
): FormModel {
  if (row.profileChosen) return row;
  const pick = customExactProfile(profiles, protocol, row.id);
  if (pick === row.reasoningProfile) return row;
  return { ...row, reasoningProfile: pick, cacheRetention: customDefaultCacheRetention(protocol) };
}
/** `saved`: a secret value the owner already holds; left empty, it is kept at the same address. */
export const emptyHeader = () => ({
  name: "",
  value: "",
  secret: true,
  saved: false,
  uiId: crypto.randomUUID(),
});
export type FormHeader = ReturnType<typeof emptyHeader>;
export type Field =
  | "name"
  | "address"
  | "http"
  | "key"
  | "reader"
  | "headers"
  | "certificates"
  | "models"
  | "budget"
  | "save";
export type Errors = Partial<Record<Field, string>>;
export type RowError = { text: string; at: "id" | "sizes" | "model" | "price" | "reasoning" };

export const sizesUnknown = () =>
  placeCustomApiFailure("limits", { address: "", stage: "check" }).text;
export const ROW_DOT: Record<RowState | "none", { tone: StatusDotTone; readonly label: string }> = {
  none: {
    tone: "ring",
    get label() {
      return m.accountsCustomApiRowNotChecked();
    },
  },
  run: {
    tone: "busy",
    get label() {
      return m.accountsCustomApiRowChecking();
    },
  },
  ok: {
    tone: "ok",
    get label() {
      return m.accountsCustomApiRowChecked();
    },
  },
  bad: {
    tone: "danger",
    get label() {
      return m.accountsCustomApiRowFailed();
    },
  },
};
/** The address as typed, the key an approval is remembered under. */
export const addressKey = (value: string) => value.trim().replace(/\/+$/, "");
/** The host an address names, as the exception's words call it. */
export const hostOf = (value: string) => {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
};
/** Marks where a part drawn in its own type sits in a sentence, so the sentence stays one message. */
export const PART_MARK = "\u0000";
export const aroundPart = (text: string): [string, string] => {
  const [before = "", after = ""] = text.split(PART_MARK);
  return [before, after];
};
