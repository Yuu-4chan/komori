import { useId, useState } from "react";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { i18n, useI18n } from "../../i18n/i18n";
import { formatDuration } from "./readingSession";
import { chartTicks, chartValue, type ChartBar, type ChartMeasure } from "./statistics";
import { formatCompact, formatMonth, numbers } from "./StatisticsCards";

const measureLabels = {
  time: "statistics.chartTime",
  characters: "statisticsCards.charactersLabel",
  words: "statisticsCards.wordsLabel",
  speed: "statistics.chartSpeed",
} as const;

/** The bars named under the axis: few enough to stay apart on a phone. */
function named(bars: readonly ChartBar[], by: "day" | "month"): Set<number> {
  const all = bars.map((_, index) => index);
  if (by === "month" && bars.length > 16) {
    const years = all.filter((index) => bars[index].date.getMonth() === 0);
    const every = Math.ceil(years.length / 8);
    return new Set(years.filter((_, index) => index % every === 0));
  }
  // Weeks for a month's days, so the same days are named every month.
  const every = bars.length <= 8 ? 1 : by === "month" ? 2 : bars.length <= 35 ? 7 : 14;
  return new Set(all.filter((index) => index % every === 0));
}

/** The reading over a range as bars, by the day or the month, in the measure chosen. */
export function ReadingChart({
  bars,
  by,
  description,
  measure: saved,
  onMeasureChange,
}: {
  bars: readonly ChartBar[];
  by: "day" | "month";
  description: string;
  measure: ChartMeasure;
  onMeasureChange: (measure: ChartMeasure) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [shown, setShown] = useState<number | null>(null);
  const read = (unit: "characters" | "words") => bars.some(({ totals }) => totals[unit] > 0);
  const words = read("words");
  const characters = read("characters") || !words;
  // Only what the range has is offered; the saved choice returns once it does.
  const measures: ChartMeasure[] = [
    "time",
    ...(characters ? (["characters"] as const) : []),
    ...(words ? (["words"] as const) : []),
    "speed",
  ];
  const measure = measures.includes(saved) ? saved : characters ? "characters" : "words";
  const speedUnit = characters ? "characters" : "words";
  const values = bars.map(({ totals }) => chartValue(totals, measure, speedUnit));
  const ticks = chartTicks(Math.max(0, ...values.map((value) => value ?? 0)), measure);
  const top = ticks[ticks.length - 1];
  const label = (value: number) =>
    measure === "time"
      ? formatDuration(value)
      : measure === "speed"
        ? t(speedUnit === "characters" ? "speed.chars" : "speed.words", {
            count: numbers.format(value),
          })
        : numbers.format(value);
  const tickLabel = (value: number) =>
    value === 0
      ? numbers.format(0)
      : measure === "time"
        ? formatDuration(value)
        : top >= 10_000
          ? formatCompact(value)
          : numbers.format(value);
  const title = (date: Date) =>
    by === "month"
      ? formatMonth(date)
      : i18n().date(date, { weekday: "short", month: "short", day: "numeric" });
  const axisLabel = (date: Date) =>
    by === "month"
      ? bars.length > 16
        ? i18n().date(date, { year: "numeric" })
        : i18n().date(date, { month: "short" })
      : bars.length <= 8
        ? i18n().date(date, { weekday: "short" })
        : bars.length <= 31 && bars[0].date.getDate() === 1
          ? i18n().date(date, { day: "numeric" })
          : i18n().date(date, { month: "short", day: "numeric" });
  const labels = named(bars, by);
  const at = (index: number) =>
    ({ "--chart-at": (index + 0.5) / bars.length }) as React.CSSProperties;
  const any = values.some((value) => value);
  const active = shown !== null && shown < bars.length ? shown : null;
  const step = (by: number) =>
    setShown((current) =>
      Math.max(0, Math.min(bars.length - 1, (current ?? (by > 0 ? -1 : bars.length)) + by)),
    );
  return (
    <section className="statistics-card reading-chart" aria-labelledby={id}>
      <div className="statistics-card__heading reading-chart__heading">
        <div>
          <h2 id={id}>{t("statistics.chart")}</h2>
          <span>{description}</span>
        </div>
        <SegmentedControl
          className="segmented-control--toolbar"
          label={t("statistics.chartMeasure")}
          onChange={onMeasureChange}
          options={measures.map((value) => ({ value, label: t(measureLabels[value]) }))}
          value={measure}
        />
      </div>
      {any ? (
        <div className="reading-chart__body">
          <div className="reading-chart__ticks" aria-hidden="true">
            {ticks.map((tick) => (
              <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
                {tickLabel(tick)}
              </span>
            ))}
          </div>
          <div
            className="reading-chart__plot"
            role="group"
            aria-labelledby={id}
            tabIndex={0}
            onBlur={() => setShown(null)}
            onKeyDown={(event) => {
              const forward = document.documentElement.dir === "rtl" ? "ArrowLeft" : "ArrowRight";
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              step(event.key === forward ? 1 : -1);
            }}
            onPointerLeave={() => setShown(null)}
          >
            {ticks.map((tick) => (
              <i
                aria-hidden="true"
                className="reading-chart__line"
                key={tick}
                style={{ bottom: `${(tick / top) * 100}%` }}
              />
            ))}
            <div className="reading-chart__bars" aria-hidden="true">
              {bars.map((bar, index) => (
                <div
                  className={
                    active === index
                      ? "reading-chart__slot reading-chart__slot--shown"
                      : "reading-chart__slot"
                  }
                  key={+bar.date}
                  onPointerDown={() => setShown(index)}
                  onPointerEnter={() => setShown(index)}
                >
                  {values[index] ? (
                    <span
                      className="reading-chart__bar"
                      style={{ height: `${(values[index] / top) * 100}%` }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
            {active === null ? null : (
              <div className="reading-chart__tip" role="status" style={at(active)}>
                <strong>
                  {values[active] ? label(values[active]) : t("statisticsCards.noReading")}
                </strong>
                <span>{title(bars[active].date)}</span>
              </div>
            )}
          </div>
          <div className="reading-chart__days" aria-hidden="true">
            {bars.map((bar, index) =>
              labels.has(index) ? (
                <span key={+bar.date} style={at(index)}>
                  {axisLabel(bar.date)}
                </span>
              ) : null,
            )}
          </div>
          <table className="visually-hidden">
            <caption>{`${t("statistics.chart")}: ${t(measureLabels[measure])}`}</caption>
            <tbody>
              {bars.map((bar, index) =>
                values[index] ? (
                  <tr key={+bar.date}>
                    <th scope="row">{title(bar.date)}</th>
                    <td>{label(values[index])}</td>
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="statistics-card__empty">{t("statisticsCards.noReading")}</p>
      )}
    </section>
  );
}
