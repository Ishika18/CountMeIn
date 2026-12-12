// Who's coming to a time, in one plain line (best-times rows and the locked-in card).
import type { Attendance } from './api';
import { fmtHours } from './format';

function split(a: Attendance, tz: string) {
  const part = new Map(a.part.map((p) => [p.name, p]));
  const label = (n: string) => `${n} ${fmtHours(part.get(n)!.start, part.get(n)!.end, tz)}`;
  return {
    whole: a.free.filter((n) => !part.has(n)),
    dropIns: a.free.filter((n) => part.has(n)).map(label),
    forPart: a.busy.filter((n) => part.has(n)).map(label),
    out: a.busy.filter((n) => !part.has(n)),
  };
}

/** "4 of 5 can make it · dropping in: Sam 2 – 4 PM · not Bo" */
export function whoLine(a: Attendance, tz: string) {
  const { dropIns, forPart, out } = split(a, tz);
  return [
    a.count === a.total ? 'Everyone can make it' : `${a.count} of ${a.total} can make it`,
    dropIns.length && `dropping in: ${dropIns.join(', ')}`,
    forPart.length && `free for part: ${forPart.join(', ')}`,
    out.length && `not ${out.join(', ')}`,
  ].filter(Boolean).join(' · ');
}

/** "Works for Jon, Mei · Dropping in: Sam 2 – 4 PM · Can't make it: Bo" */
export function finalWhoLine(a: Attendance, tz: string) {
  const { whole, dropIns, forPart, out } = split(a, tz);
  if (!a.part.length && !out.length) return `Works for everyone: ${whole.join(', ')}`;
  return [
    `Works for ${whole.join(', ') || 'nobody yet'}`,
    dropIns.length && `Dropping in: ${dropIns.join(', ')}`,
    forPart.length && `Free for part: ${forPart.join(', ')}`,
    out.length && `Can't make it: ${out.join(', ')}`,
  ].filter(Boolean).join(' · ');
}

/** Drop-in choices for an event of `duration` minutes: 0 (whole time) or 30 min up to just under it. */
export function minStayOptions(duration: number, wholeLabel: string, label: (m: number) => string) {
  const out: { value: number; label: string }[] = [{ value: 0, label: wholeLabel }];
  for (let m = 30; m < duration; m += 30) out.push({ value: m, label: label(m) });
  return out;
}
