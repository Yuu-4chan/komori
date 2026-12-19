import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnkiAction, frequencyRanks, termCardSources } from "./AnkiAction";
import { AnkiSettings } from "./AnkiSettings";
import * as api from "./ankiApi";
import {
  configurationProblem,
  emptyContext,
  expandTemplate,
  lapisDefaults,
  mappedFields,
  validFields,
  validTemplate,
  cardFields,
  expressionFurigana,
  fieldProblem,
} from "./templates";
import { sentenceAt } from "../reader/textSelection";
import { AppearanceProvider, useAppearance } from "../appearance/AppearanceProvider";
import { normalizeAppearancePreferences } from "../appearance/appearancePreferences";
import { listDictionaries, openExternalLink, type TermGroup } from "../dictionary/dictionaryApi";
import { flushPendingWrites } from "../../app/windowLifecycle";
vi.mock("../dictionary/dictionaryApi", () => ({
  listDictionaries: vi.fn(),
  openExternalLink: vi.fn(async () => {}),
}));

vi.mock("./ankiApi", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  loadAnki: vi.fn(),
  cachedAnki: vi.fn(),
  discoverAnki: vi.fn(),
  saveAnki: vi.fn(),
  createDeck: vi.fn(),
  createLapis: vi.fn(),
  createNote: vi.fn(),
  checkNote: vi.fn(),
  forgetRequest: vi.fn(),
  pendingRequests: vi.fn(),
  browseNote: vi.fn(),
  noteStatus: vi.fn(),
}));
const prefs: api.AnkiPreferences = {
  port: 8765,
  key: "",
  deck: "Study",
  deckId: 1,
  model: "Basic",
  mappings: {
    Basic: {
      modelId: 2,
      fields: ["Front", "Back"],
      templates: {
        Front: "{{expression}}",
        Back: "{{definition}}\n{{source}}\n{{sentence}}\n{{bookTitle}}",
      },
    },
  },
};
const discovery: api.AnkiDiscovery = {
  deckIds: { Study: 1, Other: 3 },
  modelIds: { Basic: 2, Other: 5, Lapis: 4 },
  decks: ["Study", "Other"],
  models: ["Basic", "Other"],
  fields: ["Front", "Back"],
  lapis: "missing",
};
const sources = [
  {
    label: "1. Dictionary",
    context: {
      ...emptyContext,
      expression: "読む",
      reading: "よむ",
      definition: "read <script>",
      source: "Dictionary",
      sentence: "昨日読んだ。",
      bookTitle: "Book",
    },
  },
  {
    label: "2. Another",
    context: {
      ...emptyContext,
      expression: "読む",
      definition: "second definition",
      source: "Another",
    },
  },
];
function view(component: React.ReactNode) {
  return render(<MemoryRouter>{component}</MemoryRouter>);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.loadAnki).mockResolvedValue(structuredClone(prefs));
  vi.mocked(api.cachedAnki).mockImplementation(() => api.loadAnki());
  vi.mocked(api.discoverAnki).mockResolvedValue(structuredClone(discovery));
  vi.mocked(api.pendingRequests).mockResolvedValue([]);
  vi.mocked(api.saveAnki).mockResolvedValue();
  vi.mocked(api.noteStatus).mockResolvedValue({ status: "missing" });
  vi.mocked(listDictionaries).mockResolvedValue([]);
});

describe("bounded field mappings and lookup context", () => {
  it("reads each term's glossary once per group for its card sources", () => {
    const reads: number[] = [0, 0, 0, 0];
    const terms = reads.map((_, index) => ({
      dictionaryId: index + 1,
      dictionaryTitle: `Dictionary ${index + 1}`,
      definitionTags: "",
      rules: "",
      score: 0,
      sequence: 1,
      termTags: "",
      tags: [],
      glossary: new Proxy([`meaning ${index + 1}`], {
        get(target, property, receiver) {
          if (property === "flatMap") reads[index] += 1;
          return Reflect.get(target, property, receiver) as unknown;
        },
      }),
    }));
    const cards = termCardSources({
      expression: "本",
      reading: "ほん",
      text: "本",
      deinflection: null,
      terms,
      frequencies: [],
      transcriptions: [],
      pitches: [],
    });
    expect(reads).toEqual([1, 1, 1, 1]);
    expect(cards.map((card) => card.context.definition)).toEqual([
      "meaning 1",
      "meaning 2",
      "meaning 3",
      "meaning 4",
    ]);
    expect(cards.every((card) => card.context.glossary === cards[0].context.glossary)).toBe(true);
    expect(cards[0].context.glossary).toBe("meaning 1\n\nmeaning 2\n\nmeaning 3\n\nmeaning 4");
  });
  it("expands literal placeholders once, keeps text inert and validates UTF-8 bounds", () => {
    expect(
      expandTemplate("{{expression}}\n{{definition}}", {
        ...emptyContext,
        expression: "{{reading}}",
        definition: "<script>${bad}`",
      }),
    ).toBe("{{reading}}\n<script>${bad}`");
    for (const template of ["{{unknown}}", "{{{expression}}}", "{", "a".repeat(4097)])
      expect(validTemplate(template)).toBe(false);
    expect(validTemplate("<b>{{expression}}</b>")).toBe(true);
    expect(validFields({ Front: "字".repeat(6000), Back: "" }, ["Front", "Back"])).toBe(true);
    expect(validFields({ Front: "字".repeat(44000), Back: "" }, ["Front", "Back"])).toBe(false);
    expect(validFields({ Front: " ", Back: "definition" }, ["Front", "Back"])).toBe(false);
    expect(
      mappedFields(lapisDefaults(["Expression", "MainDefinition", "Picture"]), sources[0].context),
    ).toEqual({ Expression: "読む", MainDefinition: "read <script>", Picture: "" });
  });
  it("requires repair without dropping a missing deck/model or changed mapping", () => {
    expect(configurationProblem({ ...prefs, deck: "Missing" }, discovery)).toContain(
      "missing saved deck",
    );
    expect(configurationProblem({ ...prefs, model: "Missing" }, discovery)).toContain(
      "mappings are kept",
    );
    expect(configurationProblem(prefs, { ...discovery, fields: ["Front", "Changed"] })).toContain(
      "fields need review",
    );
    expect(configurationProblem(prefs, discovery)).toBeNull();
  });
  it("uses dictionary forms and chosen sources, omits media/paths", () => {
    const cards = termCardSources(
      {
        expression: "読む",
        reading: "よむ",
        text: "読んだ",
        deinflection: { form: "読む", inflections: ["past"] },
        terms: [
          {
            dictionaryId: 1,
            dictionaryTitle: "Real",
            definitionTags: "",
            rules: "v5m",
            score: 0,
            sequence: 1,
            termTags: "",
            tags: [],
            glossary: [
              {
                type: "structured-content",
                content: [
                  { tag: "ruby", content: ["読", { tag: "rt", content: "よ" }] },
                  "む",
                  { tag: "img", path: "private/path" },
                  { tag: "script", content: "evil" },
                  "read",
                ],
              },
            ],
          },
        ],
        frequencies: [{ dictionaryId: 2, dictionaryTitle: "Rank", data: 5 }],
        transcriptions: ["jomɯ", "joːmɯ"],
        pitches: [
          {
            dictionaryId: 3,
            dictionaryTitle: "Pitch",
            data: { reading: "よむ", pitches: [{ position: 1 }] },
          },
        ],
      },
      { sentence: "昨日読んだ。", bookTitle: "Real book" },
    );
    expect(cards[0].context).toEqual({
      ...emptyContext,
      expression: "読む",
      reading: "よむ",
      expressionFurigana: "読[よ]む",
      glossary: "読む read",
      definition: "読む read",
      source: "Real",
      frequency: "Rank: 5",
      frequencyHarmonic: "5",
      frequencyAverage: "5",
      pitch: "Pitch: 1",
      ipa: "jomɯ, joːmɯ",
      sentence: "昨日読んだ。",
      bookTitle: "Real book",
    });
    expect(cards[0].matchedText).toBe("読んだ");
    const sentence = cardFields(
      { fields: ["Sentence"], templates: { Sentence: "{{sentence}}" } },
      cards,
    );
    expect(sentence.fieldParts.Sentence).toEqual([
      { type: "sentence", text: "昨日読んだ。", expression: "読んだ" },
    ]);
    expect(sentence.dictionarySources).toEqual([
      { id: 1, title: "Real" },
      { id: 2, title: "Rank", values: ["5"] },
    ]);
    const tiers = cardFields(
      { fields: ["Front"], templates: { Front: "{{expression}}" } },
      cards.map((card) => ({
        ...card,
        tagSources: [{ id: 42, title: "TMW", values: ["Divine"] }],
      })),
    );
    expect(tiers.dictionarySources).toEqual([
      { id: 1, title: "Real" },
      { id: 42, title: "TMW", values: ["Divine"] },
    ]);
    // Word audio crosses IPC as the headword alone; native code finds and stores the recording.
    const audio = cardFields(
      { fields: ["Front", "Audio"], templates: { Front: "{{expression}}", Audio: "{{audio}}" } },
      cards,
    );
    expect(audio.fieldParts.Audio).toEqual([{ type: "audio", term: "読む", reading: "よむ" }]);
    expect(audio.fields.Audio).toBe("");
    expect(validTemplate("[{{audio}}]")).toBe(true);
    expect(lapisDefaults(["Expression", "ExpressionAudio"]).templates.ExpressionAudio).toBe(
      "{{audio}}",
    );
    const original = cardFields(
      { fields: ["Front"], templates: { Front: "{{definition}}" } },
      cards,
    );
    expect(original.fieldParts.Front[0]).toMatchObject({
      type: "definitions",
      entries: [{ presentation: expect.any(Array) }],
    });
  });
  it("extracts a bounded ruby-free sentence through detached adapter ranges without changing selection", () => {
    const block = document.createElement("p");
    block.innerHTML = "前文。昨日<ruby>読<rt>よ</rt></ruby>んだ。次文。";
    document.body.append(block);
    const node = block.querySelector("ruby")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 1);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    expect(sentenceAt(range)).toBe("昨日読んだ。");
    expect(document.getSelection()!.toString()).toBe("読");
    block.textContent = "字".repeat(3000);
    range.setStart(block.firstChild!, 1500);
    range.setEnd(block.firstChild!, 1501);
    expect([...sentenceAt(range)].length).toBe(1024);
    block.remove();
  });
});

