import type { LibraryBook } from "../library/libraryApi";
import type { LibraryKanji, ReadingDevice, StoredReadingSession } from "./statisticsApi";
import type { StatisticsSource } from "./statisticsSource";

/** What the Statistics page counts from. */
export interface LoadedStatistics {
  books: LibraryBook[];
  sessions: StoredReadingSession[];
  devices: ReadingDevice[];
  /** When they were read, which a range still going is compared up to. */
  at: Date;
}

/**
 * What Statistics showed last, kept while Komori runs so opening the page again shows it at once
 * while it is read again. Each source (the phone's has the paired PC's books) has its own.
 */
let kept = new WeakMap<StatisticsSource, { data?: LoadedStatistics; kanji?: LibraryKanji[] }>();

export const statisticsCache = {
  data: (source: StatisticsSource) => kept.get(source)?.data,
  setData(source: StatisticsSource, data: LoadedStatistics) {
    kept.set(source, { ...kept.get(source), data });
  },
  kanji: (source: StatisticsSource) => kept.get(source)?.kanji,
  setKanji(source: StatisticsSource, kanji: LibraryKanji[]) {
    kept.set(source, { ...kept.get(source), kanji });
  },
  /** After sessions were deleted or a backup restored: nothing from before is shown first. */
  forget() {
    kept = new WeakMap();
  },
};
