// Email alerts: "the time is locked in", with a calendar invite attached.
// On Cloudflare Workers with an EMAIL binding (send_email in wrangler.jsonc) and EMAIL_FROM set →
// sent through Cloudflare Email Service.
// RESEND_API_KEY set → sent through Resend's web API (works on Cloudflare Workers, which can't use SMTP).
// SMTP_HOST set → sent through any SMTP server (Gmail app password, Resend, SendGrid, Postmark…).
// Neither → each email is written to OUTBOX_DIR as an .eml file you can open in Mail
// (OUTBOX_DIR=none: just logged, for hosts without a disk).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DateTime } from 'luxon';
import nodemailer from 'nodemailer';
import type { EventRow } from './logic';
import { icsText, utcStamp } from './logic';

const env = (k: string, d = '') => process.env[k] || d;
/** Cloudflare's send_email binding (the Worker hands it over with useCloudflareEmail). */
export interface CloudflareEmail {
  send(m: {
    from: { name: string; email: string }; to: { name: string; email: string }; subject: string;
    text: string; html: string;
    attachments: { disposition: 'attachment'; filename: string; type: string; content: Uint8Array }[];
  }): Promise<{ messageId: string }>;
}
let cfEmail: CloudflareEmail | null = null;
/** Used only when EMAIL_FROM is set (an address on a domain onboarded for sending) and
 *  RESEND_API_KEY isn't (setting it switches to Resend). */
export function useCloudflareEmail(binding: CloudflareEmail | undefined) {
  cfEmail = binding && env('EMAIL_FROM') && !env('RESEND_API_KEY') ? binding : null;
}

export const emailConfigured = () => !!(cfEmail || env('RESEND_API_KEY') || env('SMTP_HOST'));

/** "Friday, Dec 12 · 6:00 – 8:00 PM (EST)" in the event's time zone. */
export function fmtWhen(ev: EventRow, start: number): string {
  const a = DateTime.fromSeconds(start, { zone: ev.tz }).setLocale('en-US');
  const b = DateTime.fromSeconds(start + ev.duration_min * 60, { zone: ev.tz }).setLocale('en-US');
  const t = (d: DateTime) => d.toFormat('h:mm a');
  const zone = a.toFormat('ZZZZ');
  const day = a.toFormat('cccc, LLL d');
  if (a.toISODate() !== b.toISODate()) return `${day}, ${t(a)} – ${b.toFormat('ccc LLL d')}, ${t(b)} (${zone})`;
  if (a.toFormat('a') === b.toFormat('a')) return `${day} · ${a.toFormat('h:mm')} – ${t(b)} (${zone})`;
  return `${day} · ${t(a)} – ${t(b)} (${zone})`;
}

export function googleCalLink(ev: EventRow, start: number, link: string) {
  const details = (ev.notes ? `${ev.notes}\n\n` : '') + link;
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: ev.title, details,
    dates: `${utcStamp(start)}/${utcStamp(start + ev.duration_min * 60)}`,
  });
  return `https://calendar.google.com/calendar/render?${q.toString().replace(/\+/g, '%20')}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function message(ev: EventRow, start: number, baseUrl: string, name: string, to: string, changed: boolean) {
  const link = `${baseUrl}/e/${ev.id}`;
  const when = fmtWhen(ev, start);
  const gcal = googleCalLink(ev, start, link);
  const lead = changed ? `${ev.organizer} changed the time for ${ev.title}.` : `${ev.organizer} locked in the time for ${ev.title}.`;
  const oldNote = changed
    ? 'Already added the old time? The attached invite updates it; if you used the Google Calendar link before, delete the old entry.'
    : '';
  const text =
    `Hi ${name},\n\n${lead}\n\n  ${when}\n${ev.notes ? `\n${ev.notes}\n` : ''}\n` +
    (changed ? `${oldNote}\n\n` : '') +
    'Add it to your calendar:\n' +
    `  Google Calendar: ${gcal}\n` +
    '  Apple / Outlook: open the attached invite.ics\n\n' +
    `Event page: ${link}\n\n` +
    "You're getting this because you left your email on this Count Me In event.\n";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f4fb;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1d1b2e">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:28px">
  <div style="font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#6b5cff">${changed ? '🔁 New time' : '🎉 It’s happening'}</div>
  <h1 style="margin:6px 0 4px;font-size:22px">${esc(ev.title)}</h1>
  <p style="margin:0 0 16px;color:#555">Hi ${esc(name)}, ${esc(lead)}</p>
  <div style="font-size:18px;font-weight:700;margin:0 0 16px;padding:14px 16px;background:#eefbf3;border-radius:12px">${esc(when)}</div>
  ${ev.notes ? `<p style="margin:0 0 16px;color:#555;white-space:pre-line">${esc(ev.notes)}</p>` : ''}
  <p style="margin:0 0 20px">
    <a href="${esc(gcal)}" style="display:inline-block;background:#6b5cff;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px">Add to Google Calendar</a>
    <span style="display:inline-block;margin-left:8px;color:#555;font-size:14px">Apple / Outlook: open the attached invite</span>
  </p>
  ${changed ? `<p style="margin:0 0 16px;font-size:14px;color:#555">${esc(oldNote)}</p>` : ''}
  <p style="margin:0;font-size:14px"><a href="${esc(link)}" style="color:#6b5cff">Open the event page</a></p>
  <p style="margin:20px 0 0;font-size:12px;color:#888">You’re getting this because you left your email on this Count Me In event.</p>
</div></body></html>`;
  const from = env('EMAIL_FROM') || env('SMTP_FROM') || env('SMTP_USER') || 'countmein@localhost';
  return {
    from: { name: 'Count Me In', address: from },
    to: { name, address: to },
    subject: `${changed ? 'New time' : 'Time locked in'}: ${ev.title} — ${when}`,
    text,
    html,
    attachments: [{ filename: 'invite.ics', content: icsText(ev, start, baseUrl), contentType: 'text/calendar; method=PUBLISH; charset=utf-8' }],
  };
}

