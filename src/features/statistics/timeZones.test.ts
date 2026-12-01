import { afterAll, describe, expect, it } from "vitest";

import type { StoredReadingSession } from "./statisticsApi";
import { currentStreak, dayCount, dayKey, rangePeriods } from "./statistics";

// Day counting in pinned time zones, so daylight saving is tested whatever the machine's zone.
const machineZone = process.env.TZ;
afterAll(() => {
  if (machineZone === undefined) delete process.env.TZ;
  else process.env.TZ = machineZone;
});

function inZone(zone: string) {
  process.env.TZ = zone;
}

const iso = (time: number) => new Date(time).toISOString();

function readOn(...days: Date[]): StoredReadingSession[] {
  return days.map((day, index) => ({
    bookId: "11111111-1111-4111-8111-111111111111",
    bookTitle: null,
    finishCleared: false,
    id: `7777777${index}-7777-4777-8777-777777777777`,
    startedAt: +day,
    endedAt: +day + 600_000,
    activeMs: 600_000,
    unit: "characters",
    unitsRead: 100,
    startUnits: 0,
    endUnits: 100,
    totalUnits: 1000,
  }));
}

describe("days where clocks change at midnight", () => {
  it("starts Lebanon's spring-forward day at 01:00 and sends the bounds native accepts", () => {
    inZone("Asia/Beirut");
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-120);
    // The same instants as the native test `edits_the_days_around_a_clock_change_at_midnight`.
    const saturday = rangePeriods("today", new Date(2026, 2, 28, 12)).current!;
    expect([iso(saturday.start), iso(saturday.end)]).toEqual([
      "2026-03-27T22:00:00.000Z",
      "2026-03-28T22:00:00.000Z",
    ]);
    const sunday = rangePeriods("today", new Date(2026, 2, 29, 12)).current!;
    expect([iso(sunday.start), iso(sunday.end)]).toEqual([
      "2026-03-28T22:00:00.000Z",
      "2026-03-29T21:00:00.000Z",
    ]);
    expect(new Date(sunday.start).getHours()).toBe(1);
    expect(dayKey(new Date(sunday.start))).toBe("2026-03-29");
    expect(dayKey(new Date(sunday.start - 1))).toBe("2026-03-28");
  });

  it("starts Egypt's spring-forward day at 01:00", () => {
    inZone("Africa/Cairo");
    const friday = rangePeriods("today", new Date(2026, 3, 24, 12)).current!;
    expect([iso(friday.start), iso(friday.end)]).toEqual([
      "2026-04-23T22:00:00.000Z",
      "2026-04-24T21:00:00.000Z",
    ]);
  });

  for (const zone of ["Asia/Beirut", "America/Santiago", "Europe/Berlin", "America/New_York"])
    it(`counts days and streaks across daylight saving in ${zone}`, () => {
      inZone(zone);
      for (const month of [2, 3, 8, 9, 10]) {
        const days = new Date(2026, month + 1, 0).getDate();
        expect(dayCount(new Date(2026, month, 1), new Date(2026, month, days))).toBe(days);
        const custom = rangePeriods("custom", new Date(2026, month, 15), {
          from: new Date(2026, month, 1),
          to: new Date(2026, month, days),
        });
        expect(dayKey(new Date(custom.previous!.start))).toBe(
          dayKey(new Date(2026, month, 1 - days)),
        );
      }
      // A week read every evening, across the spring change in March or April.
      const evenings = Array.from({ length: 70 }, (_, day) => new Date(2026, 2, day + 1, 21));
      expect(currentStreak(readOn(...evenings), new Date(2026, 4, 9, 22))).toBe(70);
    });
});
