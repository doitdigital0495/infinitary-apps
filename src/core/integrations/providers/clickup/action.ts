import type { IntegrationScope } from "@shared/writeAsk";
import { z } from "zod";
import type { IntegrationActionSpec, IntegrationCaller } from "../../binding";
import type { ClickUpGroup } from "./groups";
import type { ClickUpMethod } from "./routes";

/**
 * What a named ClickUp action is made of (docs/integrations.md, "ClickUp"):
 * its words, its rule facts, the input it checks before anyone is asked, and
 * `run`, which reaches ClickUp only through a `ClickUpCall`.
 */

/** Words the caller reads as a refusal: nothing was changed. */
export class ClickUpRefusal extends Error {
  constructor(
    message: string,
    /** ClickUp's own status, when its answer is what refused. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The largest file an action attaches or saves. */
export const CLICKUP_FILE_MAX = 25 * 1024 * 1024;
export type ClickUpFile = { name: string; type: string; bytes: Buffer };
/** What a caller gets for an action that saves a file, in place of words. */
export class ClickUpFileAnswer {
  constructor(readonly file: ClickUpFile) {}
}

export type ClickUpSend = {
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  file?: ClickUpFile;
};

/** One call's reach into the row's workspace. */
export type ClickUpCall = {
  workspace: string;
  /** The ClickUp user the token belongs to. */
  user: string;
  caller: IntegrationCaller;
  now: () => number;
  /** A GET, waiting out a rate limit; throws `ClickUpRefusal` when ClickUp does not answer it. */
  read: (path: string, query?: Record<string, unknown>) => Promise<unknown>;
  /** One write, sent once and never retried. */
  write: (
    method: Exclude<ClickUpMethod, "GET">,
    path: string,
    send?: ClickUpSend,
  ) => Promise<unknown>;
  /** The file a task names on the computer it runs on; the `path` it answers is where the file really is, links followed. */
  localFile: (
    path: string,
  ) => Promise<{ name: string; path: string; bytes: Buffer; sha256: string }>;
  /** A file ClickUp serves from its attachment address, asked for without the token. */
  attachment: (url: string) => Promise<{ type?: string; bytes: Buffer }>;
};

export type ClickUpInputShape = Record<string, z.ZodType>;

export type ClickUpAction = Omit<IntegrationActionSpec, "label" | "group" | "input"> & {
  label: () => string;
  group: ClickUpGroup;
  input: z.ZodType;
  /** The input's fields, which an old call's loosely typed values are read against (`oldNames.ts`). */
  fields: ClickUpInputShape;
  // biome-ignore lint/suspicious/noExplicitAny: `input` already checked the value; `action` ties the two types together
  run: (input: any, call: ClickUpCall) => Promise<unknown>;
};

type Declared<S extends ClickUpInputShape> = Omit<
  ClickUpAction,
  "group" | "input" | "fields" | "run" | "scope"
> & {
  fields: S;
  /** Why fields that are each fine do not go together. */
  check?: (input: z.output<z.ZodObject<S>>) => string | undefined;
  scope?: (input: z.output<z.ZodObject<S>>) => IntegrationScope;
  run: (input: z.output<z.ZodObject<S>>, call: ClickUpCall) => Promise<unknown>;
};

/** Declares the actions of one group, each with its input's type carried into its checks and its run. */
export function actionsOf(group: ClickUpGroup) {
  return <S extends ClickUpInputShape>(declared: Declared<S>): ClickUpAction => {
    const { fields, check, scope, ...rest } = declared;
    const input = z.strictObject(fields).superRefine((value, ctx) => {
      const wrong = check?.(value as z.output<z.ZodObject<S>>);
      if (wrong) ctx.addIssue({ code: "custom", message: wrong });
    });
    return {
      ...rest,
      group,
      fields,
      input,
      ...(scope ? { scope: scope as (input: unknown) => IntegrationScope } : {}),
    };
  };
}

/** `{name}` in a path from the input, and `{workspace}` from the row. */
export function pathWith(
  template: string,
  input: Record<string, unknown>,
  call: Pick<ClickUpCall, "workspace">,
): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name === "workspace" ? call.workspace : encodeURIComponent(String(input[name])),
  );
}

/** The input's fields a path does not hold, which are its query or its body. */
export function besides(
  input: Record<string, unknown>,
  names: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([name, value]) => !names.includes(name) && value !== undefined),
  );
}

export function idsIn(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((found) => found[1] as string);
}

/** A read whose answer is ClickUp's own: the ids go in the path and every other field in the query. */
export function plainRead(template: string) {
  const ids = idsIn(template);
  return (input: Record<string, unknown>, call: ClickUpCall): Promise<unknown> =>
    call.read(pathWith(template, input, call), besides(input, ids));
}
