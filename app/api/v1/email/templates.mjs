// =============================================================================
// email/templates.mjs — registry of named transactional templates.
// -----------------------------------------------------------------------------
// Every email the system sends is composed by one of these factory functions.
// They return an EmailTemplate object that template.mjs renders into HTML+text.
// =============================================================================

import { renderEmail, BRAND } from './template.mjs';
import { publicReference } from '../platform/demo-portfolio.mjs';

const BASE = process.env.PUBLIC_BASE_URL ?? process.env.APP_ORIGIN ?? 'https://report.farm';

// -----------------------------------------------------------------------------
// 1. Contact form — confirmation to the submitter
// -----------------------------------------------------------------------------
// contact.mjs passes readable labels in `mission_line` and `industry`, never codes.
export const CONTACT_REPLY_TIME = '5 business days';

// Visitor text on one line: no control characters (a line break could split a
// subject or a log line), and no longer than `max`.
const contactLine = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// The visitor's address has not been checked, so this email repeats nothing they
// wrote except their first name: it cannot carry someone else's text to a stranger.
export function contactConfirmation({ first_name, mission_line }) {
  return renderEmail({
    subject:   'We received your request — Report.Farm',
    preheader: `Thank you for writing to us. We reply within ${CONTACT_REPLY_TIME}.`,
    eyebrow:   'REQUEST RECEIVED',
    title:     `Thank you, ${contactLine(first_name, 60)}.`,
    accent:    BRAND.cyan,
    blocks: [
      { kind: 'paragraph', text: `We have your request and will reply within ${CONTACT_REPLY_TIME}.` },
      { kind: 'kpi', rows: [
        { label: 'You asked about', value: mission_line || 'Not given' },
        { label: 'Reply within',    value: CONTACT_REPLY_TIME },
      ]},
      { kind: 'heading',   text: 'What happens next' },
      { kind: 'list', items: [
        'We read your request and reply by email.',
        'If you asked for an NDA, we settle it before you share anything sensitive.',
      ]},
      { kind: 'paragraph', text: 'To add anything, reply to this email.' },
    ],
    cta: { label: 'See the platform', href: `${BASE}/platform.html` },
    footerNote: 'You received this email because you submitted the contact form on report.farm/contact.html.',
  });
}

// -----------------------------------------------------------------------------
// 2. Contact form — internal notice of a new request
// -----------------------------------------------------------------------------
export function contactInternal({ first_name, last_name, email, company, industry, mission_line, message, newsletter, ip, user_agent }) {
  const interest = mission_line || 'Not given';
  return renderEmail({
    subject:   `[Contact] ${contactLine(first_name, 60)} ${contactLine(last_name, 60)} · ${contactLine(company)} · ${contactLine(interest)}`,
    preheader: `${company} — ${industry || 'Not given'} — ${interest}`,
    eyebrow:   'NEW REQUEST',
    title:     `${first_name} ${last_name}`,
    accent:    BRAND.amber,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'Email',          value: email },
        { label: 'Company',        value: company },
        { label: 'Operation type', value: industry || 'Not given' },
        { label: 'Asked about',    value: interest },
        { label: 'Newsletter',     value: newsletter ? 'opted in' : 'no' },
      ]},
      { kind: 'heading',   text: 'Message' },
      { kind: 'paragraph', text: message },
      { kind: 'divider' },
      { kind: 'kpi', rows: [
        { label: 'IP',         value: ip ?? '—' },
        { label: 'User agent', value: (user_agent ?? '—').slice(0, 80) },
      ]},
    ],
    cta: { label: `Reply to ${first_name}`, href: `mailto:${email}` },
    footerNote: `Sent from /contact.html. Saved in public.contact_submission. Reply within ${CONTACT_REPLY_TIME}.`,
  });
}

