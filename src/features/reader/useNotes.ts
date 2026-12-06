import { i18n, type MessageKey } from "../../i18n/i18n";
import { useEffect, useRef, useState } from "react";
import { registerWindowFlush } from "../../app/windowLifecycle";
import { GoneError } from "./bookmarks";
import {
  noteBodyValid,
  visibleNotes,
  type NoteOrder,
  type NoteStore,
  type NotePassage,
  type ReaderNote,
} from "./notes";

export function useNotes(store?: NoteStore) {
  const [view, setView] = useState({ store, query: "", order: "creation" as NoteOrder });
  // Owned here, above the conditionally mounted panel; reloads keep these choices.
  if (view.store !== store) setView({ store, query: "", order: "creation" });
  const query = view.store === store ? view.query : "";
  const order = view.store === store ? view.order : "creation";
  const [reload, setReload] = useState(0);
  const [state, setState] = useState({
    store,
    status: store ? "loading" : "empty",
    items: [] as ReaderNote[],
    busy: false,
    error: "",
    notice: "",
  });
  const session = useRef<{
    store?: NoteStore;
    active: boolean;
    pending?: Promise<boolean>;
    /** Actions started, so a reading again knows one ran meanwhile. */
    actions: number;
  } | null>(null);
  useEffect(() => {
    const current: NonNullable<typeof session.current> = { store, active: true, actions: 0 };
    session.current = current;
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
              error: i18n().t("notes.loadFailed"),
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
          status: store ? "loading" : "empty",
          items: [] as ReaderNote[],
          busy: false,
          error: "",
          notice: "",
        };
  // Reads the notes again, keeping the list shown meanwhile; after any action running, and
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
      if (current.pending || current.actions !== started) continue;
      setState((state) => ({ ...state, items, status: "ready", error: "" }));
      return;
    }
  }
  function run(
    action: (store: NoteStore) => Promise<(items: ReaderNote[]) => ReaderNote[]>,
    notice: MessageKey,
    // The note acted on, which leaves the list when the store no longer holds it.
    id?: string,
  ): Promise<boolean> {
    const current = session.current;
    if (!store || current?.store !== store || !current.active || visible.status !== "ready")
      return Promise.resolve(false);
    // Another note action is still running: say so rather than do nothing.
    if (current.pending) {
      setState((state) => ({ ...state, error: i18n().t("reader.waitAction") }));
      return Promise.resolve(false);
    }
    current.actions += 1;
    setState((state) => ({ ...state, busy: true, error: "", notice: "" }));
    const pending = (async () => {
      try {
        const update = await action(store);
        if (!current.active) return false;
        setState((state) => ({ ...state, items: update(state.items), notice: i18n().t(notice) }));
        return true;
      } catch (error) {
        if (current.active)
          setState((state) => ({
            ...state,
            items:
              error instanceof GoneError && id
                ? state.items.filter((item) => item.id !== id)
                : state.items,
            error: error instanceof Error ? error.message : i18n().t("notes.saveFailed"),
          }));
        return false;
      } finally {
        current.pending = undefined;
        if (current.active) setState((state) => ({ ...state, busy: false }));
      }
    })();
    current.pending = pending;
    return pending;
  }
  return {
    ...visible,
    query,
    order,
    visibleItems: visibleNotes(visible.items, query, order),
    setQuery: (query: string) => setView({ store, query, order }),
    setOrder: (order: NoteOrder) => {
      if (order === "creation" || order === "reading") setView({ store, query, order });
    },
    retry: () => {
      if (!session.current?.pending) setReload((count) => count + 1);
    },
    /** Forgets the last action's error, as a note editor or confirmation opens. */
    clearError: () => setState((state) => (state.error ? { ...state, error: "" } : state)),
    /** Reads the notes again, as a sync changed them, keeping those shown meanwhile. */
    refresh: () => void refresh(),
    /** An empty body saves a highlight: the passage marked without a note. */
    create: (place: NotePassage, body: string) => {
      body = body.trim();
      return run(
        async (store) => {
          if (!noteBodyValid(body)) throw Error(i18n().t("notes.invalidBody"));
          const note = await store.create(place, body);
          return (items) => [...items, note];
        },
        body ? "notes.saved" : "notes.highlighted",
      );
    },
    edit: (id: string, body: string) =>
      run(
        async (store) => {
          body = body.trim();
          if (!noteBodyValid(body)) throw Error(i18n().t("notes.invalidBody"));
          await store.edit(id, body);
          return (items) => items.map((item) => (item.id === id ? { ...item, body } : item));
        },
        "notes.updated",
        id,
      ),
    remove: (id: string) =>
      run(
        async (store) => {
          await store.remove(id);
          return (items) => items.filter((item) => item.id !== id);
        },
        "notes.removed",
        id,
      ),
  };
}
