import { i18n, type MessageKey } from "../../i18n/i18n";
import { useEffect, useRef, useState } from "react";
import { registerWindowFlush } from "../../app/windowLifecycle";

import { bookmarkTextValid, GoneError, type BookmarkStore, type ReaderBookmark } from "./bookmarks";
import type { ReaderBookmarkPlace } from "./renderer";

interface State {
  store?: BookmarkStore;
  status: "empty" | "loading" | "ready" | "error";
  items: ReaderBookmark[];
  busy: boolean;
  error: string;
  notice: string;
}

export function useBookmarks(store?: BookmarkStore) {
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<State>({
    store,
    status: store ? "loading" : "empty",
    items: [],
    busy: false,
    error: "",
    notice: "",
  });
  const session = useRef<{
    store?: BookmarkStore;
    active: boolean;
    busy: boolean;
    /** The action running, if any, and how many started, for a reading again to wait on. */
    pending?: Promise<void>;
    actions: number;
  } | null>(null);
  useEffect(() => {
    const current: NonNullable<typeof session.current> = {
      store,
      active: true,
      busy: false,
      actions: 0,
    };
    session.current = current;
    // Closing the window waits for a bookmark being added, renamed or removed, as for notes.
    const stopFlush = registerWindowFlush(async () => {
      await current.pending;
    });
    setState({
      store,
      status: store ? "loading" : "empty",
      items: [],
      busy: false,
      error: "",
      notice: "",
    });
    if (store)
      void store.load().then(
        (items) => {
          if (current.active) setState((state) => ({ ...state, items, status: "ready" }));
        },
        () => {
          if (current.active)
            setState((state) => ({
              ...state,
              status: "error",
              error: i18n().t("bookmarks.loadFailed"),
            }));
        },
      );
    return () => {
      current.active = false;
      stopFlush();
    };
  }, [store, reload]);
  const visible =
    state.store === store
      ? state
      : {
          store,
          status: store ? ("loading" as const) : ("empty" as const),
          items: [],
          busy: false,
          error: "",
          notice: "",
        };

  // Reads the bookmarks again, keeping the list shown meanwhile; after any action running, and
  // again when one ran while they were read.
  async function refresh() {
    const current = session.current;
    if (!store || current?.store !== store) return;
    while (current.active) {
      // Checked and counted in one step, so no action starts unseen before the reading.
      if (current.pending) {
        await current.pending;
        continue;
      }
      const started = current.actions;
      const items = await store.load().catch(() => null);
      if (!current.active || items === null) return;
      if (current.busy || current.actions !== started) continue;
      setState((state) => ({ ...state, items, status: "ready", error: "" }));
      return;
    }
  }

  async function run(
    action: (
      store: BookmarkStore,
      active: () => boolean,
    ) => Promise<{ items?: ReaderBookmark[]; notice: MessageKey }>,
    feedback?: (message: string) => void,
    // The bookmark acted on, which leaves the list when the store no longer holds it.
    id?: string,
  ): Promise<boolean> {
    const current = session.current;
    if (
      !store ||
      current?.store !== store ||
      !current.active ||
      current.busy ||
      visible.status !== "ready"
    )
      return false;
    current.busy = true;
    current.actions += 1;
    let settle = () => {};
    current.pending = new Promise<void>((resolve) => (settle = resolve));
    setState((state) => ({ ...state, busy: true, error: "", notice: "" }));
    try {
      const result = await action(store, () => current.active);
      if (!current.active) return false;
      const notice = i18n().t(result.notice);
      // Feedback, such as the Reader's floating notice, is the only notice of its action.
      feedback?.(notice);
      setState((state) => ({
        ...state,
        items: result.items ?? state.items,
        notice: feedback ? "" : notice,
      }));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : i18n().t("bookmarks.saveFailed");
      if (current.active && error instanceof GoneError && id)
        setState((state) => ({ ...state, items: state.items.filter((item) => item.id !== id) }));
      if (current.active && feedback) feedback(message);
      else if (current.active) setState((state) => ({ ...state, error: message }));
      return false;
    } finally {
      current.busy = false;
      current.pending = undefined;
      settle();
      if (current.active) setState((state) => ({ ...state, busy: false }));
    }
  }

  return {
    ...visible,
    retry: () => {
      if (!session.current?.busy) setReload((count) => count + 1);
    },
    /** Reads the bookmarks again, as a sync changed them, keeping those shown meanwhile. */
    refresh: () => void refresh(),
    create: (
      capture: () => Promise<ReaderBookmarkPlace | null>,
      label: string,
      feedback?: (message: string) => void,
    ) =>
      run(async (store, active) => {
        label = label.trim();
        if (!bookmarkTextValid(label, 80)) throw Error(i18n().t("bookmarks.invalidLabel"));
        const place = await capture();
        if (!active()) throw Error(i18n().t("bookmarks.bookChanged"));
        if (!place) throw Error(i18n().t("bookmarks.captureFailed"));
        const { duplicate, bookmark } = await store.create(place, label);
        return {
          items: visible.items.some((item) => item.id === bookmark.id)
            ? visible.items.map((item) => (item.id === bookmark.id ? bookmark : item))
            : [...visible.items, bookmark],
          notice: duplicate ? "bookmarks.duplicate" : "bookmarks.saved",
        };
      }, feedback),
    rename: (id: string, label: string) =>
      run(
        async (store) => {
          label = label.trim();
          if (!bookmarkTextValid(label, 80)) throw Error(i18n().t("bookmarks.invalidLabel"));
          await store.rename(id, label);
          return {
            items: visible.items.map((item) => (item.id === id ? { ...item, label } : item)),
            notice: "bookmarks.renamed",
          };
        },
        undefined,
        id,
      ),
    remove: (id: string) =>
      run(
        async (store) => {
          await store.remove(id);
          return {
            items: visible.items.filter((item) => item.id !== id),
            notice: "bookmarks.removed",
          };
        },
        undefined,
        id,
      ),
  };
}