// -----------------------------------------------------------------------------
// 3. Welcome / registration
// -----------------------------------------------------------------------------
export function welcome({ first_name, tenant_name }) {
  return renderEmail({
    subject:   `Welcome to Report.Farm${tenant_name ? ', ' + tenant_name : ''}`,
    preheader: 'Your account is ready. Start by adding your first farm.',
    eyebrow:   'WELCOME',
    title:     `Welcome, ${first_name}.`,
    accent:    BRAND.green,
    blocks: [
      { kind: 'paragraph', text: 'Your Report.Farm account is ready. Sign in and start by adding your first farm.' },
      { kind: 'heading', text: 'Getting started' },
      { kind: 'list', items: [
        'Add a farm, then draw its fields on the map, or import their outlines from a GeoJSON, KML or zipped Shapefile file.',
        'Split a field into zones where parts of it are farmed differently.',
        'What each farm page shows depends on your plan and on which parts of Report.Farm are switched on for your account.',
      ]},
    ],
    cta: { label: 'Open Report.Farm', href: `${BASE}/operations.html` },
    footerNote: 'You received this email because a Report.Farm account was opened for you.',
  });
}

// -----------------------------------------------------------------------------
// 4. Password reset
// -----------------------------------------------------------------------------
export function passwordReset({ first_name, reset_url, expires_minutes = 30 }) {
  return renderEmail({
    subject:   'Reset your Report.Farm password',
    preheader: `Use the link below to set a new password. It expires in ${expires_minutes} minutes.`,
    eyebrow:   'PASSWORD RESET',
    title:     'Reset your password.',
    accent:    BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: `Hi ${first_name}, we received a request to reset the password on your Report.Farm account.` },
      { kind: 'paragraph', text: `Click the button below to choose a new password. The link is single-use and expires in ${expires_minutes} minutes.` },
      { kind: 'panel', text: "If you didn't request this, you can safely ignore this email — your password won't change." },
    ],
    cta: { label: 'Reset password', href: reset_url },
    footerNote: 'Trouble with the button? Paste the link into your browser address bar.',
  });
}

// -----------------------------------------------------------------------------
// 5. Newsletter subscribe confirmation (double opt-in)
// -----------------------------------------------------------------------------
export function newsletterConfirm({ first_name, confirm_url }) {
  return renderEmail({
    subject:   'Confirm your Report.Farm newsletter subscription',
    preheader: 'One click to confirm — then product updates roughly monthly. No spam.',
    eyebrow:   'CONFIRM SUBSCRIPTION',
    title:     'One last step.',
    accent:    BRAND.cyan,
    blocks: [
      { kind: 'paragraph', text: `Hi${first_name ? ' ' + first_name : ''} — confirm your subscription so we can start sending you product updates.` },
      { kind: 'panel', text: "We send roughly one email a month. No spam. To leave the newsletter, write to [privacy contact email]." },
    ],
    cta: { label: 'Confirm subscription', href: confirm_url },
    footerNote: 'If you didn’t sign up, you can ignore this and we won’t add you to the list.',
  });
}

// -----------------------------------------------------------------------------
// 6. Lead status change (internal — sales notification)
// -----------------------------------------------------------------------------
export function leadStatusChanged({ lead_name, from_status, to_status, by_user, note }) {
  return renderEmail({
    subject:   `Lead ${lead_name}: ${from_status} → ${to_status}`,
    preheader: `${by_user} moved ${lead_name} to ${to_status}.`,
    eyebrow:   'LEAD UPDATED',
    title:     `${lead_name}`,
    accent:    BRAND.blue,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'From',  value: from_status },
        { label: 'To',    value: to_status },
        { label: 'By',    value: by_user },
      ]},
      ...(note ? [{ kind: 'panel', text: note }] : []),
    ],
    cta: { label: 'Open in Sales', href: `${BASE}/sales.html` },
  });
}

// -----------------------------------------------------------------------------
// 7. Case assigned (internal — ops notification)
// -----------------------------------------------------------------------------
export function caseAssigned({ case_title, assignee_name, priority, by_user, case_id }) {
  return renderEmail({
    subject:   `[${priority?.toUpperCase()}] Case assigned: ${case_title}`,
    preheader: `${by_user} assigned you ${case_title}.`,
    eyebrow:   'CASE ASSIGNED',
    title:     case_title,
    accent:    priority === 'high' || priority === 'critical' ? BRAND.red : BRAND.amber,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'Assignee', value: assignee_name },
        { label: 'Priority', value: priority },
        { label: 'By',       value: by_user },
      ]},
      { kind: 'paragraph', text: 'Open the case to see the detection, activity log, and any attached intel.' },
    ],
    cta: { label: 'Open case', href: `${BASE}/pm.html#case-${case_id}` },
  });
}

