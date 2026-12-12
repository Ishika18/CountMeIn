// Stands in for nodemailer in the Cloudflare Worker build (wrangler.jsonc → alias): Workers can't
// open SMTP connections, so email goes through RESEND_API_KEY instead (server/email.ts).
const unavailable = () => {
  throw new Error('SMTP is not available on Cloudflare Workers. Set RESEND_API_KEY to send email alerts.');
};
export default { createTransport: unavailable };