it("gives FreqSort Yomitan's harmonic and average ranks", () => {
  const frequencies = [
    { dictionaryId: 1, dictionaryTitle: "TMW", data: { value: 14943, displayValue: "Major" } },
    { dictionaryId: 2, dictionaryTitle: "Jiten", data: { reading: "よむ", frequency: 15993 } },
    // A source's later rows, occurrence counts and empty ranks are left out.
    { dictionaryId: 2, dictionaryTitle: "Jiten", data: 111462 },
    { dictionaryId: 3, dictionaryTitle: "Counts", data: 4, frequencyMode: "occurrence-based" },
    { dictionaryId: 4, dictionaryTitle: "Zero", data: 0 },
  ];
  expect(frequencyRanks(frequencies)).toEqual([14943, 15993]);
  expect(
    frequencyRanks([
      {
        dictionaryId: 5,
        dictionaryTitle: "JPDB",
        data: { frequency: { value: 1, displayValue: "11㋕" } },
        frequencyMode: "rank-based",
      },
      { dictionaryId: 6, dictionaryTitle: "Text", data: "22" },
    ]),
  ).toEqual([11, 22]);
  const group = {
    expression: "読む",
    reading: "よむ",
    text: "読む",
    deinflection: null,
    terms: [
      {
        dictionaryId: 9,
        dictionaryTitle: "Real",
        definitionTags: "",
        rules: "",
        score: 0,
        sequence: 1,
        termTags: "",
        tags: [],
        glossary: ["read"],
      },
    ],
    transcriptions: [],
    pitches: [],
  };
  const [card] = termCardSources({ ...group, frequencies });
  expect(card.context.frequencyHarmonic).toBe("15450");
  expect(card.context.frequencyAverage).toBe("15468");
  const mapping = lapisDefaults(["Expression", "Frequency", "FreqSort"]);
  expect(mapping.templates.FreqSort).toBe("{{frequencyHarmonic}}");
  expect(cardFields(mapping, [card]).fields.FreqSort).toBe("15450");
  // Without a rank the card sorts last.
  expect(termCardSources({ ...group, frequencies: [] })[0].context.frequencyHarmonic).toBe(
    "9999999",
  );
});

it("keeps frequencies as native list parts in both Frequency and FreqSort mappings", () => {
  const result = cardFields(
    {
      fields: ["Frequency", "FreqSort"],
      templates: { Frequency: "{{frequency}}", FreqSort: "{{frequency}}" },
    },
    [{ context: { ...emptyContext, frequency: "BCCWJ: 637\nCC100: 5279\nTMW: Trainee" } }],
  );
  expect(result.fields.Frequency).toBe("BCCWJ: 637\nCC100: 5279\nTMW: Trainee");
  expect(result.fieldParts.Frequency).toEqual([
    { type: "frequencies", text: result.fields.Frequency },
  ]);
  expect(result.fieldParts.FreqSort).toEqual(result.fieldParts.Frequency);
});

it("reports the affected field and accepts large multi-dictionary glossary checks", async () => {
  expect(fieldProblem({ Front: "", Back: "text" }, ["Front", "Back"])).toContain(
    "first Anki field (Front)",
  );
  expect(fieldProblem({ Front: "字", Back: "字".repeat(44000) }, ["Front", "Back"])).toContain(
    "Back exceeds 128 KiB",
  );
  const large = [
    { ...sources[0], context: { ...sources[0].context, definition: "字".repeat(10000) } },
  ];
  view(<AnkiAction sources={large} />);
  expect(await screen.findByRole("button", { name: "Add 読む to Anki" })).toBeEnabled();
  // A check sends the first field alone, never the large glossary.
  expect(vi.mocked(api.noteStatus).mock.calls[0][1]).toEqual([{ type: "text", text: "読む" }]);
});