type Message = ReturnType<typeof message>;

const quoteName = (s: string) => `"${s.replace(/["\\\r\n]/g, ' ')}"`;

/** One email through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
async function sendViaResend(m: Message) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `${quoteName(m.from.name)} <${m.from.address}>`,
      to: [`${quoteName(m.to.name)} <${m.to.address}>`],
      subject: m.subject,
      text: m.text,
      html: m.html,
      attachments: m.attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content, 'utf8').toString('base64'),
        content_type: a.contentType,
      })),
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Resend answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

/** One email through Cloudflare Email Service (https://developers.cloudflare.com/email-service/). */
async function sendViaCloudflare(binding: CloudflareEmail, m: Message) {
  try {
    await binding.send({
      from: { name: m.from.name, email: m.from.address },
      to: { name: m.to.name, email: m.to.address },
      subject: m.subject,
      text: m.text,
      html: m.html,
      attachments: m.attachments.map((a) => ({
        disposition: 'attachment' as const, filename: a.filename, type: a.contentType,
        content: new TextEncoder().encode(a.content),
      })),
    });
  } catch (err) {
    // e.g. E_RECIPIENT_PLAN_RESTRICTED: on the Workers Free plan only verified addresses get mail.
    const code = (err as { code?: string }).code;
    throw new Error(code ? `${code}: ${(err as Error).message}` : (err as Error).message);
  }
}

async function deliver(messages: Message[]) {
  try {
    if (cfEmail) {
      for (const m of messages) {
        try {
          await sendViaCloudflare(cfEmail, m);
          console.log(`[email] sent via Cloudflare: ${m.to.address} — ${m.subject}`);
        } catch (err) {
          console.log(`[email] failed for ${m.to.address}: ${(err as Error).message}`);
        }
      }
      return;
    }
    if (env('RESEND_API_KEY')) {
      for (const m of messages) {
        try {
          await sendViaResend(m);
          console.log(`[email] sent: ${m.to.address} — ${m.subject}`);
        } catch (err) {
          console.log(`[email] failed for ${m.to.address}: ${(err as Error).message}`);
        }
      }
      return;
    }
    if (!emailConfigured() && env('OUTBOX_DIR') === 'none') {
      for (const m of messages) console.log(`[email] not sent (no RESEND_API_KEY or SMTP_HOST): ${m.to.address} — ${m.subject}`);
      return;
    }
    if (!emailConfigured()) {
      const dir = path.resolve(env('OUTBOX_DIR', 'outbox'));
      mkdirSync(dir, { recursive: true });
      const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
      for (const m of messages) {
        const info: any = await t.sendMail(m);
        const safe = m.to.address.replace(/[^\w.@-]+/g, '_').slice(0, 80);
        writeFileSync(path.join(dir, `${Math.floor(Date.now() / 1000)}-${randomBytes(3).toString('hex')}-${safe}.eml`), info.message);
        console.log(`[email] saved to outbox (SMTP not set up): ${m.to.address} — ${m.subject}`);
      }
      return;
    }
    const port = Number(env('SMTP_PORT', '587'));
    const t = nodemailer.createTransport({
      // Implicit TLS on 465 (or SMTP_SECURE=true for providers' other TLS ports, e.g. 2465);
      // otherwise STARTTLS upgrades the connection.
      host: env('SMTP_HOST'), port, secure: env('SMTP_SECURE') ? env('SMTP_SECURE') === 'true' : port === 465,
      auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASSWORD') } : undefined,
      connectionTimeout: 20000,
    });
    for (const m of messages) {
      try {
        await t.sendMail(m);
        console.log(`[email] sent: ${m.to.address} — ${m.subject}`);
      } catch (err) {
        console.log(`[email] failed for ${m.to.address}: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    console.log("[email] couldn't send:", err);
  }
}

/** Email everyone who left an address; runs in the background so the organizer isn't kept waiting. */
const pending = new Set<Promise<void>>();

export function sendLockedInEmails(ev: EventRow, start: number, baseUrl: string, to: [string, string][], changed: boolean) {
  const job = deliver(to.map(([name, addr]) => message(ev, start, baseUrl, name, addr, changed)));
  pending.add(job);
  void job.finally(() => pending.delete(job));
}

/** Emails still going out. The Cloudflare Worker hands this to waitUntil so they finish after the reply. */
export const emailsInFlight = () => (pending.size ? Promise.allSettled([...pending]).then(() => {}) : null);

/** On shutdown: give emails that are still going out a chance to finish (up to `ms`). */
export async function flushEmails(ms = 15000) {
  if (!pending.size) return;
  console.log(`[email] waiting for ${pending.size} batch(es) to finish sending…`);
  await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, ms))]);
}
