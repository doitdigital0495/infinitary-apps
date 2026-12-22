import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const fileSchema = z.object({ requests: z.array(z.string()) });

/**
 * The uses whose Allow is being confirmed, kept beside Secrets in one small
 * file (`<userData>/secret-presses.json`) while it is: a press closes its
 * card at once, so if Infinitary closes before the confirmation is answered,
 * the next start says nothing ran (docs/secrets.md, "Journal and
 * reconciliation"). It holds request ids only, never a value, and grants
 * nothing. `SecretsSettings` is its one writer.
 */
export class SecretPresses {
  private readonly confirming = new Set<string>();
  private left: string[] = [];

  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (parsed.success) this.left = parsed.data.requests;
    } catch {
      // No file, or one this build cannot read: no press was cut off.
    }
  }

  /** Marks these uses for as long as `answer` runs. */
  async during(requests: readonly string[], answer: () => Promise<void>): Promise<void> {
    if (requests.length === 0) return answer();
    for (const request of requests) this.confirming.add(request);
    this.save();
    try {
      await answer();
    } finally {
      for (const request of requests) this.confirming.delete(request);
      this.save();
    }
  }

  /** The uses an earlier run was confirming when it closed, until `told`. */
  cutOff(): readonly string[] {
    return this.left;
  }

  told(): void {
    if (this.left.length === 0) return;
    this.left = [];
    this.save();
  }

  private save(): void {
    if (!this.file) return;
    const requests = [...new Set([...this.left, ...this.confirming])];
    try {
      if (requests.length === 0) {
        rmSync(this.file, { force: true });
        return;
      }
      mkdirSync(dirname(this.file), { recursive: true });
      const next = `${this.file}.next`;
      writeFileSync(next, `${JSON.stringify({ requests })}\n`, { mode: 0o600 });
      renameSync(next, this.file);
    } catch {
      // The mark only explains a press a close cuts off; a full disk never stops the press itself.
    }
  }
}
