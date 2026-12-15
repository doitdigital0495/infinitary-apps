import { z } from "zod";

const bytes = z.number().int().nonnegative();
const growth = z.number().int().positive();
const taskId = z.string().min(1).max(128);
const program = z.string().min(1).max(256);
const root = z.enum(["working-copy", "temp", "evidence", "task"]);

export const diskGrowthSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("task-file"),
    taskId,
    root,
    program,
    sizeBytes: bytes,
    path: z
      .string()
      .min(1)
      .max(4096)
      .refine((path) => !/^[\\/]|^[A-Za-z]:|\0/.test(path) && !path.split(/[\\/]/).includes("..")),
    growthBytesPerMinute: growth,
    readsItToo: z.boolean(),
  }),
  z.object({ kind: z.literal("other-program"), program, growthBytesPerMinute: growth }),
  z.object({
    kind: z.literal("task-folder"),
    basis: z.enum(["allocated", "logical"]),
    taskId,
    root,
    sizeBytes: bytes,
    growthBytesPerMinute: growth,
  }),
]);
export type DiskGrowth = z.infer<typeof diskGrowthSchema>;
export type DiskRoot = z.infer<typeof root>;

export const diskPauseSchema = z.object({
  id: z.uuid(),
  taskId,
  program,
  at: z.number().int().nonnegative(),
  file: diskGrowthSchema.options[0].pick({ path: true, root: true }).optional(),
});
export type DiskPause = z.infer<typeof diskPauseSchema>;

const location = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["app-data", "helper-data", "work-area", "task-area"]) }),
  z.object({ kind: z.literal("task-root"), taskId, root }),
]);
export type DiskLocation = z.infer<typeof location>;

export const diskReceiptSchema = z.object({
  epoch: z.uuid(),
  through: z.number().int().positive(),
  volumes: z.array(z.number().int().positive()),
  pauses: z.array(z.uuid()).max(32).optional(),
});
export type DiskReceipt = z.infer<typeof diskReceiptSchema>;

const volume = z
  .object({
    id: z.number().int().positive(),
    location: location.optional(),
    volumeIdentity: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    /** Space available to an ordinary program, as df's Avail. */
    freeBytes: bytes,
    totalBytes: bytes.positive(),
    /** Space the file system counts as used, as df's Used; absent from an older computer. */
    usedBytes: bytes.optional(),
    /**
     * This round's probe found the app's own data folder on this volume. A
     * warning keeps the location it started with, so this, never `location`,
     * says which volume holds that folder now; absent from an older computer.
     */
    holdsAppData: z.literal(true).optional(),
    state: z.enum(["unknown", "normal", "low", "filling"]),
    qualifying: z.object({ state: z.enum(["low", "filling"]), freeBytes: bytes }).optional(),
    diagnosing: z.boolean(),
    growth: z.array(diskGrowthSchema).max(8),
  })
  .refine(
    (reading) =>
      reading.freeBytes <= reading.totalBytes &&
      (reading.usedBytes === undefined || reading.usedBytes <= reading.totalBytes),
  );
export const diskResourcesSchema = z.object({
  /** The platform could not read one or more of the known work locations. */
  incomplete: z.boolean(),
  volumes: z.array(volume),
  paused: z.array(diskPauseSchema).max(32).optional(),
});
export type DiskResources = z.infer<typeof diskResourcesSchema>;

export const diskObservationSchema = z.object({
  epoch: z.uuid(),
  sequence: z.number().int().positive(),
  disk: diskResourcesSchema,
});
export type DiskObservation = z.infer<typeof diskObservationSchema>;