it("fills every Lapis field from a long multi-dictionary lookup within Anki's limits", () => {
  // A long entry as real dictionaries send it: nested structured content beside plain text.
  const sense = (index: number) => ({
    tag: "li",
    content: [
      { tag: "span", data: { content: "part-of-speech-info" }, content: "verb" },
      {
        tag: "ul",
        content: Array.from({ length: 6 }, (_, n) => ({
          tag: "li",
          content: `meaning ${index}.${n}: to take something into one's hand`,
        })),
      },
    ],
  });
  const term = { definitionTags: "", rules: "", score: 0, termTags: "", tags: [] };
  const group: TermGroup = {
    expression: "取る",
    reading: "とる",
    text: "取る",
    deinflection: null,
    terms: [
      {
        ...term,
        dictionaryId: 1,
        dictionaryTitle: "Structured",
        sequence: 1,
        glossary: [
          {
            type: "structured-content",
            content: { tag: "ol", content: Array.from({ length: 60 }, (_, i) => sense(i)) },
          },
        ],
      },
      {
        ...term,
        dictionaryId: 2,
        dictionaryTitle: "Plain",
        sequence: 2,
        glossary: ["手に持つ。自分のものにする。".repeat(300)],
      },
    ],
    frequencies: [],
    pitches: [],
    transcriptions: [],
  };
  const mapping = lapisDefaults([
    "Expression",
    "ExpressionFurigana",
    "ExpressionReading",
    "ExpressionAudio",
    "SelectionText",
    "MainDefinition",
    "DefinitionPicture",
    "Sentence",
    "SentenceFurigana",
    "SentenceAudio",
    "Picture",
    "Glossary",
    "Hint",
    "IsWordAndSentenceCard",
    "IsClickCard",
    "IsSentenceCard",
    "IsAudioCard",
    "PitchPosition",
    "PitchCategories",
    "Frequency",
    "FreqSort",
    "MiscInfo",
  ]);
  const content = cardFields(mapping, termCardSources(group));
  expect(Object.keys(content.fields).sort()).toEqual([...mapping.fields].sort());
  expect(validFields(content.fields, mapping.fields)).toBe(true);
  expect(content.fields.Expression).toBe("取る");
  const glossary = content.fields.Glossary;
  expect(new TextEncoder().encode(glossary).length).toBeGreaterThan(16 * 1024);
  expect(glossary).toContain("meaning 59.5: to take something into one's hand");
  expect(glossary).toContain("手に持つ。");
});

