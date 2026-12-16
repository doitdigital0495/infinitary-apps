import type { Provider } from "@earendil-works/pi-ai";

/** xAI's API, as Pi's own Grok provider names it. */
const XAI_API_URL = "https://api.x.ai/v1";

/**
 * The stand-in xAI every Grok turn and picture asks when nothing nearer names
 * one: an unpackaged run's `INFINITARY_XAI_URL` (`standIns.ts`). A journey's
 * made-up Grok sign-in is a real sign-in to the app, so without it the first
 * mate and the crew send that sign-in and their words to xAI (INF-14138).
 */
let standIn: string | undefined;

/** Points every runtime made from now on, and every picture, at `url`, or at xAI without one. */
export function standInXai(url: string | undefined): void {
  standIn = url;
}

export function xaiApiUrl(): string {
  return standIn ?? XAI_API_URL;
}

/**
 * Pi sends a turn to the address its model names, so each Grok model names
 * the stand-in. Pi lays the app's models.json over this provider afterwards,
 * so a journey whose models.json gives Grok an address of its own keeps it.
 */
export function atXaiStandIn(stock: Provider): Provider {
  const baseUrl = standIn;
  if (baseUrl === undefined) return stock;
  const there = <M extends object>(models: readonly M[]) =>
    models.map((model) => ({ ...model, baseUrl }));
  const all = stock.getAllModels?.bind(stock);
  return {
    ...stock,
    getModels: () => there(stock.getModels()),
    // The list Pi reads in place of the one above once models.json says
    // anything of Grok, an address or not.
    ...(all ? { getAllModels: () => there(all()) } : {}),
  };
}
