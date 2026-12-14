import { ToggleSetting } from "../../components/ui/ToggleSetting";
import {
  ArrowCounterClockwiseIcon,
  CardsIcon,
  CaretDownIcon,
  CaretUpDownIcon,
  CheckIcon,
  CircleNotchIcon,
  PencilSimpleIcon,
  PlugsConnectedIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { registerWindowFlush } from "../../app/windowLifecycle";
import { listDictionaries, type DictionarySummary } from "../dictionary/dictionaryApi";
import { dictionariesChanged } from "../dictionary/sourcePolicy";
import { defaultLookupLanguage, type LookupLanguage } from "../dictionary/lookupLanguage";
import lapisLicense from "../../../src-tauri/vendor/lapis/LICENSE.txt?raw";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { TextField } from "../../components/ui/TextField";
import { Select } from "../../components/ui/Select";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { IconButton } from "../../components/ui/IconButton";
import { i18n, useI18n, type MessageKey } from "../../i18n/i18n";
import { isAndroid } from "../../app/platform";
import {
  allowAnkiDroid,
  ankiError,
  isAnkiDroidProblem,
  openAnkiDroidStore,
  type AnkiDroidProblem,
  createDeck,
  createLapis,
  discoverAnki,
  defaultDuplicateScope,
  loadAnki,
  lowercaseAnkiTags,
  saveAnki,
  type AnkiDiscovery,
  type AnkiPreferences,
} from "./ankiApi";
import { checkNote, forgetRequest, pendingRequests, type PendingRequest } from "./ankiApi";
import { ExternalLink } from "../dictionary/ExternalLink";
import {
  configurationProblem,
  currentMapping,
  lapisDefault,
  lapisDefaults,
  lapisMapping,
  lapisMissingChoices,
  placeholders,
  tagProblem,
  validTemplate,
} from "./templates";
import { SettingsLoadError } from "../../components/ui/SettingsLoadError";

/** The Lapis note type Komori bundles: its upstream repository and pinned commit. */
export const lapisRepository = "https://github.com/donkuri/lapis";
export const lapisCommit = "f4eb29bd4129ae1dde068c64cf6557b7603462dc";
/** A status written when shown, so it follows the interface language. */
type Message = () => string;
/** How long Settings > Anki waits after an edit before saving it. */
const AUTOSAVE_PAUSE_MS = 400;
const say =
  (key: MessageKey, values?: Record<string, string | number>): Message =>
  () =>
    i18n().t(key, values);

export function AnkiSettings({
  lookupLanguage = defaultLookupLanguage,
}: {
  /** What a new deck is first named for. */
  lookupLanguage?: LookupLanguage;
}) {
  const { t } = useI18n();
  const [prefs, setPrefs] = useState<AnkiPreferences | null>(null);
  const [discovery, setDiscovery] = useState<AnkiDiscovery | null>(null);
  // A newly chosen note type is being tested: the card stays on the last discovery, and nothing
  // is saved until the new one answers.
  const [stale, setStale] = useState(false);
  const [connection, setConnection] = useState<
    "checking" | "connected" | "disconnected" | "unchecked" | AnkiDroidProblem
  >("checking");
  const [dictionaries, setDictionaries] = useState<DictionarySummary[]>([]);
  const [dictionaryFailed, setDictionaryFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [saveMessage, setSaveMessage] = useState<Message>(() => () => "");
  const saveStatusId = useId();
  const [message, setMessage] = useState<Message>(() => say("ankiSettings.loading"));
  // The saved configuration could not be read: the card offers Try again.
  const [loadFailed, setLoadFailed] = useState(false);
  const [offer, setOffer] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [newDeck, setNewDeck] = useState<string | null>(null);
  const revision = useRef(0);
  const operation = useRef(false);
  // Edits save themselves once the configuration is valid, as every other settings card does.
  // `saved` is the record native holds; `pending` waits for the short pause after an edit.
  const saved = useRef<string | null>(null);
  const pending = useRef<AnkiPreferences | null>(null);
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writing = useRef<Promise<boolean>>(Promise.resolve(true));
  const mounted = useRef(true);
  const writePending = useCallback((): Promise<boolean> => {
    clearTimeout(pause.current);
    writing.current = writing.current.then(async () => {
      const next = pending.current;
      if (!next) return true;
      pending.current = null;
      if (mounted.current) {
        setSaveState("saving");
        setSaveMessage(() => say("ankiSettings.saving"));
      }
      try {
        await saveAnki(next);
        saved.current = JSON.stringify(next);
        if (mounted.current && !pending.current) {
          setSaveState("saved");
          setSaveMessage(() => say("ankiSettings.saved"));
        }
        return true;
      } catch (error) {
        // Kept to retry with the next edit or when the window closes.
        pending.current ??= next;
        if (mounted.current) {
          setSaveState("failed");
          setSaveMessage(() => () => `${i18n().t("ankiSettings.saveFailed")} ${ankiError(error)}`);
        }
        return false;
      }
    });
    return writing.current;
  }, []);
  useEffect(() => {
    mounted.current = true;
    const unregister = registerWindowFlush(writePending);
    return () => {
      mounted.current = false;
      unregister();
      // Leaving the category or the page saves what is waiting.
      void writePending();
    };
  }, [writePending]);
  useEffect(() => {
    if (!prefs || !discovery || stale || configurationProblem(prefs, discovery)) {
      pending.current = null;
      clearTimeout(pause.current);
      return;
    }
    if (JSON.stringify(prefs) === saved.current) return;
    pending.current = prefs;
    clearTimeout(pause.current);
    pause.current = setTimeout(() => void writePending(), AUTOSAVE_PAUSE_MS);
  }, [prefs, discovery, stale, writePending]);
  // With Lapis, every field without a saved choice takes Lapis's default, saved like an edit. A
  // Lapis created anew under the same name waits for Accept fields, as any note type does.
  useEffect(() => {
    if (!prefs || !discovery || stale || busy) return;
    if (prefs.model !== "Lapis" || discovery.lapis !== "compatible") return;
    const current = prefs.mappings.Lapis;
    const modelId = discovery.modelIds.Lapis;
    if (current && current.modelId !== modelId) return;
    if (!lapisMissingChoices(discovery.fields, current)) return;
    update({
      ...prefs,
      mappings: { ...prefs.mappings, Lapis: lapisMapping(discovery.fields, modelId, current) },
    });
  }, [prefs, discovery, stale, busy]);
  // Reads the saved configuration and tests the connection with it: when the card opens, and
  // from Try again after a failed read.
  function readSaved() {
    const id = ++revision.current;
    loadAnki().then(
      (value) => {
        if (revision.current === id) {
          saved.current = JSON.stringify(lowercaseAnkiTags(value));
          setPrefs(lowercaseAnkiTags(value));
          void test(value);
        }
      },
      (error) => {
        if (revision.current === id) {
          setConnection("disconnected");
          setLoadFailed(true);
          setMessage(() => () => ankiError(error));
        }
      },
    );
  }
  useEffect(() => {
    operation.current = false;
    readSaved();
    return () => {
      revision.current++;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const reload = () =>
      listDictionaries().then(
        (items) => {
          if (active) {
            setDictionaries(items.filter((d) => d.hasDefinitions || d.hasFrequency));
            setDictionaryFailed(false);
          }
        },
        () => {
          if (active) setDictionaryFailed(true);
        },
      );
    void reload();
    window.addEventListener(dictionariesChanged, reload);
    return () => {
      active = false;
      window.removeEventListener(dictionariesChanged, reload);
    };
  }, []);
  // The fields are disabled while a new note type is tested, which takes focus: it goes back.
  const modelField = useRef<HTMLDivElement>(null);
  const refocusModel = useRef(false);
  useEffect(() => {
    if (!refocusModel.current || busy) return;
    refocusModel.current = false;
    modelField.current?.querySelector("select")?.focus();
  }, [busy, discovery]);
  function update(next: AnkiPreferences, invalidate = false) {
    if (operation.current) return;
    revision.current++;
    setPrefs(next);
    setSaveState("idle");
    setSaveMessage(() => () => "");
    if (invalidate) {
      setDiscovery(null);
      setConnection("unchecked");
      setMessage(() => say("ankiSettings.testToContinueChoices"));
      setDeclined(false);
    }
  }
  async function test(next: AnkiPreferences, keepCard = false) {
    if (operation.current) return;
    operation.current = true;
    const id = ++revision.current;
    setBusy(true);
    setConnection("checking");
    if (keepCard) setStale(true);
    else setDiscovery(null);
    // The connection pill says it is checking, then connected; only what it cannot say is shown.
    setMessage(() => () => "");
    try {
      const data = await discoverAnki(next);
      if (revision.current !== id) return;
      setDiscovery(data);
      setStale(false);
      setConnection("connected");
      setMessage(() =>
        data.decks.length && data.models.length ? () => "" : say("ankiSettings.connectedEmpty"),
      );
    } catch (error) {
      if (revision.current === id) {
        setDiscovery(null);
        setStale(false);
        // The phone's status says what AnkiDroid lacks, and its button what to do.
        const problem = isAndroid && isAnkiDroidProblem(error) ? error : null;
        setConnection(problem ?? "disconnected");
        setMessage(() => (problem && problem !== "notReady" ? () => "" : () => ankiError(error)));
      }
    } finally {
      if (revision.current === id) {
        operation.current = false;
        setBusy(false);
      }
    }
  }
  // Back from the Play Store, Android's settings or AnkiDroid, the phone looks again.
  const latest = useRef({ prefs, connection, test });
  latest.current = { prefs, connection, test };
  useEffect(() => {
    if (!isAndroid) return;
    const returned = () => {
      const { prefs, connection, test } = latest.current;
      if (document.visibilityState === "visible" && prefs && connection !== "connected")
        void test(prefs);
    };
    document.addEventListener("visibilitychange", returned);
    return () => document.removeEventListener("visibilitychange", returned);
  }, []);
  async function allow(next: AnkiPreferences) {
    if (operation.current) return;
    try {
      await allowAnkiDroid();
    } catch {
      // Discovery says what is missing.
    }
    void test(next);
  }
  async function addDeck() {
    const deck = newDeck?.trim();
    if (!prefs || !deck || operation.current) return;
    operation.current = true;
    const id = ++revision.current;
    setBusy(true);
    try {
      await createDeck(prefs, deck);
      const data = await discoverAnki({ ...prefs, model: "Lapis" });
      if (id !== revision.current) return;
      const next: AnkiPreferences = {
        ...prefs,
        deck,
        deckId: data.deckIds[deck] ?? null,
        model: "Lapis",
        mappings: {
          ...prefs.mappings,
          Lapis: prefs.mappings.Lapis ?? lapisDefaults(data.fields, data.modelIds.Lapis),
        },
      };
      setPrefs(next);
      setDiscovery(data);
      setNewDeck(null);
      if (!configurationProblem(next, data)) {
        await saveAnki(next);
        saved.current = JSON.stringify(next);
      }
      if (id === revision.current) {
        setMessage(() => () => i18n().t("ankiSettings.newDeckReady", { deck }));
      }
    } catch (error) {
      if (id === revision.current) {
        setNewDeck(null);
        setMessage(() => () => ankiError(error));
      }
    } finally {
      if (id === revision.current) {
        operation.current = false;
        setBusy(false);
      }
    }
  }
  async function acceptLapis() {
    if (!prefs || operation.current) return;
    operation.current = true;
    const id = ++revision.current;
    setBusy(true);
    try {
      const outcome = await createLapis(prefs);
      if (id !== revision.current) return;
      setOffer(false);
      const data = await discoverAnki(prefs);
      if (id !== revision.current) return;
      setDiscovery(data);
      setMessage(() =>
        say(outcome === "uncertain" ? "ankiSettings.lapisUncertain" : "ankiSettings.lapisReady"),
      );
    } catch (error) {
      if (id === revision.current) {
        setOffer(false);
        setDiscovery(null);
        setMessage(() => () => `${ankiError(error)} ${i18n().t("ankiSettings.lapisRetry")}`);
      }
    } finally {
      if (id === revision.current) {
        operation.current = false;
        setBusy(false);
      }
    }
  }
  if (!prefs)
    return (
      <div className="settings-popup anki-settings">
        <Card className="settings-card settings-card--wide" aria-busy={!loadFailed}>
          <div className="settings-card__heading">
            <span className="settings-card__icon">
              <PlugsConnectedIcon aria-hidden="true" weight="duotone" />
            </span>
            <div>
              <h2>{isAndroid ? "AnkiDroid" : t("ankiSettings.connectionTitle")}</h2>
              {isAndroid ? null : <p>{t("ankiSettings.connectionDescription")}</p>}
            </div>
          </div>
          {loadFailed ? (
            <div className="settings-list">
              <SettingsLoadError
                message={message()}
                onRetry={() => {
                  setLoadFailed(false);
                  setMessage(() => say("ankiSettings.loading"));
                  readSaved();
                }}
              />
            </div>
          ) : (
            <p className="anki-status" role="status">
              {message()}
            </p>
          )}
        </Card>
      </div>
    );
  const mapping = prefs.mappings[prefs.model];
  // Lapis's own fields, each with a reset to its default.
  const lapis = prefs.model === "Lapis" && discovery?.lapis === "compatible";
  const problem = discovery
    ? configurationProblem(prefs, discovery)
    : t("ankiSettings.testBeforeSaving");
  // A deck or note type not chosen yet only keeps Save disabled; the problem text is for a
  // saved one Anki no longer has, or for anything wrong once both are chosen.
  const shownProblem = stale || (discovery && (!prefs.deck || !prefs.model)) ? null : problem;
  const options = (items: string[], saved: string) => [
    { value: "", label: t("ankiSettings.choose") },
    ...(!items.includes(saved) && saved
      ? [{ value: saved, label: t("ankiSettings.unavailable", { name: saved }) }]
      : []),
    ...items.map((value) => ({ value, label: value })),
  ];
  const lapisSource = (
    <details className="settings-disclosure">
      <summary>
        <CaretDownIcon aria-hidden="true" weight="bold" />
        {t("ankiSettings.lapisSource")}
      </summary>
      <div className="settings-disclosure__body">
        <p>{t("ankiSettings.lapisCredits", { commit: lapisCommit })}</p>
        <pre>{lapisLicense}</pre>
      </div>
    </details>
  );
  const ankiDroidStatus: Record<typeof connection, MessageKey> = {
    checking: "ankiSettings.checking",
    connected: "ankiSettings.connectedAnkiDroid",
    disconnected: "ankiSettings.disconnected",
    unchecked: "ankiSettings.unchecked",
    notInstalled: "ankiSettings.notInstalled",
    notAllowed: "ankiSettings.notAllowed",
    notReady: "ankiSettings.notReady",
  };
  return (
    <div className="settings-popup anki-settings">
      {isAndroid ? (
        <Card className="settings-card settings-card--wide">
          <div className="anki-heading">
            <div className="settings-card__heading">
              <span className="settings-card__icon">
                <PlugsConnectedIcon aria-hidden="true" weight="duotone" />
              </span>
              <div>
                <h2>AnkiDroid</h2>
              </div>
            </div>
            <span
              className={`anki-connection anki-connection--${connection === "connected" || connection === "checking" ? connection : "disconnected"}`}
              role="status"
            >
              {t(ankiDroidStatus[connection])}
            </span>
          </div>
          {connection === "notAllowed" ? (
            <Button disabled={busy} onClick={() => void allow(prefs)}>
              {t("ankiSettings.allowAccess")}
            </Button>
          ) : connection === "notInstalled" ? (
            <Button disabled={busy} onClick={() => void openAnkiDroidStore().catch(() => {})}>
              {t("ankiSettings.getAnkiDroid")}
            </Button>
          ) : connection !== "connected" && connection !== "checking" ? (
            <Button tone="secondary" disabled={busy} onClick={() => void test(prefs)}>
              {t("ankiSettings.checkAgain")}
            </Button>
          ) : null}
          <p className={message() ? "anki-status" : "visually-hidden"} role="status">
            {message()}
          </p>
          <InterruptedRequests />
          {lapisSource}
        </Card>
      ) : (
        <Card className="settings-card settings-card--wide">
          <div className="anki-heading">
            <div className="settings-card__heading">
              <span className="settings-card__icon">
                <PlugsConnectedIcon aria-hidden="true" weight="duotone" />
              </span>
              <div>
                <h2>{t("ankiSettings.connectionTitle")}</h2>
                <p>{t("ankiSettings.connectionDescription")}</p>
              </div>
            </div>
            <span className={`anki-connection anki-connection--${connection}`} role="status">
              {t(
                connection === "checking"
                  ? "ankiSettings.checking"
                  : connection === "connected"
                    ? "ankiSettings.connected"
                    : connection === "disconnected"
                      ? "ankiSettings.disconnected"
                      : "ankiSettings.unchecked",
              )}
            </span>
          </div>
          <div className="settings-list">
            <div className="settings-field">
              <TextField
                label={t("ankiSettings.port")}
                type="number"
                min={1}
                max={65535}
                value={prefs.port ? String(prefs.port) : ""}
                disabled={busy}
                onChange={(port) => update({ ...prefs, port: Number(port) }, true)}
              />
              <p className="settings-field__hint">{t("ankiSettings.portHint")}</p>
            </div>
            <div className="settings-field">
              <TextField
                label={t("ankiSettings.key")}
                type="password"
                maxLength={256}
                autoComplete="off"
                value={prefs.key}
                disabled={busy}
                onChange={(key) => update({ ...prefs, key }, true)}
              />
              <p className="settings-field__hint">{t("ankiSettings.keyHint")}</p>
            </div>
            <div className="settings-row">
              <div>
                <strong>{t("ankiSettings.test")}</strong>
                <span>{t("ankiSettings.testHint")}</span>
              </div>
              <Button
                tone="secondary"
                disabled={
                  busy || !Number.isInteger(prefs.port) || prefs.port < 1 || prefs.port > 65535
                }
                onClick={() => void test(prefs)}
              >
                {connection === "checking"
                  ? t("ankiSettings.testingButton")
                  : t("ankiSettings.test")}
              </Button>
            </div>
          </div>
          <p className={message() ? "anki-status" : "visually-hidden"} role="status">
            {message()}
          </p>
          <InterruptedRequests />
          {lapisSource}
        </Card>
      )}
      {discovery && (
        <Card className="settings-card settings-card--wide">
          <div className="settings-card__heading">
            <span className="settings-card__icon">
              <CardsIcon aria-hidden="true" weight="duotone" />
            </span>
            <div>
              <h2>{t("ankiSettings.cardTitle")}</h2>
              <p>{t("ankiSettings.cardDescription")}</p>
            </div>
          </div>
          <fieldset disabled={busy} className="anki-controls">
            <div className="settings-list">
              <div className="settings-field">
                <Select
                  label={t("ankiSettings.deck")}
                  value={prefs.deck}
                  options={options(discovery.decks, prefs.deck)}
                  onChange={(deck) =>
                    update({ ...prefs, deck, deckId: discovery.deckIds[deck] ?? null })
                  }
                />
                <p className="settings-field__hint">{t("ankiSettings.deckHint")}</p>
              </div>
              <div className="settings-row">
                <div>
                  <strong>{t("ankiSettings.newDeck")}</strong>
                  <span>{t("ankiSettings.newDeckHint")}</span>
                </div>
                <Button
                  tone="secondary"
                  disabled={discovery.lapis === "incompatible"}
                  onClick={() => setNewDeck(t(`lookupLanguage.${lookupLanguage}`))}
                >
                  {t("ankiSettings.newDeckEllipsis")}
                </Button>
              </div>
              {discovery.decks.includes(prefs.deck) &&
                prefs.deckId !== discovery.deckIds[prefs.deck] && (
                  <div className="settings-row">
                    <div>
                      <strong>{t("ankiSettings.deckChanged")}</strong>
                      <span>{t("ankiSettings.deckChangedHint", { deck: prefs.deck })}</span>
                    </div>
                    <Button
                      onClick={() => update({ ...prefs, deckId: discovery.deckIds[prefs.deck] })}
                    >
                      {t("ankiSettings.acceptDeck")}
                    </Button>
                  </div>
                )}
              <div className="settings-field" ref={modelField}>
                <Select
                  label={t("ankiSettings.model")}
                  value={prefs.model}
                  options={options(discovery.models, prefs.model)}
                  onChange={(model) => {
                    const next = { ...prefs, model };
                    update(next);
                    setDeclined(false);
                    refocusModel.current = true;
                    void test(next, true);
                  }}
                />
                <p className="settings-field__hint">{t("ankiSettings.modelHint")}</p>
              </div>
              {discovery.lapis === "missing" && !declined && (
                <div className="settings-row anki-lapis-offer">
                  <div>
                    <strong>Lapis</strong>
                    <span>{t("ankiSettings.lapisMissing")}</span>
                  </div>
                  <div className="settings-row__actions">
                    <Button tone="secondary" onClick={() => setOffer(true)}>
                      {t("ankiSettings.createLapisEllipsis")}
                    </Button>
                    <Button tone="secondary" onClick={() => setDeclined(true)}>
                      {t("ankiSettings.useAnother")}
                    </Button>
                  </div>
                </div>
              )}
              {discovery.lapis === "incompatible" && (
                <div className="settings-row anki-lapis-offer">
                  <div>
                    <strong>Lapis</strong>
                    <span>{t("ankiSettings.lapisIncompatible")}</span>
                  </div>
                </div>
              )}
            </div>
            {discovery.fields.length > 0 && (
              <div className="anki-section-heading">
                <div>
                  <h3>{t("ankiSettings.fieldContents")}</h3>
                  <p className="settings-note">{t("ankiSettings.fieldContentsHint")}</p>
                </div>
                {/* While a new note type is tested, the fields shown are still the last one's. */}
                {!stale &&
                  (!mapping ||
                    mapping.modelId !== discovery.modelIds[prefs.model] ||
                    JSON.stringify(mapping.fields) !== JSON.stringify(discovery.fields)) && (
                    <Button
                      onClick={() =>
                        update({
                          ...prefs,
                          mappings: {
                            ...prefs.mappings,
                            [prefs.model]: lapis
                              ? lapisMapping(discovery.fields, discovery.modelIds.Lapis, mapping)
                              : currentMapping(
                                  discovery.fields,
                                  mapping,
                                  discovery.modelIds[prefs.model],
                                ),
                          },
                        })
                      }
                    >
                      {t("ankiSettings.acceptFields")}
                    </Button>
                  )}
              </div>
            )}
            {mapping && (
              <div className="anki-mappings">
                {dictionaryFailed && <p role="status">{t("ankiSettings.dictionariesFailed")}</p>}
                {mapping.fields.map((field) => (
                  <TemplateField
                    key={field}
                    field={field}
                    value={mapping.templates[field] ?? ""}
                    lapisDefault={lapis ? lapisDefault(field) : undefined}
                    dictionaries={dictionaries.filter((d) => d.hasDefinitions)}
                    onChange={(value) =>
                      update({
                        ...prefs,
                        mappings: {
                          ...prefs.mappings,
                          [prefs.model]: {
                            ...mapping,
                            templates: { ...mapping.templates, [field]: value },
                          },
                        },
                      })
                    }
                  />
                ))}
                <TagsField
                  key={prefs.model}
                  tags={mapping.tags ?? ["komori"]}
                  selected={mapping.tagDictionaries ?? []}
                  dictionaries={dictionaries}
                  onSelect={(tagDictionaries) =>
                    update({
                      ...prefs,
                      mappings: {
                        ...prefs.mappings,
                        [prefs.model]: { ...mapping, tagDictionaries },
                      },
                    })
                  }
                  onChange={(tags) =>
                    update({
                      ...prefs,
                      mappings: { ...prefs.mappings, [prefs.model]: { ...mapping, tags } },
                    })
                  }
                />
              </div>
            )}
            <div className="anki-duplicate-settings">
              <h3>{t("ankiSettings.duplicates")}</h3>
              <div className="settings-list">
                <div className="settings-field">
                  <Select
                    label={t("ankiSettings.duplicatePolicy")}
                    value={prefs.duplicatePolicy ?? "prevent"}
                    options={[
                      { value: "prevent", label: t("ankiSettings.prevent") },
                      { value: "overwrite", label: t("ankiSettings.overwrite") },
                      { value: "allow", label: t("ankiSettings.allow") },
                    ]}
                    onChange={(duplicatePolicy) => update({ ...prefs, duplicatePolicy })}
                  />
                  <p className="settings-field__hint">{t("ankiSettings.duplicatesHint")}</p>
                </div>
                <div className="settings-field">
                  <Select
                    label={t("ankiSettings.duplicateScope")}
                    value={prefs.duplicateScope ?? defaultDuplicateScope}
                    options={[
                      { value: "deck", label: t("ankiSettings.scopeDeck") },
                      { value: "collection", label: t("ankiSettings.scopeCollection") },
                    ]}
                    onChange={(duplicateScope) => update({ ...prefs, duplicateScope })}
                  />
                </div>
                {(prefs.duplicateScope ?? defaultDuplicateScope) === "deck" && (
                  <ToggleSetting
                    label={t("ankiSettings.children")}
                    description={t("ankiSettings.childrenHint")}
                    checked={prefs.checkChildren ?? false}
                    disabled={busy}
                    onChange={(checkChildren) => update({ ...prefs, checkChildren })}
                  />
                )}
              </div>
            </div>
          </fieldset>
          <div
            className="anki-save-bar"
            data-state={shownProblem ? "invalid" : saveState}
            aria-busy={saveState === "saving"}
          >
            <p
              id={saveStatusId}
              className={!shownProblem && saveState !== "failed" ? "visually-hidden" : undefined}
              role={saveState === "failed" && !shownProblem ? "alert" : "status"}
            >
              {shownProblem ?? saveMessage()}
            </p>
            {saveState === "saving" ? (
              <CircleNotchIcon aria-hidden="true" />
            ) : saveState === "saved" && !shownProblem ? (
              <CheckIcon aria-hidden="true" />
            ) : null}
          </div>
        </Card>
      )}
      <ConfirmDialog
        open={newDeck !== null}
        title={t("ankiSettings.newDeck")}
        description={t("ankiSettings.newDeckHint")}
        dialogRole="dialog"
        confirmTone="primary"
        confirmLabel={t("ankiSettings.newDeckCreate")}
        confirmDisabled={!newDeck?.trim()}
        busy={busy}
        onCancel={() => setNewDeck(null)}
        onConfirm={() => void addDeck()}
      >
        <TextField
          label={t("ankiSettings.newDeckName")}
          value={newDeck ?? ""}
          maxLength={100}
          onChange={setNewDeck}
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={offer}
        title={t("ankiSettings.createLapisTitle")}
        description={t("ankiSettings.createLapisDescription")}
        dialogRole="dialog"
        confirmTone="primary"
        confirmLabel={t("ankiSettings.createLapis")}
        busy={busy}
        onCancel={() => {
          setOffer(false);
          setDeclined(true);
        }}
        onConfirm={() => void acceptLapis()}
      >
        <p>
          <ExternalLink href={`${lapisRepository}/tree/${lapisCommit}`}>
            {t("ankiSettings.upstream")}
          </ExternalLink>{" "}
          ·{" "}
          <ExternalLink href={`${lapisRepository}/blob/${lapisCommit}/LICENSE`}>
            {t("ankiSettings.license")}
          </ExternalLink>
          . {t("ankiSettings.pinned", { commit: lapisCommit.slice(0, 7) })}
        </p>
      </ConfirmDialog>
    </div>
  );
}

const contentLabels: Record<(typeof placeholders)[number], MessageKey> = {
  expression: "ankiContent.expression",
  reading: "ankiContent.reading",
  expressionFurigana: "ankiContent.expressionFurigana",
  definition: "ankiContent.definition",
  glossary: "ankiContent.glossary",
  source: "ankiContent.source",
  frequency: "ankiContent.frequency",
  frequencyHarmonic: "ankiContent.frequencyHarmonic",
  frequencyAverage: "ankiContent.frequencyAverage",
  pitch: "ankiContent.pitch",
  ipa: "ankiContent.ipa",
  sentence: "ankiContent.sentence",
  bookTitle: "ankiContent.bookTitle",
  picture: "ankiContent.picture",
  selectionText: "ankiContent.selectionText",
  audio: "ankiContent.audio",
};
function TemplateField({
  field,
  value,
  lapisDefault,
  dictionaries,
  onChange,
}: {
  field: string;
  value: string;
  /** With Lapis, the field's default: a row that differs from it offers a reset. */
  lapisDefault?: string;
  dictionaries: DictionarySummary[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  const { t } = useI18n();
  const [writing, setWriting] = useState(false);
  const choices = [
    { value: "custom", label: t("ankiSettings.custom") },
    { value: "", label: t("ankiSettings.empty") },
    ...placeholders.map((p) => ({ value: `{{${p}}}`, label: t(contentLabels[p]) })),
    ...dictionaries.map((d) => ({
      value: `{{dictionary:${d.id}}}`,
      label: d.title,
    })),
  ];
  if (/^\{\{dictionary:\d+\}\}$/.test(value) && !choices.some((c) => c.value === value))
    choices.push({ value, label: t("ankiSettings.unavailableDictionary") });
  // A custom template is only shown in its editor, which stays open while the field holds one.
  const custom = !choices.some((c) => c.value === value);
  const open = writing || custom;
  const selected = open ? "custom" : value;
  return (
    <div className={`anki-mapping-row${value ? "" : " anki-mapping-row--empty"}`}>
      <span aria-hidden="true" className="anki-mapping-row__field" title={field}>
        {field}
      </span>
      <span className="select-control">
        <select
          aria-label={t("ankiSettings.contentFor", { field })}
          value={selected}
          onChange={(event) => {
            const choice = event.target.value;
            setWriting(choice === "custom");
            if (choice !== "custom") onChange(choice);
          }}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        <CaretUpDownIcon aria-hidden="true" weight="bold" />
      </span>
      <span className="anki-mapping-row__actions">
        {lapisDefault !== undefined && value !== lapisDefault && (
          <IconButton
            compact
            label={t("ankiSettings.lapisDefault")}
            onClick={() => {
              setWriting(false);
              onChange(lapisDefault);
            }}
            quiet
            title={t("ankiSettings.lapisDefault")}
          >
            <ArrowCounterClockwiseIcon aria-hidden="true" size={16} />
          </IconButton>
        )}
        <IconButton
          className="anki-mapping-row__edit"
          label={t("ankiSettings.editTemplate", { field })}
          aria-expanded={open}
          disabled={custom}
          onClick={() => setWriting(!writing)}
        >
          <PencilSimpleIcon aria-hidden="true" size={16} />
        </IconButton>
      </span>
      <div className="anki-field anki-template-editor" hidden={!open}>
        <label htmlFor={id}>{t("ankiSettings.template", { field })}</label>
        <textarea
          id={id}
          rows={2}
          maxLength={4096}
          value={value}
          aria-invalid={!validTemplate(value)}
          onChange={(event) => {
            setWriting(true);
            onChange(event.target.value);
          }}
        />
      </div>
      {!validTemplate(value) && <small>{t("ankiSettings.templateInvalid")}</small>}
    </div>
  );
}
function TagsField({
  tags,
  selected,
  dictionaries,
  onChange,
  onSelect,
}: {
  tags: string[];
  selected: number[];
  dictionaries: DictionarySummary[];
  onChange: (tags: string[]) => void;
  onSelect: (selected: number[]) => void;
}) {
  const [draft, setDraft] = useState(tags.join(" ").toLowerCase());
  const id = useId();
  const { t } = useI18n();
  return (
    <div className="anki-mapping-row anki-field anki-tags">
      <label className="anki-mapping-row__field" htmlFor={id}>
        {t("ankiSettings.tags")}
      </label>
      <input
        id={id}
        aria-describedby={`${id}-help`}
        aria-invalid={!!tagProblem(tags)}
        spellCheck={false}
        value={draft}
        onChange={(event) => {
          const value = event.target.value.toLowerCase();
          setDraft(value);
          onChange([...new Set(value.split(/\s+/u).filter(Boolean))]);
        }}
      />
      <div className="anki-tag-options">
        <small id={`${id}-help`}>{t("ankiSettings.tagsHint")}</small>
        <Select
          label={t("ankiSettings.addDictionaryTag")}
          value=""
          options={[
            { value: "", label: t("ankiSettings.chooseDictionary") },
            ...dictionaries
              .filter((d) => selected.length < 32 && !selected.includes(d.id))
              .map((d) => ({
                value: String(d.id),
                label: t(d.hasFrequency ? "ankiSettings.tagValues" : "ankiSettings.tagName", {
                  title: d.title,
                }),
              })),
          ]}
          onChange={(value) => {
            if (value && selected.length < 32) onSelect([...selected, Number(value)]);
          }}
        />
        {selected.length > 0 && (
          <ul className="anki-dictionary-tags">
            {selected.map((dictionaryId) => {
              const dictionary = dictionaries.find((d) => d.id === dictionaryId);
              const title =
                dictionary?.title ??
                t("ankiSettings.unavailableDictionaryId", { id: dictionaryId });
              return (
                <li key={dictionaryId}>
                  <Button
                    tone="secondary"
                    aria-label={t("ankiSettings.removeTag", { title })}
                    title={title}
                    onClick={() => onSelect(selected.filter((id) => id !== dictionaryId))}
                  >
                    {title} ×
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
/** Why Check or Forget refused a request; another port or profile is named. */
function refusal(error: unknown, request: PendingRequest): Message {
  // A string, so the port is never grouped like an amount.
  if (error === "otherPort") return say("ankiSettings.otherPort", { port: String(request.port) });
  if (error === "otherProfile" && request.profile)
    return say("ankiSettings.otherProfile", { profile: request.profile });
  return () => ankiError(error);
}
function InterruptedRequests() {
  const [requests, setRequests] = useState<PendingRequest[]>([]);
  const [message, setMessage] = useState<Message>(() => () => "");
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const { t } = useI18n();
  const checking = useRef(false);
  useEffect(() => {
    active.current = true;
    pendingRequests().then(
      (result) => {
        if (active.current) setRequests(result);
      },
      () => {
        if (active.current) setMessage(() => say("ankiSettings.requestsFailed"));
      },
    );
    return () => {
      active.current = false;
    };
  }, []);
  async function check(request: PendingRequest, forget = false) {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    try {
      const result = await (forget ? forgetRequest : checkNote)(request.requestId);
      if (!active.current) return;
      if (result.status !== "uncertain")
        setRequests((current) => current.filter((r) => r.requestId !== request.requestId));
      if (result.status === "created" || result.status === "updated")
        setMessage(() => say("ankiSettings.confirmed", { id: String(result.id) }));
      else if (result.status === "uncertain") setMessage(() => say("ankiSettings.stillUncertain"));
      else setMessage(() => say("ankiSettings.forgotten"));
    } catch (error) {
      if (active.current) setMessage(() => refusal(error, request));
    } finally {
      checking.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <>
      {requests.length > 0 && (
        <div
          className="settings-list anki-requests"
          role="group"
          aria-label={t("ankiSettings.requestsTitle")}
        >
          {requests.map((request) => (
            <div className="settings-row" key={request.requestId}>
              <div>
                <strong>
                  {request.model} · {request.expression}
                </strong>
                <span>
                  {t("ankiSettings.requestTag", { tag: `komori_request_${request.requestId}` })}
                </span>
              </div>
              <div className="anki-request-actions">
                <Button disabled={busy} tone="secondary" onClick={() => void check(request)}>
                  {t("ankiSettings.checkOutcome", { expression: request.expression })}
                </Button>
                <Button disabled={busy} tone="secondary" onClick={() => void check(request, true)}>
                  {t("ankiSettings.forgetRequest", { expression: request.expression })}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className={message() ? "anki-status" : "visually-hidden"} role="status">
        {message()}
      </p>
    </>
  );
}