// -----------------------------------------------------------------------------
// 8. Lead created (internal — sales pickup notification)  [S3B]
// -----------------------------------------------------------------------------
export function leadCreated({ lead_name, lead_company, lead_status, lead_source, by_user, lead_id }) {
  return renderEmail({
    subject:   `New lead: ${lead_name}${lead_company ? ' (' + lead_company + ')' : ''}`,
    preheader: `${by_user} created a new ${lead_status} lead.`,
    eyebrow:   'NEW LEAD',
    title:     lead_name,
    accent:    BRAND.cyan,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'Company', value: lead_company ?? '-' },
        { label: 'Status',  value: lead_status  ?? 'Info Request' },
        { label: 'Source',  value: lead_source  ?? 'Unknown' },
        { label: 'By',      value: by_user      ?? 'system' },
      ]},
      { kind: 'paragraph', text: 'Pick this lead up in the Sales workspace to assign an owner and start working it.' },
    ],
    cta: { label: 'Open in Sales', href: `${BASE}/sales.html#lead-${lead_id}` },
  });
}

// -----------------------------------------------------------------------------
// 9. Meeting scheduled (internal — attendee/owner notification)  [S3B]
// -----------------------------------------------------------------------------
export function meetingScheduled({ title, start_at, end_at, location, notes, by_user, meeting_id }) {
  const startTxt = start_at ? new Date(start_at).toUTCString() : '-';
  const endTxt   = end_at   ? new Date(end_at).toUTCString()   : '-';
  return renderEmail({
    subject:   `Meeting scheduled: ${title}`,
    preheader: `${by_user} scheduled ${title} on ${startTxt}.`,
    eyebrow:   'MEETING SCHEDULED',
    title,
    accent:    BRAND.blue,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'Starts',   value: startTxt },
        { label: 'Ends',     value: endTxt },
        { label: 'Location', value: location ?? '-' },
        { label: 'By',       value: by_user  ?? 'system' },
      ]},
      ...(notes ? [{ kind: 'panel', text: notes }] : []),
    ],
    cta: { label: 'Open calendar', href: `${BASE}/calendar.html#meeting-${meeting_id}` },
  });
}

// -----------------------------------------------------------------------------
// 10. Chat alert (internal — escalation from the conversation thread)  [S3B]
// -----------------------------------------------------------------------------
export function chatAlert({ conversation_id, conversation_subject, message_excerpt, by_user }) {
  return renderEmail({
    subject:   `Chat alert: ${conversation_subject}`,
    preheader: `${by_user} flagged ${conversation_subject} for review.`,
    eyebrow:   'CHAT ALERT',
    title:     conversation_subject,
    accent:    BRAND.amber,
    blocks: [
      { kind: 'kpi', rows: [
        { label: 'Flagged by', value: by_user ?? 'system' },
      ]},
      ...(message_excerpt ? [{ kind: 'panel', text: message_excerpt }] : []),
      { kind: 'paragraph', text: 'Open the conversation to review the full thread and respond.' },
    ],
    cta: { label: 'Open conversation', href: `${BASE}/messages.html#convo-${conversation_id}` },
  });
}

