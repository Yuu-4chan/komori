import { invoke, isTauri } from "@tauri-apps/api/core";
import { registerWindowFlush } from "../../app/windowLifecycle";

export interface StartupPreferences {
  launchAtStartup: boolean;
  restoreLastBook: boolean;
  rememberWindowSize: boolean;
  minimizeToTray: boolean;
  startInTray: boolean;
  checkForUpdates: boolean;
}
export const defaultStartupPreferences: StartupPreferences = {
  launchAtStartup: false,
  restoreLastBook: true,
  rememberWindowSize: true,
  minimizeToTray: false,
  startInTray: false,
  checkForUpdates: true,
};
export async function getStartupPreferences(): Promise<StartupPreferences> {
  if (!isTauri()) throw Error("Startup choices need the Komori desktop app.");
  return invoke("get_startup_preferences");
}
export async function saveStartupPreferences(
  changes: Partial<StartupPreferences>,
): Promise<StartupPreferences> {
  if (!isTauri()) throw Error("Startup choices need the Komori desktop app.");
  const writing = invoke<StartupPreferences>("save_startup_preferences", { changes });
  const stop = registerWindowFlush(() => writing);
  try {
    return await writing;
  } finally {
    stop();
  }
}
export async function rememberLastBook(id: string): Promise<void> {
  if (!isTauri()) return;
  const writing = invoke("remember_last_book", { id }).catch(() => {});
  const stop = registerWindowFlush(() => writing);
  try {
    await writing;
  } finally {
    stop();
  }
}
/** Whether this new installation's setup has yet to be finished or skipped. */
export async function getSetupPending(): Promise<boolean> {
  return isTauri() && (await invoke<unknown>("get_setup_pending")) === true;
}
export async function finishSetup(): Promise<void> {
  if (!isTauri()) return;
  const writing = invoke<void>("finish_setup");
  const stop = registerWindowFlush(() => writing);
  try {
    await writing;
  } finally {
    stop();
  }
}
/** Whether the Reader's one hint, for a new installation's first book, has yet to be seen. */
export async function getReaderHintPending(): Promise<boolean> {
  return isTauri() && (await invoke<unknown>("get_reader_hint_pending")) === true;
}
export async function endReaderHint(): Promise<void> {
  if (isTauri()) await invoke("end_reader_hint");
}
export async function getStartupBook(): Promise<string | null> {
  if (!isTauri()) return null;
  const id = await invoke<unknown>("get_startup_book");
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id
    : null;
}