describe("One-click Anki actions", () => {
  it("disables the action with its reason instead of a message, and rechecks on focus", async () => {
    vi.mocked(api.noteStatus).mockRejectedValueOnce("timeout");
    view(<AnkiAction sources={sources} />);
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    await waitFor(() =>
      expect(button).toHaveAttribute("aria-description", expect.stringMatching(/did not answer/)),
    );
    expect(button).toBeDisabled();
    expect(button.title).toMatch(/did not answer/);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "missing" });
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toBeEnabled(),
    );
    expect(api.createNote).not.toHaveBeenCalled();
  });
  it.each([
    ["notInstalled", "AnkiDroid is not installed."],
    ["notAllowed", "Komori is not allowed to use AnkiDroid."],
    ["notReady", "Open AnkiDroid once to finish setting it up."],
  ])("disables the action, without a message, when AnkiDroid is %s", async (problem, reason) => {
    vi.mocked(api.noteStatus).mockRejectedValueOnce(problem);
    view(<AnkiAction sources={sources} />);
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    await waitFor(() => expect(button).toHaveAttribute("aria-description", reason));
    expect(button).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("names a storage error on Add as the problem, with nothing to check", async () => {
    vi.mocked(api.createNote).mockRejectedValueOnce("storage");
    view(<AnkiAction sources={sources} />);
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toHaveAttribute(
        "aria-description",
        expect.stringMatching(/request record could not be read or saved/),
      ),
    );
    expect(api.checkNote).not.toHaveBeenCalled();
  });
  it("keeps the action usable while a focus recheck runs, so the first click adds", async () => {
    vi.mocked(api.createNote).mockResolvedValue({ status: "created", id: 9 });
    view(<AnkiAction sources={sources} />);
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    // Coming back from the book focuses the window just before the click lands.
    vi.mocked(api.noteStatus).mockReturnValue(new Promise(() => {}));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(api.createNote).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "読む saved in Anki" })).toBeDisabled();
  });
  it("creates by keyboard from saved settings, guards double clicks and opens Anki Browser", async () => {
    let resolve!: (value: api.NoteOutcome) => void;
    vi.mocked(api.createNote).mockReturnValue(new Promise((r) => (resolve = r)));
    vi.mocked(api.browseNote).mockResolvedValue();
    const user = userEvent.setup();
    view(<AnkiAction sources={sources} />);
    await screen.findByRole("button", { name: "Add 読む to Anki" });
    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.createNote).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /Saving 読む/ }));
    expect(api.createNote).toHaveBeenCalledTimes(1);
    expect(api.createNote).toHaveBeenCalledWith(
      expect.any(String),
      prefs,
      {
        Front: "読む",
        Back: "read <script>\nDictionary\n昨日読んだ。\nBook",
      },
      expect.objectContaining({ fieldParts: expect.any(Object) }),
    );
    expect(api.discoverAnki).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(() => resolve({ status: "created", id: 42 }));
    await screen.findByText("Card added.");
    await user.click(screen.getByRole("button", { name: "Edit 読む in Anki Browser" }));
    expect(api.browseNote).toHaveBeenCalledWith(42);
    expect(api.createNote).toHaveBeenCalledTimes(1);
  });
  it("leaves {{selectionText}} empty for a selection outside the action's popup", async () => {
    vi.mocked(api.createNote).mockResolvedValue({ status: "created", id: 9 });
    vi.mocked(api.loadAnki).mockResolvedValue({
      ...structuredClone(prefs),
      mappings: {
        Basic: {
          modelId: 2,
          fields: ["Front", "Back"],
          templates: { Front: "{{expression}}", Back: "{{selectionText}}" },
        },
      },
    });
    view(
      <>
        <p>outside text</p>
        <section className="reader-lookup">
          <p>to read a book</p>
          <AnkiAction sources={sources} />
        </section>
      </>,
    );
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    const select = (text: string) => {
      const range = document.createRange();
      range.selectNodeContents(screen.getByText(text));
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    };
    select("to read a book");
    // A selection outside the popup is not the popup's selection.
    select("outside text");
    fireEvent.click(button);
    await waitFor(() => expect(api.createNote).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createNote).mock.calls[0][2]).toEqual({ Front: "読む", Back: "" });
    expect(lapisDefaults(["Expression", "SelectionText"]).templates.SelectionText).toBe(
      "{{selectionText}}",
    );
  });
  it("reads the popup selection at the press, before the click can clear it", async () => {
    vi.mocked(api.createNote).mockResolvedValue({ status: "created", id: 9 });
    vi.mocked(api.loadAnki).mockResolvedValue({
      ...structuredClone(prefs),
      mappings: {
        Basic: {
          modelId: 2,
          fields: ["Front", "Back"],
          templates: { Front: "{{expression}}", Back: "<b>{{selectionText}}</b>" },
        },
      },
    });
    view(
      <section className="reader-lookup">
        <p>to read a book</p>
        <AnkiAction sources={sources} />
      </section>,
    );
    const button = await screen.findByRole("button", { name: "Add 読む to Anki" });
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("to read a book"));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    fireEvent.pointerDown(button);
    document.getSelection()!.removeAllRanges();
    fireEvent.click(button, { detail: 1 });
    await waitFor(() => expect(api.createNote).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createNote).mock.calls[0][2]).toEqual({
      Front: "読む",
      Back: "<b>to read a book</b>",
    });
  });
  it("locks uncertain requests and checks the original ID without resending", async () => {
    vi.mocked(api.createNote).mockResolvedValue({ status: "uncertain" });
    vi.mocked(api.checkNote).mockResolvedValue({ status: "created", id: 43 });
    view(<AnkiAction sources={sources} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add 読む to Anki" }));
    // The action itself becomes the check; it never sends the card again.
    const check = await screen.findByRole("button", {
      name: "Check whether 読む was added to Anki",
    });
    expect(check).toBeEnabled();
    fireEvent.click(check);
    await screen.findByText("Card added.");
    expect(api.checkNote).toHaveBeenCalledWith(vi.mocked(api.createNote).mock.calls[0][0]);
    expect(api.createNote).toHaveBeenCalledTimes(1);
  });
  it("checks with the configuration loaded after a change, never an earlier load answering late", async () => {
    let first!: (p: api.AnkiPreferences) => void;
    const stale = { ...prefs, deck: "Other", deckId: 3, duplicatePolicy: "allow" as const };
    vi.mocked(api.loadAnki)
      .mockReturnValueOnce(new Promise((r) => (first = r)))
      .mockResolvedValueOnce(structuredClone(prefs));
    view(<AnkiAction sources={sources} />);
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    await screen.findByRole("button", { name: "Add 読む to Anki" });
    await act(() => first(stale));
    await act(async () => {});
    expect(api.noteStatus).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.noteStatus).mock.calls[0][0]).toEqual(prefs);
    expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toBeEnabled();
  });
  it("discards disposed/configuration-changed setup and handles missing mappings", async () => {
    let resolve!: (p: api.AnkiPreferences) => void;
    vi.mocked(api.loadAnki).mockReturnValue(new Promise((r) => (resolve = r)));
    const result = view(<AnkiAction sources={sources} />);
    expect(screen.getByRole("button", { name: /Checking 読む/ })).toBeDisabled();
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    await act(() => resolve(prefs));
    expect(api.createNote).not.toHaveBeenCalled();
    await screen.findByRole("button", { name: "Add 読む to Anki" });
    vi.mocked(api.loadAnki).mockReturnValue(new Promise((r) => (resolve = r)));
    fireEvent.click(screen.getByRole("button", { name: "Add 読む to Anki" }));
    result.unmount();
    await act(() => resolve(prefs));
    expect(api.createNote).not.toHaveBeenCalled();
    // A chosen note type without its fields changed; none chosen means Anki was never set up.
    for (const [saved, reason] of [
      [{ ...prefs, mappings: {} }, /note type or fields changed/],
      [
        { ...prefs, deck: "", model: "", mappings: {} },
        /^Choose a deck and note type in Settings → Anki/,
      ],
    ] as const) {
      vi.mocked(api.loadAnki).mockResolvedValue(saved);
      const shown = view(<AnkiAction sources={sources} />);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toHaveAttribute(
          "aria-description",
          expect.stringMatching(reason),
        ),
      );
      expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toBeDisabled();
      shown.unmount();
    }
    expect(api.createNote).not.toHaveBeenCalled();
  });
  it("blocks an existing note, offers Browser editing, and resets on a new lookup", async () => {
    vi.mocked(api.createNote).mockResolvedValue({ status: "duplicate", id: 44 });
    const result = view(<AnkiAction sources={sources} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add 読む to Anki" }));
    await screen.findByText(/No card added/);
    expect(screen.getByRole("button", { name: "読む already in Anki" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit 読む in Anki Browser" })).toBeEnabled();
    const browse = screen.getByRole("button", { name: "Edit 読む in Anki Browser" });
    const add = screen.getByRole("button", { name: "読む already in Anki" });
    expect(browse.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    result.rerender(
      <MemoryRouter>
        <AnkiAction sources={[{ label: "Next", context: { ...emptyContext, expression: "字" } }]} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Add 字 to Anki" })).toBeEnabled();
  });
  it("marks existing cards before clicking and rechecks new instances, scopes and external edits", async () => {
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "existing", id: 44, count: 1 });
    const first = view(<AnkiAction sources={sources} />);
    expect(await screen.findByRole("button", { name: "読む already in Anki" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit 読む in Anki Browser" })).toBeEnabled();
    first.unmount();
    view(
      <AnkiAction
        sources={[{ ...sources[0], context: { ...sources[0].context, sentence: "読む。" } }]}
      />,
    );
    expect(await screen.findByRole("button", { name: "読む already in Anki" })).toBeDisabled();
    expect(api.createNote).not.toHaveBeenCalled();
    expect(api.noteStatus).toHaveBeenCalledTimes(2);
    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, deck: "Other", deckId: 3 });
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "missing" });
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    expect(await screen.findByRole("button", { name: "Add 読む to Anki" })).toBeEnabled();
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "existing", id: 45, count: 1 });
    act(() => window.dispatchEvent(new Event("focus")));
    expect(await screen.findByRole("button", { name: "読む already in Anki" })).toBeDisabled();
  });
  it("honors overwrite and allow while refusing multiple overwrite matches", async () => {
    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, duplicatePolicy: "overwrite" });
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "existing", id: 44, count: 1 });
    const result = view(<AnkiAction sources={sources} />);
    expect(await screen.findByRole("button", { name: "Update 読む in Anki" })).toBeEnabled();
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "existing", id: 44, count: 2 });
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    expect(await screen.findByRole("button", { name: "読む already in Anki" })).toBeDisabled();
    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, duplicatePolicy: "allow" });
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    expect(await screen.findByRole("button", { name: "Add another 読む to Anki" })).toBeEnabled();
    result.unmount();
  });
  it("rejects stale existence responses and restores pending recovery on remount", async () => {
    let resolve!: (status: api.NoteStatus) => void;
    vi.mocked(api.noteStatus).mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const result = view(<AnkiAction sources={sources} />);
    await waitFor(() => expect(api.noteStatus).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    await screen.findByRole("button", { name: "Add 読む to Anki" });
    await act(() => resolve({ status: "existing", id: 1, count: 1 }));
    expect(screen.getByRole("button", { name: "Add 読む to Anki" })).toBeEnabled();
    result.unmount();
    vi.mocked(api.noteStatus).mockResolvedValue({ status: "pending", requestId: "original" });
    view(<AnkiAction sources={sources} />);
    const check = await screen.findByRole("button", {
      name: "Check whether 読む was added to Anki",
    });
    expect(check).toBeEnabled();
    const count = vi.mocked(api.noteStatus).mock.calls.length;
    act(() => window.dispatchEvent(new Event(api.ankiChanged)));
    expect(api.noteStatus).toHaveBeenCalledTimes(count);
    vi.mocked(api.checkNote).mockResolvedValue({ status: "created", id: 5 });
    fireEvent.click(check);
    await screen.findByText("Card added.");
    expect(api.checkNote).toHaveBeenCalledWith("original");
    expect(api.createNote).not.toHaveBeenCalled();
  });
});

it("maps all definitions and selected dictionaries into safe structured parts and defaults to furigana", () => {
  const input = sources.map((s, index) => ({ ...s, dictionaryId: index + 1 }));
  const mapping = {
    fields: ["Main", "Glossary", "Selected", "Reading", "Picture"],
    templates: {
      Main: "{{definition}}",
      Glossary: "{{glossary}}",
      Selected: "{{dictionary:2}}",
      Reading: "{{expressionFurigana}}",
      Picture: "{{picture}}",
    },
  };
  const result = cardFields(mapping, input);
  expect(result.fields.Main).toBe("read <script>");
  expect(result.fields.Glossary).toBe("read <script>\n\nsecond definition");
  expect(result.fields.Selected).toBe("second definition");
  expect(result.fieldParts.Picture).toEqual([{ type: "cover" }]);
  expect(result.fieldParts.Glossary).toEqual([
    {
      type: "definitions",
      entries: [
        { source: "Dictionary", text: "read <script>" },
        { source: "Another", text: "second definition" },
      ],
    },
  ]);
  expect(cardFields(mapping, input.slice(0, 1)).fields.Selected).toBe("");
  expect(expressionFurigana("食べる", "たべる")).toBe("食[た]べる");
  expect(expressionFurigana("かな", "かな")).toBe("かな");
  // An English entry's reading is its expression, so both fields hold the expression.
  expect(expressionFurigana("look up", "look up")).toBe("look up");
  expect(expressionFurigana("look up", "")).toBe("look up");
  const defaults = lapisDefaults([
    "ExpressionFurigana",
    "ExpressionReading",
    "MainDefinition",
    "Glossary",
    "Picture",
  ]);
  expect(defaults.templates).toEqual({
    ExpressionFurigana: "{{expressionFurigana}}",
    ExpressionReading: "",
    MainDefinition: "{{definition}}",
    Glossary: "{{glossary}}",
    Picture: "{{picture}}",
  });
});

