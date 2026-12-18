export function WeekRhythm({ days, streak }: { days: { date: string; minutes: number }[]; streak: number }) {
  const max = Math.max(1, ...days.map((d) => d.minutes));
  const letter = (iso: string): string => new Date(iso + "T00:00:00").toLocaleDateString(undefined, { weekday: "narrow" });
  return (
    <section aria-label="This week">
      <h3>This week</h3>
      <small>{streak > 1 ? `You have read ${streak} days running.` : "Read a little each day."}</small>
      <div className="week">
        {days.map((d) => (
          <span key={d.date} title={`${d.minutes} min`}>
            <i style={{ height: `${Math.max(2, (d.minutes / max) * 100)}%` }} />
            {letter(d.date)}
          </span>
        ))}
      </div>
    </section>
  );
}
