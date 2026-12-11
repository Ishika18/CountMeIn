import { eventLink, icsUrl, type EventData } from './api';

const utcStamp = (s: number) => new Date(s * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const q = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

export function calendarLinks(ev: Pick<EventData, 'id' | 'title' | 'notes'>, start: number, end: number) {
  const details = (ev.notes ? `${ev.notes}\n\n` : '') + `Scheduled with Count Me In: ${eventLink(ev.id)}`;
  return {
    google: `https://calendar.google.com/calendar/render?${q({ action: 'TEMPLATE', text: ev.title, dates: `${utcStamp(start)}/${utcStamp(end)}`, details })}`,
    outlook: `https://outlook.live.com/calendar/0/deeplink/compose?${q({
      path: '/calendar/action/compose', rru: 'addevent', subject: ev.title,
      startdt: new Date(start * 1000).toISOString(), enddt: new Date(end * 1000).toISOString(), body: details,
    })}`,
    ics: icsUrl(ev.id, start),
  };
}