// -----------------------------------------------------------------------------
// Greenness and weather alerts. One email per farm and check.
// -----------------------------------------------------------------------------
// An alert about a public reference farm opens with the same banner as its page.
export function farmAlert({ farm, farm_id, changes, kind = 'greenness', note = null, public_reference = null }) {
  const reference = publicReference(public_reference);
  const one = changes.length === 1; const weather = kind === 'weather';
  const many = weather ? `${changes.length} weather warnings` : kind === 'greenness' ? `${changes.length} zones lost greenness` : `${changes.length} alerts`;
  const closing = note ?? (weather ? 'From the National Weather Service forecast. Forecasts change, so check again before you act, and follow official warnings at weather.gov.'
    : kind === 'greenness' ? 'If this was planned, close the alert and tell us so. You can also set a quiet period for the zone.' : null);
  return renderEmail({
    subject:   `${farm}: ${one ? changes[0].title : many}`,
    preheader: one ? changes[0].summary : changes.map((x) => x.title).join('. '),
    eyebrow:   farm,
    title:     one ? changes[0].title : many,
    accent:    BRAND.amber,
    blocks: [
      ...(reference ? [{ kind: 'panel', text: reference.line }] : []),
      ...changes.flatMap((x) => [...(one ? [] : [{ kind: 'heading', text: x.title }]), { kind: 'paragraph', text: x.summary }]),
      ...(closing ? [{ kind: 'paragraph', text: closing }] : []),
    ],
    cta: { label: 'Open the farm', href: `${(process.env.APP_ORIGIN ?? BASE).replace(/\/+$/, '')}/operations.html?farm=${farm_id}` },
    footerNote: 'You get these because alert emails are on for you. Turn them off on any farm page, under Alerts.',
  });
}

// A scheduled report is ready (farm/report-schedule.mjs).
// A report about a public reference farm opens with the same banner as its page.
export function farmReport({ title, report_id, farm_id, start, end, points, public_reference = null }) {
  const reference = publicReference(public_reference);
  const day = (x) => new Date(x).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const base = (process.env.APP_ORIGIN ?? BASE).replace(/\/+$/, '');
  // A report about the whole account describes things as they are now, not a period.
  const whole = !farm_id;
  const when = whole ? `As of ${day(end)}` : `${day(start)} to ${day(end)}`;
  return renderEmail({
    subject:   `${title}, ${day(end)}`,
    preheader: points[0] ?? when,
    eyebrow:   when,
    title, accent: BRAND.green,
    blocks: [
      ...(reference ? [{ kind: 'panel', text: reference.line }] : []),
      ...(points.length ? [{ kind: 'list', items: points }] : [{ kind: 'paragraph', text: 'Your report is ready.' }]),
    ],
    cta: { label: 'Read the report', href: `${base}/report.html?report=${report_id}` },
    footerNote: whole
      ? `You get this because someone on your team put you on this report's list. To change or stop it, open Reports: ${base}/operations.html?view=reports`
      : `You get this because someone on your team put you on this report's list. To change or stop it, open the farm: ${base}/operations.html?farm=${farm_id}`,
  });
}

export function accountClosed({ account, erase_on, by, reason, cancelled }) {
  const day = new Date(erase_on).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const base = (process.env.APP_ORIGIN ?? BASE).replace(/\/+$/, '');
  return renderEmail({
    subject:   `Your Report.Farm account ${account} is closed`,
    preheader: reason === 'lapsed' ? 'Everything in it is being erased now.' : `Everything in it will be erased on ${day}.`,
    eyebrow:   'Account closed',
    title:     `${account} is closed`, accent: BRAND.green,
    blocks: [
      { kind: 'paragraph', text: reason === 'lapsed'
        ? 'This account was closed because its plan ended 30 days ago and was not renewed. Nobody can sign in to it any more.'
        : `${by || 'An owner'} closed this account. Nobody can sign in to it any more.` },
      ...(cancelled ? [{ kind: 'paragraph', text: 'Its subscription is cancelled, so you will not be charged again. Time already paid for is not refunded.' }] : []),
      // A lapsed account is erased the day it closes (owner decision of 2026-12-28): it was
      // read-only for 30 days, with two emails saying so. An owner's close keeps 30 days.
      ...(reason === 'lapsed' ? [
        { kind: 'paragraph', text: `As our earlier emails said, its farms, readings, alerts and reports are erased for good today, ${day}. Copies in our backups are deleted within a further 35 days.` },
      ] : [
        { kind: 'paragraph', text: `Its farms, readings, alerts and reports are kept until ${day}, in case this was a mistake, and then erased for good. Copies in our backups are deleted within a further 35 days.` },
        { kind: 'paragraph', text: 'If you did not mean to close it, reply to this email before then and we will open it again.' },
      ]),
    ],
    cta: { label: 'Contact us', href: `${base}/contact.html` },
    footerNote: 'You get this because you are an owner of this account.',
  });
}

