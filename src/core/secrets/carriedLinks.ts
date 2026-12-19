import { z } from "zod";
import { openBeside, sealBeside } from "./besideArchive";
import { canonical } from "./custody";
import { type RecoveryFiles, type RecoveryLink, recoveryLinkSchema } from "./recoveryArchive";

const KIND = "infinitary-standby-links/1";

/**
 * A copy's or a move's archive and its key, with the linked credentials sealed
 * beside them when the home has any (docs/devices.md, "Secrets on a computer
 * that keeps a copy").
 */
export type SealedForCopies = RecoveryFiles & { links?: string };

const carriedSchema = z.object({ format: z.literal(1), links: z.array(z.unknown()) });

export function sealLinks(files: RecoveryFiles, links: RecoveryLink[]): string {
  const carried = { format: 1, links: z.array(recoveryLinkSchema).parse(links) };
  return sealBeside(files, KIND, Buffer.from(canonical(carried)));
}

/**
 * The links carried beside `files`; undefined when they were sealed for
 * another archive or do not authenticate. A link of a kind this version does
 * not know, from a newer home, is left out: the values and the links it can
 * read still cross.
 */
export function openLinks(files: RecoveryFiles, sealed: string): RecoveryLink[] | undefined {
  const parsed = carriedSchema.safeParse(openBeside(files, KIND, sealed));
  if (!parsed.success) return undefined;
  return parsed.data.links.flatMap((link) => {
    const known = recoveryLinkSchema.safeParse(link);
    return known.success ? [known.data] : [];
  });
}
