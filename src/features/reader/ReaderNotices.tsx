import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/Button";
import { NoticeClose } from "../../components/ui/NoticeClose";
import { useThemeScope } from "../../components/ui/themeScope";
import { useI18n, type MessageKey } from "../../i18n/i18n";
import {
  declineBookCompletion,
  getCompletionOffer,
  markBooksCompleted,
} from "../library/libraryApi";
import { endReaderHint, getReaderHintPending } from "../startup/startupApi";
import type { ReaderBookProgress } from "./renderer";

/** How much of the book may be left when Komori asks whether it is finished: about a page. */
const LEFT_AT_END = { characters: 500, words: 250 } as const;

/**
 * Within the book's last page or so, where an afterword or credits often stop a reader. A very
 * short book has to be nearly read too, or its first page would ask.
 */
export function isNearEnd({
  unit,
  current,
  total,
}: Pick<ReaderBookProgress, "unit" | "current" | "total">): boolean {
  return total > 0 && total - current <= LEFT_AT_END[unit] && current >= total * 0.9;
}

/**
 * Asks near a book's end whether it is finished, and marks it only on a yes. A no is kept with
 * the book until it is marked unread, and a book already marked completed is never asked about.
 */
export function ReaderCompletionOffer({
  bookId,
  onFeedback,
  progress,
}: {
  bookId: string;
  onFeedback: (message: string) => void;
  progress: ReaderBookProgress | null;
}) {
  const { t } = useI18n();
  const theme = useThemeScope();
  const near = progress !== null && isNearEnd(progress);
  const [offered, setOffered] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!near) return;
    let current = true;
    getCompletionOffer(bookId)
      .then((offer) => {
        if (current) setOffered(offer ? bookId : null);
      })
      // Without an answer nothing is asked.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [bookId, near]);
  if (!near || offered !== bookId) return null;

  async function complete() {
    setBusy(true);
    try {
      const marked = await markBooksCompleted([bookId]);
      if (!marked.includes(bookId)) throw new Error("refused");
      setOffered(null);
      onFeedback(t("reader.markedCompleted"));
    } catch {
      onFeedback(t("devices.saveError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="reader-notice" role="status" style={theme}>
      <span>{t("reader.finishedAsk")}</span>
      <Button disabled={busy} onClick={() => void complete()} tone="secondary">
        {t("library.markCompleted")}
      </Button>
      <NoticeClose
        onClose={() => {
          setOffered(null);
          void declineBookCompletion(bookId).catch(() => {});
        }}
      />
    </div>
  );
}

/**
 * Whether this new installation's one reading hint is still to be seen; `end` puts it away for
 * good. A first lookup does too: the reader knows how by then.
 */
export function useReaderHint(ready: boolean, lookedUp: boolean) {
  const [pending, setPending] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    getReaderHintPending()
      .then(setPending)
      .catch(() => {});
  }, [ready]);
  const end = useCallback(() => {
    setPending(false);
    void endReaderHint().catch(() => {});
  }, []);
  useEffect(() => {
    if (pending && lookedUp) end();
  }, [end, lookedUp, pending]);
  return { pending: pending && !lookedUp, end };
}

/** The hint shown in a new reader's first book: how to look a word up and open the menu. */
export function ReaderHint({ lines, onClose }: { lines: MessageKey[]; onClose: () => void }) {
  const { t } = useI18n();
  const theme = useThemeScope();
  return (
    <div className="reader-notice" role="status" style={theme}>
      <ul>
        {lines.map((line) => (
          <li key={line}>{t(line)}</li>
        ))}
      </ul>
      <NoticeClose onClose={onClose} />
    </div>
  );
}