// -----------------------------------------------------------------------------
// Account lifecycle: trial, payment failure, lapse (platform/account-state.mjs).
// Sent to the account's owners, once per event. Dates arrive as ISO strings.
// -----------------------------------------------------------------------------
const longDay = (x) => new Date(x).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const appBase = () => (process.env.APP_ORIGIN ?? BASE).replace(/\/+$/, '');
const billingLink = () => ({ label: 'Choose a plan', href: `${appBase()}/operations.html?view=billing` });
const OWNER_NOTE = 'You get this because you are an owner of this account.';
const KEEPS = 'You can still sign in, see everything, open and share your reports, and export your data.';

export function accountTrialEnding({ account, ends_on }) {
  const day = longDay(ends_on);
  return renderEmail({
    subject:   `Your Report.Farm trial ends on ${day}`,
    preheader: 'Choose a plan to keep adding farms, running checks and making reports.',
    eyebrow:   'Trial ending',
    title:     `${account}: your trial ends on ${day}`, accent: BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: `Your free trial ends on ${day}. After that your account is read-only until you choose a plan.` },
      { kind: 'paragraph', text: `${KEEPS} Nothing new is added: no new farms or zones, no satellite checks, no new reports.` },
    ],
    cta: billingLink(), footerNote: OWNER_NOTE,
  });
}

export function accountTrialEnded({ account, ends_on }) {
  return renderEmail({
    subject:   'Your Report.Farm trial has ended',
    preheader: 'Your account is read-only until you choose a plan.',
    eyebrow:   'Trial ended',
    title:     `${account}: your trial has ended`, accent: BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: `Your free trial ended on ${longDay(ends_on)}, so your account is read-only.` },
      { kind: 'paragraph', text: `${KEEPS} Choose a plan to add farms and zones, run checks and make new reports again.` },
    ],
    cta: billingLink(), footerNote: OWNER_NOTE,
  });
}

export function accountPaymentFailed({ account, next_try }) {
  return renderEmail({
    subject:   'Your Report.Farm payment did not go through',
    preheader: 'Update your card to keep your plan.',
    eyebrow:   'Payment failed',
    title:     `${account}: your payment did not go through`, accent: BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: next_try
        ? `We could not take your last payment. We will try again on ${longDay(next_try)}.`
        : 'We could not take your last payment.' },
      { kind: 'paragraph', text: 'Everything keeps working while we try. If the payment still fails, your account becomes read-only, and 30 days after that it is closed and everything in it is erased.' },
      { kind: 'paragraph', text: 'To fix it, open Billing and choose Manage billing to update your card.' },
    ],
    cta: { label: 'Open billing', href: `${appBase()}/operations.html?view=billing` }, footerNote: OWNER_NOTE,
  });
}

export function accountLapsed({ account, close_on }) {
  const day = longDay(close_on);
  return renderEmail({
    subject:   `Your Report.Farm plan has ended; the account closes and is erased on ${day}`,
    preheader: 'Your account is read-only. Choose a plan to keep it.',
    eyebrow:   'Plan ended',
    title:     `${account}: your plan has ended`, accent: BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: `Your plan has ended, so your account is read-only. ${KEEPS}` },
      { kind: 'paragraph', text: `If you do not choose a plan, the account is closed on ${day}, and its farms, readings, alerts and reports are erased that same day. Download anything you want to keep before then.` },
    ],
    cta: billingLink(), footerNote: OWNER_NOTE,
  });
}

export function accountClosingSoon({ account, close_on }) {
  const day = longDay(close_on);
  return renderEmail({
    subject:   `Your Report.Farm account closes and is erased on ${day}`,
    preheader: 'Choose a plan to keep it, or download what you want to keep.',
    eyebrow:   'Closing soon',
    title:     `${account} closes on ${day}`, accent: BRAND.amber,
    blocks: [
      { kind: 'paragraph', text: `Your plan ended and the account has been read-only since. It will be closed on ${day}: nobody will be able to sign in, and everything in it is erased that same day.` },
      { kind: 'paragraph', text: 'Choose a plan before then to keep it. To keep your data without a plan, export it now.' },
    ],
    cta: billingLink(), footerNote: OWNER_NOTE,
  });
}
