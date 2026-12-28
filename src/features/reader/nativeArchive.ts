/**
 * An EPUB archive whose entries the native side lists and reads (see Reader content
 * access), so opening a book transfers the entries it reads rather than its whole archive.
 */
import { isAndroid } from "../../app/platform";
import { EpubResourceLimit, InvalidEpubDocument } from "./epubTolerance";

/** Bundle frames the native side writes for an entry over its entry limit and for damage. */
const TOO_LARGE_FRAME = 0xffff_ffff;
const DAMAGED_FRAME = 0xffff_fffe;
/** The native entry limit. A larger entry is refused natively, so it is never fetched ahead. */
const ENTRY_BYTES = 32 * 1024 * 1024;
/** Declared bytes and entries per bundle request, within the native bundle bounds. */
const BUNDLE_BYTES = 8 * 1024 * 1024;
const BUNDLE_ENTRIES = 1_000;
/** Bytes of text entries read one at a time that a book's session keeps. */
const KEPT_TEXT_BYTES = 16 * 1024 * 1024;

export interface NativeEntry {
  readonly name: string;
  /** Its place in the native entry list, which native requests name it by. */
  readonly number: number;
  /** Its declared size, which the native side never reads past. */
  readonly size: number;
}

function failure(status: number) {
  if (status === 413) return new EpubResourceLimit();
  if (status === 422) return new InvalidEpubDocument();
  return new Error("EPUB content unavailable");
}

function unavailable(): never {
  throw new Error("EPUB content unavailable");
}

export class NativeZip {
  private readonly entries = new Map<string, NativeEntry>();
  /** Entries fetched ahead in bundles, and text entries read alone, kept for the book's
   * session. */
  private readonly prefetched = new Map<number, Promise<Uint8Array>>();
  private keptText = 0;

  constructor(
    private readonly url: string,
    private readonly signal: AbortSignal,
    listing: unknown,
  ) {
    if (!Array.isArray(listing)) unavailable();
    listing.forEach((entry: unknown, number) => {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        !Number.isSafeInteger(entry[1]) ||
        entry[1] < 0
      )
        unavailable();
      this.entries.set(entry[0], { name: entry[0], number, size: entry[1] as number });
    });
  }

  entry(name: string): NativeEntry | undefined {
    return this.entries.get(name);
  }

  /** An entry's text, a byte order mark kept. */
  async text(entry: NativeEntry): Promise<string> {
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await this.readText(entry));
  }

  bytes({ number }: NativeEntry): Promise<Uint8Array> {
    return this.read(number);
  }

  /** Fetches the named entries ahead, a few bundle requests for many small documents, and
   * keeps them for later reads. Each read still counts against the book's budgets. */
  prefetch(names: Iterable<string>) {
    let batch: number[] = [];
    let bytes = 0;
    const send = () => {
      if (!batch.length) return;
      const numbers = batch;
      const frames = this.bundle(numbers);
      numbers.forEach((number, index) => {
        const read = frames.then((frames) => {
          const frame = frames[index]!;
          if (frame instanceof Error) throw frame;
          return frame;
        });
        // A read that fails is reported to whoever reads that entry, if anyone does.
        read.catch(() => undefined);
        this.prefetched.set(number, read);
      });
      batch = [];
      bytes = 0;
    };
    for (const name of names) {
      const entry = this.entries.get(name);
      if (!entry || entry.size > ENTRY_BYTES || this.prefetched.has(entry.number)) continue;
      if (batch.length && (bytes + entry.size > BUNDLE_BYTES || batch.length === BUNDLE_ENTRIES))
        send();
      batch.push(entry.number);
      bytes += entry.size;
    }
    send();
  }

  private async fetch(url: string, init?: RequestInit) {
    const response = await fetch(url, { ...init, signal: this.signal, cache: "no-store" });
    if (!response.ok) throw failure(response.status);
    return new Uint8Array(await response.arrayBuffer());
  }

  private read(number: number) {
    return this.prefetched.get(number) ?? this.fetch(`${this.url}/${number}`);
  }

  /** A chapter is read for its check, its page, its count and searches; a text entry is
   * fetched once, within a budget. */
  private readText(entry: NativeEntry) {
    const read = this.read(entry.number);
    if (!this.prefetched.has(entry.number) && this.keptText + entry.size <= KEPT_TEXT_BYTES) {
      this.keptText += entry.size;
      this.prefetched.set(entry.number, read);
      // A read that fails is reported to whoever reads that entry.
      read.catch(() => undefined);
    }
    return read;
  }

  /** One bundle: the entries' little-endian u32 numbers in, length-framed entries out. Android's
   * WebView passes no request bodies, so there the numbers are listed in the path instead. */
  private async bundle(numbers: number[]) {
    const request = new DataView(new ArrayBuffer(numbers.length * 4));
    numbers.forEach((number, index) => request.setUint32(index * 4, number, true));
    // A body without a content type keeps this a simple request, with no CORS preflight.
    const bytes = await (isAndroid
      ? this.fetch(`${this.url}/bundle/${numbers.join(",")}`)
      : this.fetch(this.url, { method: "POST", body: request.buffer }));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const frames: (Uint8Array | Error)[] = [];
    let at = 0;
    for (let index = 0; index < numbers.length; index++) {
      if (at + 4 > bytes.length) unavailable();
      const length = view.getUint32(at, true);
      at += 4;
      if (length === TOO_LARGE_FRAME) frames.push(new EpubResourceLimit());
      else if (length === DAMAGED_FRAME) frames.push(new InvalidEpubDocument());
      else {
        if (at + length > bytes.length) unavailable();
        frames.push(bytes.subarray(at, at + length));
        at += length;
      }
    }
    if (at !== bytes.length) unavailable();
    return frames;
  }
}

/** Fetches the entry list of a prepared content URL. */
export async function openNativeArchive(url: string, signal: AbortSignal): Promise<NativeZip> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw failure(response.status);
  return new NativeZip(url, signal, await response.json());
}
