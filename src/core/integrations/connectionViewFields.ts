import type { IntegrationView } from "@shared/integrations";
import type { IntegrationConnection } from "./binding";

/**
 * The fields of a row's view that a connection carries as its own facts, each
 * present only when its kind gave one, so a new kind's facts join here rather
 * than in the service.
 */
export function connectionViewFields(connection: IntegrationConnection): Partial<IntegrationView> {
  return {
    ...(connection.runsAt ? { runsAt: connection.runsAt } : {}),
    ...(connection.door ? { door: connection.door } : {}),
    ...(connection.onepassword ? { onepassword: connection.onepassword } : {}),
    ...(connection.signIn ? { signIn: true as const } : {}),
    ...(connection.held ? { held: connection.held } : {}),
    ...(connection.bank ? { bank: connection.bank } : {}),
    ...(connection.clickup ? { clickup: connection.clickup } : {}),
  };
}
