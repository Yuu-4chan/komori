import { useEffect, useState } from "react";

/** The first local midnight after `time`. */
export function nextMidnight(time: number): number {
  const day = new Date(time);
  day.setHours(24, 0, 0, 0);
  return day.getTime();
}

/**
 * The current moment, renewed whenever the local day changes: at local midnight, and when the
 * window is focused or shown again (a timer may sleep through midnight with the PC or phone).
 */
export function useToday(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const time = Date.now();
      setNow((current) => (time >= nextMidnight(current.getTime()) ? new Date(time) : current));
      clearTimeout(timer);
      // A little past midnight, so the new day has begun when it fires.
      timer = setTimeout(check, nextMidnight(time) - time + 50);
    };
    check();
    const visible = () => {
      if (document.visibilityState !== "hidden") check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return now;
}
