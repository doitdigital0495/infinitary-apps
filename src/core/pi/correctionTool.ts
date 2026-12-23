import { Type } from "typebox";
import {
  type CorrectionCaseRequest,
  correctionCaseRequestSchema,
} from "../decisions/correctionCases";
import { boundTool, stringEnum } from "../session/tools";

/** Reach for an already flagged case, not a duty to inspect other replies. */
export function createCorrectionTool(handle: (request: CorrectionCaseRequest) => Promise<unknown>) {
  return boundTool({
    name: "correction_case",
    label: "Handle a flagged correction",
    // i18n-exempt: served to the first mate, stays English
    description:
      "Only for the correction-review wake's case, whose words say which op comes when. recover confirms only a matching saved revision; guide with no task ids finishes without interrupting anyone. Never writes directions or authorizes work. Its fields reach, secondReach, projectId, directionId, untilTask, expectedRevision, reply, answersMessage and explicitSourceId are in the correction-case guide, read before this call.",
    parameters: Type.Object({
      op: stringEnum(["inspect", "offer", "ignore", "recover", "guide"]),
      inputId: Type.Integer(),
      reach: Type.Optional(Type.String()),
      secondReach: Type.Optional(Type.String()),
      projectId: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      directionId: Type.Optional(Type.String()),
      untilTask: Type.Optional(Type.String()),
      expectedRevision: Type.Optional(Type.Integer()),
      affectedTaskIds: Type.Optional(Type.Array(Type.String())),
      reply: Type.Optional(Type.String()),
      answersMessage: Type.Optional(Type.Integer()),
      explicitSourceId: Type.Optional(Type.String()),
    }),
    run: async (value) => ({
      text: JSON.stringify(await handle(correctionCaseRequestSchema.parse(value))),
    }),
  });
}
