import type { HostPageStorage } from "@core/host";
import type { ProtocolSend } from "./wheelScroll";

/**
 * The storage key a page's top document keeps its own storage under: its
 * origin and a closing slash (`http://127.0.0.1:5173/`). A frame's key, a
 * partitioned one and an opaque origin's have another shape, and are never
 * a page's own.
 */
const FIRST_PARTY_KEY = /^https?:\/\/[^/^\s]+\/$/;

/**
 * A page's own local or session storage (docs/task-browser.md, "Saved
 * sign-ins"), over the page's protocol by its top frame's own storage key.
 * The protocol finds that storage in this page alone, by that key, so a
 * frame's storage, another origin's, or a page that moved on is never
 * read or written. A local clear goes through the browser's site data
 * (`clearLocal`), whether or not a page is on the origin; that does not
 * reach session storage, which each page keeps for itself, so a session
 * clear empties this page's own when it is on the origin.
 */
export function pageStorage(
  send: ProtocolSend,
  isLocalStorage: boolean,
  clearLocal: (origin: string) => Promise<void>,
): HostPageStorage {
  const ownKey = async (): Promise<string | undefined> => {
    const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
    const { storageKey } = await send<{ storageKey?: string }>("Storage.getStorageKey", {
      frameId: frameTree.frame.id,
    });
    return storageKey && FIRST_PARTY_KEY.test(storageKey) ? storageKey : undefined;
  };
  return {
    read: async () => {
      const key = await ownKey().catch(() => undefined);
      if (!key) return undefined;
      const { entries } = await send<{ entries?: string[][] }>("DOMStorage.getDOMStorageItems", {
        storageId: { storageKey: key, isLocalStorage },
      });
      return {
        origin: key.slice(0, -1),
        items: (entries ?? []).flatMap(([name, value]) =>
          typeof name === "string" && typeof value === "string"
            ? [[name, value] as [string, string]]
            : [],
        ),
      };
    },
    write: async (storage) => {
      const key = await ownKey();
      if (!key || key !== `${storage.origin}/`) throw new Error("the page is not on that origin");
      for (const [name, value] of storage.items) {
        await send("DOMStorage.setDOMStorageItem", {
          storageId: { storageKey: key, isLocalStorage },
          key: name,
          value,
        });
      }
    },
    clear: async (origin) => {
      if (isLocalStorage) {
        await clearLocal(origin);
        return;
      }
      const key = await ownKey().catch(() => undefined);
      if (key !== `${origin}/`) return;
      await send("DOMStorage.clear", { storageId: { storageKey: key, isLocalStorage } });
    },
  };
}