describe("Anki setup", () => {
  it("gives focus back to the note type select once a newly chosen note type is tested", async () => {
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    const select = screen.getByRole("combobox", { name: "Note type" });
    select.focus();
    let answer: (value: api.AnkiDiscovery) => void = () => {};
    vi.mocked(api.discoverAnki).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    fireEvent.change(select, { target: { value: "Other" } });
    // The card stays while the note type is tested: the same select, the deck beside it.
    expect(screen.getByRole("combobox", { name: "Note type" })).toBe(select);
    expect(screen.getByRole("combobox", { name: "Deck" })).toBeInTheDocument();
    await act(async () => answer(structuredClone(discovery)));
    await waitFor(() => expect(document.activeElement).toBe(select));
    expect(select).toHaveValue("Other");
  });

  it("reads a failed load again from one row, and offers Lapis as a row of its list", async () => {
    vi.mocked(api.loadAnki).mockRejectedValueOnce(new Error("locked"));
    const first = view(<AnkiSettings />);
    // The card's list holds one row: the failure, with Try again on its right.
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(retry.closest(".settings-list > .settings-row")).not.toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
    expect(api.loadAnki).toHaveBeenCalledTimes(2);
    // As when the card opens: it connects by itself, and saves nothing it only read.
    await screen.findByText("Connected to Anki");
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(api.saveAnki).not.toHaveBeenCalled();
    first.unmount();

    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    const offer = screen.getByRole("button", { name: "Create Lapis…" });
    expect(offer.closest(".settings-list > .settings-row")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Use another note type" }).parentElement).toBe(
      offer.parentElement,
    );
  });

  it("asks no one to accept fields while a newly chosen note type is tested", async () => {
    const saved = structuredClone(prefs);
    saved.mappings.Other = {
      modelId: 5,
      fields: ["Word", "Meaning"],
      templates: { Word: "{{expression}}", Meaning: "{{definition}}" },
    };
    vi.mocked(api.loadAnki).mockResolvedValue(saved);
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    let answer: (value: api.AnkiDiscovery) => void = () => {};
    vi.mocked(api.discoverAnki).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    fireEvent.change(screen.getByRole("combobox", { name: "Note type" }), {
      target: { value: "Other" },
    });
    // The card still shows Basic's fields, which are no reason to accept Other's again.
    expect(screen.getByText("Checking…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept current fields" })).toBeNull();
    await act(async () => answer({ ...structuredClone(discovery), fields: ["Word", "Meaning"] }));
    await screen.findByText("Connected to Anki");
    expect(screen.queryByRole("button", { name: "Accept current fields" })).toBeNull();
  });

  it("lists interrupted requests, confirms a checked one and forgets one Anki never wrote", async () => {
    vi.mocked(api.pendingRequests).mockResolvedValue([
      { requestId: "a", port: 8765, profile: "User 1", model: "Basic", expression: "読む" },
      { requestId: "b", port: 8765, profile: "User 1", model: "Basic", expression: "書く" },
    ]);
    vi.mocked(api.checkNote).mockResolvedValueOnce({ status: "uncertain" });
    vi.mocked(api.checkNote).mockResolvedValueOnce({ status: "created", id: 77 });
    vi.mocked(api.forgetRequest).mockResolvedValueOnce({ status: "uncertain" });
    vi.mocked(api.forgetRequest).mockResolvedValueOnce({ status: "failed" });
    view(<AnkiSettings />);
    expect(await screen.findByText("Basic · 読む")).toBeInTheDocument();
    expect(screen.getByText("Tag: komori_request_a")).toBeInTheDocument();
    // Rows of the connection card's list, not a card of their own with a heading and a note.
    const group = screen.getByRole("group", { name: "Interrupted requests" });
    expect(group).toHaveClass("settings-list");
    expect(group.closest(".settings-card")).toBe(
      screen.getByText("Connected to Anki").closest(".settings-card"),
    );
    expect(screen.queryByRole("heading", { name: "Interrupted requests" })).toBeNull();
    expect(screen.queryByText(/Keep the original Anki profile open/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check outcome for 読む" }));
    expect(await screen.findByText(/^Still not confirmed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check outcome for 読む" }));
    expect(await screen.findByText("Confirmed note 77 in Anki.")).toBeInTheDocument();
    expect(screen.queryByText("Basic · 読む")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Forget 書く" }));
    expect(await screen.findByText(/^Still not confirmed/)).toBeInTheDocument();
    expect(screen.getByText("Basic · 書く")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget 書く" }));
    expect(await screen.findByText("Request forgotten.")).toBeInTheDocument();
    expect(screen.queryByText("Basic · 書く")).toBeNull();
    expect(api.checkNote).toHaveBeenCalledWith("a");
    expect(api.forgetRequest).toHaveBeenCalledWith("b");
  });

  it.each([
    [
      "otherPort",
      /^This request went to Anki on port 8765\. Set the local port to 8765 to check it\.$/,
    ],
    ["otherProfile", /^This request went to the Anki profile User 1\. Open that profile in Anki/],
  ] as const)("says why Check refuses a request sent to %s, naming it", async (error, text) => {
    vi.mocked(api.pendingRequests).mockResolvedValue([
      { requestId: "a", port: 8765, profile: "User 1", model: "Basic", expression: "読む" },
    ]);
    vi.mocked(api.checkNote).mockRejectedValueOnce(error);
    vi.mocked(api.forgetRequest).mockRejectedValueOnce(error);
    view(<AnkiSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Check outcome for 読む" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText("Basic · 読む")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget 読む" }));
    await waitFor(() => expect(api.forgetRequest).toHaveBeenCalledWith("a"));
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText("Basic · 読む")).toBeInTheDocument();
  });

  it.each([undefined, "deck"] as const)(
    "defaults an unsaved scope to the collection and preserves a saved scope: %s",
    async (duplicateScope) => {
      vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, duplicateScope });
      view(<AnkiSettings />);
      await screen.findByText("Connected to Anki");
      expect(screen.getByLabelText("Check duplicates in")).toHaveValue(
        duplicateScope ?? "collection",
      );
      expect(api.emptyAnki.duplicateScope).toBe("collection");
    },
  );

  it("leaves the connection to its status pill, with no paragraph repeating it", async () => {
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(screen.queryByText(/Choose a deck and note type/)).toBeNull();
    expect(document.querySelector(".anki-status")).toBeNull();
  });

  it("reports a missing saved deck or note type, but not one that was never chosen", async () => {
    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, deck: "", deckId: undefined, model: "" });
    const fresh = view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(api.saveAnki).not.toHaveBeenCalled();
    expect(screen.queryByText(/Choose an available/)).toBeNull();
    expect(screen.queryByText(/note type's fields need review/)).toBeNull();
    fresh.unmount();

    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, deck: "Gone" });
    const missingDeck = view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(api.saveAnki).not.toHaveBeenCalled();
    expect(screen.getByText(/Choose an available deck\./)).toBeInTheDocument();
    missingDeck.unmount();

    vi.mocked(api.loadAnki).mockResolvedValue({ ...prefs, model: "Gone" });
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(api.saveAnki).not.toHaveBeenCalled();
    expect(screen.getByText(/Choose an available note type\./)).toBeInTheDocument();
  });

  it("shows connection state automatically and saves dictionary dropdowns, custom text, tags and duplicate policy", async () => {
    vi.mocked(listDictionaries).mockResolvedValue([
      {
        id: 7,
        title: "Imported dictionary",
        enabled: true,
        revision: "1",
        termCount: 10,
        kanjiCount: 0,
        termMetaCount: 0,
        kanjiMetaCount: 0,
        hasFrequency: false,
        hasPitch: false,
        hasPronunciation: false,
        language: "ja",
        hasDefinitions: true,
      },
    ]);
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(api.discoverAnki).toHaveBeenCalledTimes(1);
    await user.selectOptions(screen.getByLabelText("Content for Back"), "{{dictionary:7}}");
    expect(screen.getByLabelText("Back template")).toHaveValue("{{dictionary:7}}");
    await user.selectOptions(screen.getByLabelText("Content for Back"), "custom");
    expect(screen.getByLabelText("Back template")).toBeVisible();
    await user.clear(screen.getByLabelText("Back template"));
    await user.type(screen.getByLabelText("Back template"), "Custom definition");
    expect(screen.getByLabelText("Content for Back")).toHaveValue("custom");
    for (const field of ["Local port", "API key (optional)", "Card tags"])
      expect(screen.getByLabelText(field)).toHaveAttribute("spellcheck", "false");
    await user.clear(screen.getByLabelText("Card tags"));
    await user.type(screen.getByLabelText("Card tags"), "Japanese book");
    await user.selectOptions(screen.getByLabelText("Add dictionary tag"), "7");
    expect(screen.getByRole("button", { name: "Remove Imported dictionary tag" })).toBeVisible();
    expect(screen.queryByText(/Frequency dictionaries add/)).toBeNull();
    await user.selectOptions(screen.getByLabelText("When the card already exists"), "overwrite");
    await waitFor(() => expect(api.saveAnki).toHaveBeenCalled());
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenCalledWith(
        expect.objectContaining({
          duplicatePolicy: "overwrite",
          mappings: {
            Basic: {
              ...prefs.mappings.Basic,
              tags: ["japanese", "book"],
              tagDictionaries: [7],
              templates: { Front: "{{expression}}", Back: "Custom definition" },
            },
          },
        }),
      ),
    );
    vi.mocked(api.discoverAnki).mockRejectedValue("unavailable");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Disconnected");
  });
  it("keeps text and frequency tags with the mapped fields, lowercasing and deduplicating before save/reload", async () => {
    vi.mocked(listDictionaries).mockResolvedValue([
      {
        id: 42,
        title: "TMW",
        enabled: true,
        revision: "1",
        termCount: 0,
        kanjiCount: 0,
        termMetaCount: 100,
        kanjiMetaCount: 0,
        hasFrequency: true,
        hasPitch: false,
        hasPronunciation: false,
        language: "ja",
        hasDefinitions: false,
      },
    ]);
    const user = userEvent.setup();
    const first = view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    const tags = screen.getByLabelText("Add dictionary tag");
    expect(tags.closest(".anki-mappings")).toBe(
      screen.getByLabelText("Content for Back").closest(".anki-mappings"),
    );
    expect(
      tags.compareDocumentPosition(screen.getByLabelText("Check duplicates in")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByLabelText("Content for Back")).not.toContainHTML(
      'value="{{dictionary:42}}"',
    );
    await user.clear(screen.getByLabelText("Card tags"));
    await user.type(screen.getByLabelText("Card tags"), "JaPanese BookTag JaPanese booktag");
    await user.selectOptions(tags, "42");
    await waitFor(() => expect(api.saveAnki).toHaveBeenCalled());
    const saved = vi.mocked(api.saveAnki).mock.calls[0][0];
    expect(saved.mappings.Basic.tagDictionaries).toEqual([42]);
    expect(saved.mappings.Basic.tags).toEqual(["japanese", "booktag"]);
    first.unmount();
    vi.mocked(api.loadAnki).mockResolvedValue(saved);
    view(<AnkiSettings />);
    expect(await screen.findByRole("button", { name: "Remove TMW tag" })).toBeVisible();
    expect(screen.getByLabelText("Card tags")).toHaveValue("japanese booktag");
    await user.click(screen.getByRole("button", { name: "Remove TMW tag" }));
    expect(screen.queryByRole("button", { name: "Remove TMW tag" })).not.toBeInTheDocument();
  });
  it("saves an edit by itself after a pause, shows saving, saved and failure, and retries", async () => {
    let finish!: () => void;
    vi.mocked(api.saveAnki).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    expect(screen.queryByRole("button", { name: "Save configuration" })).toBeNull();
    const bar = document.querySelector(".anki-save-bar")!;
    await user.selectOptions(screen.getByLabelText("When the card already exists"), "allow");
    await waitFor(() => expect(bar).toHaveAttribute("aria-busy", "true"));
    expect(bar).toHaveTextContent("Saving Anki configuration…");
    // Saving never locks the card.
    expect(screen.getByLabelText("Card tags")).toBeEnabled();
    await act(async () => finish());
    expect(bar).toHaveTextContent("Anki configuration saved on this computer.");
    expect(bar).toHaveAttribute("data-state", "saved");
    expect(api.saveAnki).toHaveBeenLastCalledWith(
      expect.objectContaining({ duplicatePolicy: "allow" }),
    );
    vi.mocked(api.saveAnki).mockRejectedValueOnce("storage");
    await user.type(screen.getByLabelText("Card tags"), " NewTag");
    expect(await screen.findByRole("alert")).toHaveTextContent("Configuration could not be saved.");
    expect(screen.getByRole("alert").closest(".anki-save-bar")).toBe(bar);
    // The next edit saves the failed one with it.
    await user.type(screen.getByLabelText("Card tags"), " More");
    await waitFor(() => expect(bar).toHaveAttribute("data-state", "saved"));
    expect(api.saveAnki).toHaveBeenCalledTimes(3);
    // A connection change waits for a test before anything is saved.
    await user.clear(screen.getByLabelText("Local port"));
    await user.type(screen.getByLabelText("Local port"), "8877");
    expect(screen.getByText("Connection not checked")).toBeVisible();
    expect(screen.getByText("Test the connection to continue with these choices.")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(api.saveAnki).toHaveBeenCalledTimes(3);
  });
  it("keeps invalid tag/template feedback in the status and saves once it is corrected", async () => {
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    const tags = screen.getByLabelText("Card tags");
    const bar = document.querySelector(".anki-save-bar")!;
    fireEvent.change(tags, { target: { value: "あ".repeat(43) } });
    expect(tags).toHaveAttribute("aria-invalid", "true");
    expect(bar).toHaveTextContent(/128 UTF-8 bytes/);
    fireEvent.change(tags, { target: { value: "MixedCase" } });
    expect(tags).toHaveAttribute("aria-invalid", "false");
    await user.click(screen.getByRole("button", { name: "Edit Front template" }));
    fireEvent.change(screen.getByLabelText("Front template"), { target: { value: "{{bad}}" } });
    expect(bar).toHaveTextContent(/Fix invalid templates/);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(api.saveAnki).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText("Content for Front"), "{{expression}}");
    await screen.findByText("Anki configuration saved on this computer.");
    expect(api.saveAnki).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveAnki).mock.lastCall![0].mappings.Basic.templates.Front).toBe(
      "{{expression}}",
    );
  });
  it("keeps the template edit button true to the editor it opens", async () => {
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    const edit = screen.getByRole("button", { name: "Edit Front template" });
    const editor = () => screen.getByLabelText("Front template").closest(".anki-template-editor")!;
    await user.selectOptions(screen.getByLabelText("Content for Front"), "{{expression}}");
    expect(edit).toHaveAttribute("aria-expanded", "false");
    expect(editor()).not.toBeVisible();
    await user.click(edit);
    expect(edit).toHaveAttribute("aria-expanded", "true");
    expect(editor()).toBeVisible();
    // A saved custom template lives in its editor: it stays open, and the button says so.
    const back = screen.getByRole("button", { name: "Edit Back template" });
    expect(back).toHaveAttribute("aria-expanded", "true");
    expect(back).toBeDisabled();
    expect(screen.getByLabelText("Back template")).toBeVisible();
  });
  it("normalizes independent text tags while keeping dictionary choices when switching note types", async () => {
    const saved = structuredClone(prefs);
    saved.mappings.Basic.tags = ["BasicTag"];
    saved.mappings.Basic.tagDictionaries = [42];
    saved.mappings.Other = {
      ...structuredClone(saved.mappings.Basic),
      modelId: 5,
      tags: ["OtherTAG"],
      tagDictionaries: [43],
    };
    vi.mocked(api.loadAnki).mockResolvedValue(saved);
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    await user.type(screen.getByLabelText("Card tags"), " EditedTag");
    await user.selectOptions(screen.getByLabelText("Note type"), "Other");
    await screen.findByText("Connected to Anki");
    expect(screen.getByLabelText("Card tags")).toHaveValue("othertag");
    expect(
      screen.getByRole("button", { name: "Remove Unavailable dictionary #43 tag" }),
    ).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Note type"), "Basic");
    await screen.findByText("Connected to Anki");
    expect(screen.getByLabelText("Card tags")).toHaveValue("basictag editedtag");
    expect(
      screen.getByRole("button", { name: "Remove Unavailable dictionary #42 tag" }),
    ).toBeVisible();
    await waitFor(() => expect(api.saveAnki).toHaveBeenCalled());
    expect(vi.mocked(api.saveAnki).mock.calls[0][0].mappings.Other.tags).toEqual(["othertag"]);
  });
  it("saves a pending edit when the card closes, and discards its feedback", async () => {
    let fail!: (error: string) => void;
    vi.mocked(api.saveAnki).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const user = userEvent.setup();
    const first = view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    await user.selectOptions(screen.getByLabelText("When the card already exists"), "allow");
    // Leaving the category right away still saves the change.
    first.unmount();
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenCalledWith(
        expect.objectContaining({ duplicatePolicy: "allow" }),
      ),
    );
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    await act(async () => fail("storage"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("saves a pending edit when the window closes", async () => {
    const user = userEvent.setup();
    view(<AnkiSettings />);
    await screen.findByText("Connected to Anki");
    await user.selectOptions(screen.getByLabelText("When the card already exists"), "allow");
    await act(async () => expect(await flushPendingWrites()).toBe(true));
    expect(api.saveAnki).toHaveBeenCalledWith(
      expect.objectContaining({ duplicatePolicy: "allow" }),
    );
  });
  it("requires explicit repair for decks and note types recreated under the same names", async () => {
    vi.mocked(api.discoverAnki).mockResolvedValue({
      ...discovery,
      deckIds: { Study: 10, Other: 3 },
      modelIds: { Basic: 20 },
    });
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Accept current deck" });
    expect(api.saveAnki).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Accept current deck" }));
    expect(api.saveAnki).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Accept current fields" }));
    await waitFor(() => expect(api.saveAnki).toHaveBeenCalled());
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenCalledWith({
        ...prefs,
        deckId: 10,
        mappings: { Basic: { ...prefs.mappings.Basic, modelId: 20 } },
      }),
    );
  });
  it("creates Lapis only on acceptance, refreshes discovery and offers explicit defaults", async () => {
    vi.mocked(api.createLapis).mockResolvedValue("created");
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Create Lapis…" });
    fireEvent.click(screen.getByRole("button", { name: "Create Lapis…" }));
    expect(api.createLapis).not.toHaveBeenCalled();
    // Its links open in the system browser, never in Komori's window.
    for (const [name, url] of [
      ["Original project and setup", "tree/f4eb29bd4129ae1dde068c64cf6557b7603462dc"],
      ["GPL-3.0 license", "blob/f4eb29bd4129ae1dde068c64cf6557b7603462dc/LICENSE"],
    ]) {
      expect(fireEvent.click(screen.getByRole("link", { name }))).toBe(false);
      expect(openExternalLink).toHaveBeenLastCalledWith(`https://github.com/donkuri/lapis/${url}`);
    }
    vi.mocked(api.discoverAnki).mockResolvedValue({
      ...discovery,
      models: ["Basic", "Lapis"],
      lapis: "compatible",
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Lapis" }));
    await screen.findByText(/Lapis is available/);
    expect(api.createLapis).toHaveBeenCalledTimes(1);
    vi.mocked(api.discoverAnki).mockResolvedValue({
      ...discovery,
      models: ["Basic", "Lapis"],
      fields: ["Expression", "MainDefinition", "Sentence", "Picture"],
      lapis: "compatible",
    });
    fireEvent.change(screen.getByLabelText("Note type"), { target: { value: "Lapis" } });
    // Chosen in the list, Lapis's fields take its defaults at once, and are saved.
    await waitFor(() =>
      expect(screen.getByLabelText("Expression template")).toHaveValue("{{expression}}"),
    );
    expect(screen.getByLabelText("Picture template")).toHaveValue("{{picture}}");
    expect(screen.queryByRole("button", { name: "Lapis default" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenLastCalledWith(
        expect.objectContaining({
          model: "Lapis",
          mappings: expect.objectContaining({
            Lapis: expect.objectContaining({
              modelId: 4,
              templates: {
                Expression: "{{expression}}",
                MainDefinition: "{{definition}}",
                Sentence: "{{sentence}}",
                Picture: "{{picture}}",
              },
            }),
          }),
        }),
      ),
    );
    expect(api.createNote).not.toHaveBeenCalled();
  });

  it("keeps a saved Lapis mapping's choices, fills the rest, and resets one field to its default", async () => {
    vi.mocked(api.loadAnki).mockResolvedValue({
      ...structuredClone(prefs),
      model: "Lapis",
      mappings: {
        ...structuredClone(prefs.mappings),
        Lapis: {
          modelId: 4,
          fields: ["Expression", "Sentence"],
          templates: { Expression: "{{reading}}", Sentence: "" },
          tags: ["mine"],
        },
      },
    });
    vi.mocked(api.discoverAnki).mockResolvedValue({
      ...discovery,
      models: ["Basic", "Lapis"],
      fields: ["Expression", "Sentence", "Picture", "Notes"],
      lapis: "compatible",
    });
    view(<AnkiSettings />);
    // The new field takes its default; the saved choices stay, even an empty one.
    await waitFor(() =>
      expect(screen.getByLabelText("Picture template")).toHaveValue("{{picture}}"),
    );
    expect(screen.getByLabelText("Expression template")).toHaveValue("{{reading}}");
    expect(screen.getByLabelText("Sentence template")).toHaveValue("");
    expect(screen.getByLabelText("Notes template")).toHaveValue("");
    // Each changed row, and only those, offers its default.
    const resets = screen.getAllByRole("button", { name: "Lapis default" });
    expect(resets).toHaveLength(2);
    fireEvent.click(resets[0]!);
    expect(screen.getByLabelText("Expression template")).toHaveValue("{{expression}}");
    expect(screen.getByLabelText("Sentence template")).toHaveValue("");
    expect(screen.getAllByRole("button", { name: "Lapis default" })).toHaveLength(1);
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mappings: expect.objectContaining({
            Lapis: {
              modelId: 4,
              fields: ["Expression", "Sentence", "Picture", "Notes"],
              templates: {
                Expression: "{{expression}}",
                Sentence: "",
                Picture: "{{picture}}",
                Notes: "",
              },
              tags: ["mine"],
            },
          }),
        }),
      ),
    );
  });

  it("offers no Lapis default on another note type", async () => {
    view(<AnkiSettings />);
    await screen.findByLabelText("Front template");
    expect(screen.queryByRole("button", { name: "Lapis default" })).not.toBeInTheDocument();
  });
  it("creates a deck with Lapis, named for the lookup language, and saves the choice", async () => {
    vi.mocked(api.createDeck).mockResolvedValue(undefined);
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    fireEvent.click(await screen.findByRole("button", { name: "New deck…" }));
    const name = screen.getByLabelText("Deck name");
    expect(name).toHaveValue("Japanese");
    fireEvent.change(name, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Create deck" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "Korean" } });
    vi.mocked(api.discoverAnki).mockResolvedValue({
      ...discovery,
      decks: ["Default", "Korean"],
      deckIds: { ...discovery.deckIds, Korean: 77 },
      models: ["Basic", "Lapis"],
      modelIds: { ...discovery.modelIds, Lapis: 88 },
      fields: ["Expression", "MainDefinition"],
      lapis: "compatible",
    });
    fireEvent.click(screen.getByRole("button", { name: "Create deck" }));
    await screen.findByText("Korean is ready.");
    expect(vi.mocked(api.createDeck).mock.calls[0][1]).toBe("Korean");
    expect(screen.getByLabelText("Deck")).toHaveValue("Korean");
    expect(screen.getByLabelText("Note type")).toHaveValue("Lapis");
    expect(screen.getByLabelText("Expression template")).toHaveValue("{{expression}}");
    expect(api.saveAnki).toHaveBeenCalledWith(
      expect.objectContaining({ deck: "Korean", deckId: 77, model: "Lapis" }),
    );
  });
  it("requires renewed discovery after failed Lapis creation", async () => {
    vi.mocked(api.createLapis).mockRejectedValue("unavailable");
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Create Lapis…" });
    fireEvent.click(screen.getByRole("button", { name: "Create Lapis…" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Lapis" }));
    await screen.findByText(/Test the connection again before creating Lapis/);
    expect(screen.queryByRole("button", { name: "Create Lapis…" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Create Lapis…" });
    expect(api.createLapis).toHaveBeenCalledTimes(1);
  });
  it("loads saved independent choices, repairs changed fields explicitly and saves", async () => {
    vi.mocked(api.discoverAnki).mockResolvedValue({ ...discovery, fields: ["Front", "New"] });
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Card Configuration");
    expect(screen.getByLabelText("Deck")).toHaveValue("Study");
    expect(screen.getByLabelText("Note type")).toHaveValue("Basic");
    expect(api.saveAnki).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Accept current fields" }));
    expect(screen.getByLabelText("Front template")).toHaveValue("{{expression}}");
    expect(screen.queryByLabelText("Back")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New template"), {
      target: { value: "{{definition}}" },
    });
    await waitFor(() => expect(api.saveAnki).toHaveBeenCalled());
    await waitFor(() =>
      expect(api.saveAnki).toHaveBeenCalledWith({
        ...prefs,
        mappings: {
          Basic: {
            modelId: 2,
            fields: ["Front", "New"],
            templates: { Front: "{{expression}}", New: "{{definition}}" },
          },
        },
      }),
    );
  });
  it("requires explicit acceptance for missing Lapis and preserves a decline", async () => {
    view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Create Lapis…" });
    expect(api.createLapis).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create Lapis…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.createLapis).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Create Lapis…" })).not.toBeInTheDocument();
  });
  it("reports unavailable service and saves nothing a setup step answers after disposal", async () => {
    vi.mocked(api.discoverAnki).mockRejectedValue("unavailable");
    const result = view(<AnkiSettings />);
    await screen.findByRole("button", { name: "Test connection" });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText(/Anki is not reachable/);
    expect(api.saveAnki).not.toHaveBeenCalled();
    result.unmount();
    // A new deck whose discovery answers after the settings closed is never saved.
    vi.mocked(api.discoverAnki).mockResolvedValue(structuredClone(discovery));
    vi.mocked(api.createDeck).mockResolvedValue(undefined);
    const late = view(<AnkiSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    fireEvent.click(await screen.findByRole("button", { name: "New deck…" }));
    fireEvent.change(screen.getByLabelText("Deck name"), { target: { value: "Korean" } });
    let answer!: (found: api.AnkiDiscovery) => void;
    vi.mocked(api.discoverAnki).mockReturnValue(new Promise((r) => (answer = r)));
    const asked = vi.mocked(api.discoverAnki).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Create deck" }));
    await waitFor(() => expect(vi.mocked(api.discoverAnki).mock.calls.length).toBe(asked + 1));
    late.unmount();
    await act(async () =>
      answer({
        ...discovery,
        decks: ["Default", "Korean"],
        deckIds: { ...discovery.deckIds, Korean: 77 },
        models: ["Basic", "Lapis"],
        modelIds: { ...discovery.modelIds, Lapis: 88 },
        fields: ["Expression", "MainDefinition"],
        lapis: "compatible",
      }),
    );
    expect(api.saveAnki).not.toHaveBeenCalled();
  });
});

it("persists the popup action independently with enabled legacy defaults", async () => {
  const saver = {
    load: vi.fn(async () => ({ readerPopupAnkiAction: false, readerPopupVoiceAction: true })),
    save: vi.fn(async () => {}),
  };
  function Control() {
    const value = useAppearance();
    return (
      <button onClick={() => value.setReaderPopupAnkiAction(!value.readerPopupAnkiAction)}>
        {value.readerPopupAnkiAction ? "Anki on" : "Anki off"}
      </button>
    );
  }
  render(
    <AppearanceProvider store={saver}>
      <Control />
    </AppearanceProvider>,
  );
  await screen.findByRole("button", { name: "Anki off" });
  fireEvent.click(screen.getByRole("button", { name: "Anki off" }));
  await waitFor(() =>
    expect(saver.save).toHaveBeenCalledWith(
      expect.objectContaining({ readerPopupAnkiAction: true, readerPopupVoiceAction: true }),
    ),
  );
  expect(normalizeAppearancePreferences({ readerPopupAnkiAction: "bad" })).not.toHaveProperty(
    "readerPopupAnkiAction",
  );
});

it("names the pinned Lapis commit in its credits from the code, in every language", async () => {
  const { catalogs, translatorFor } = await import("../../i18n/i18n");
  const { lapisCommit } = await import("./AnkiSettings");
  for (const [language, catalog] of Object.entries(catalogs)) {
    const credits = (catalog as Record<string, string>)["ankiSettings.lapisCredits"];
    expect(credits, language).toContain("{commit}");
    expect(credits, language).not.toMatch(/[0-9a-f]{40}/);
  }
  expect(translatorFor("en").t("ankiSettings.lapisCredits", { commit: lapisCommit })).toContain(
    `Version ${lapisCommit}.`,
  );
});
