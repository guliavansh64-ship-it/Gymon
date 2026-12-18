# Notification services (SMS, WhatsApp, email)

GymOn has its own notification system for account, contact and subscription messages. It is
independent of Web Push (the rest-timer and workout reminders in
[Self-hosting §7](SELF_HOSTING.md#7-notifications)): different storage, different settings, and it
only sends transactional messages.

Everything is configured in the Admin portal, **Admin → Notifications → Notification Services**. No
provider key, token or password is ever put in `.env`, in the frontend bundle or in the APK. Keys
are sealed with AES-256-GCM using the instance's `DATA_DIR/secret` and stored at
`DATA_DIR/notifications/config.json` with mode `0600`. The admin API returns only
`hasApiKey` and a masked value, never the key itself.

A fresh instance sends nothing. Every provider starts disabled and every event/channel pair starts
off, including the OTP used to verify a mobile number. Nothing goes out until an admin turns the
provider on and enables the event.

## What lives where

| Path | What it holds |
|---|---|
| `DATA_DIR/notifications/config.json` | Providers (enabled, sealed key, SIM slot, priority, session, sender), the event/channel matrix, templates |
| `DATA_DIR/notifications/deliveries.json` | Queue, delivery rows and the dedupe keys, capped (3000 rows, 1500 jobs, 8000 keys) |
| `db.json` → `users[].contacts` | Verified email and phone, and the hashed OTP challenge |
| `db.json` → `users[].notificationPreferences` | Per-channel transactional consent and the marketing flag |

Two loops run inside the API process: the queue drains every 5 s and the subscription scheduler
ticks every 60 s. Both are `setInterval` and do not survive a restart, but the queue is on disk, so
a restart resumes it.

## Channels

### SMS: SMS Gateway Official

An Android phone with a physical SIM acts as the gateway. The API is
`https://api.smsgatewayoffical.online`, authenticated with `X-API-Key`.

1. Install the provider's Android app on a spare phone, grant SMS permission, pick the SIM, and
   disable battery optimisation for it. The phone must stay powered, on mobile service and on the
   internet.
2. Create an API key in the provider's dashboard.
3. In GymOn: **Notification Services → SMS Gateway Official**, paste the key, choose the default
   SIM slot (0 or 1) and priority, save.
4. **Test connection / usage** returns the device state, daily counter and battery. **Send test
   SMS** goes only to the admin test number saved on that card.
5. Enable the events you want in **Templates & Channels**.

Limits worth knowing:

- Sending needs the gateway phone online. When it is asleep or offline the provider answers `503`
  and GymOn retries twice with the provider's backoff, then records the row as failed.
- Bulk SMS in India needs DLT registration of the sender ID and templates with the operator. That
  is a carrier requirement outside GymOn; personal or low volume use is unaffected.
- Only the provider's `DELIVERED` receipt is stored as delivered. `PENDING` stays accepted or
  pending. Delivery can be checked later with the request ID on the same card.

### WhatsApp: SendDesk

The adapter uses `https://senddesk.toolsnetwork.online/api`, `X-API-Key`, and covers sessions,
QR pairing, number checks, text, media, polls and the wallet. GymOn admins can configure it, pair a
session and enable event channels from the admin portal. SendDesk documents a Baileys/WhatsApp Web
transport rather than Meta's official WhatsApp Business Platform. The admin UI identifies this;
use an account you control, obtain recipient consent and follow applicable WhatsApp and messaging
rules. A successful SendDesk API response may mean pending/accepted; GymOn does not label it
delivered without a documented delivery receipt.

Wallet reads and the recharge flow stay available: ₹0.10 per message, ₹10 low balance threshold,
₹100 minimum recharge (confirmed against the live pricing endpoint). This wallet is messaging
credit and is unrelated to GymOn customer subscriptions.

### Email: IndiaMail

Not integrated, deliberately. Re-checked on 2026-12-13, `indiamail.toolsnetwork.online` serves a
certificate whose subject does not match the hostname, an unverified TLS handshake ends with an
unexpected EOF, and plain HTTP returns an empty reply, so its developer documentation cannot be
read. No base URL, authentication header, endpoint, body, HTML support, error code or delivery
guarantee is guessed, and the admin card cannot save a key.

Consequences while this stands: no welcome email, no email receipts, no expiry email, and no email
verification. A profile can still verify a mobile number by SMS OTP. Adding SMTP (Brevo, Resend,
Postmark, SES and others all speak it) or a documented REST provider means one adapter behind the
same `send({ to, text })` interface plus an admin card; nothing else in the system changes.

## Events and templates

Events follow the subscription lifecycle: `user.registered`, `trial.activated`,
`trial.ending_3_days`, `trial.ending_1_day`, `trial.expired`, `subscription.purchased`,
`subscription.ending_3_days`, `subscription.ending_1_day`, `subscription.expired`,
`subscription.renewed`, `payment.succeeded`, `payment.failed`, and the two contact OTPs.

Templates are plain text per event and channel, edited in **Templates & Channels**, with a preview
and a test send to the saved admin recipient. Allowed variables are validated before saving:
`{{user_name}}`, `{{user_email}}`, `{{user_phone}}`, `{{plan_name}}`, `{{plan_price}}`,
`{{expiry_date}}`, `{{remaining_days}}`, `{{renewal_link}}`, `{{transaction_id}}`. An unknown
variable or an unterminated `{{` is rejected.

`subscription.purchased`, `payment.succeeded`, `payment.failed` and `subscription.renewed` have
templates and switches but no producer yet, because no payment gateway is configured. Trial
activation, the day 3 and day 1 reminders, expiry, and both contact OTPs do fire.

## Subscription and plan administration

The admin **Subscriptions & Trial** section can edit trial length, plan names and durations,
base/promotional prices in minor currency units, descriptions, enabled/visible flags and trial
availability. Promotional prices must not exceed the base price, and any stored price requires a
three-letter currency code. The customer view reads enabled, visible plan data from the backend.
Paid checkout remains disabled until GymOn selects and configures a payment gateway.

The seven-day trial is activated server-side after the account has both verified email and phone
contacts, when trials are enabled and the account has not already used one. The existing manual
trial endpoint remains backend-enforced for eligible users. Trial expiry is determined by server
timestamps and the server scheduler; clients do not control expiry.

Subscription reminder controls let an administrator enable the 3-day and 1-day notices and one
follow-up after expiry, with a 1–90 day delay (3 days by default). The scheduler deduplicates each
reminder and keeps the schedule in the existing notification configuration file.

The **Announcements** admin tab queues a notice for one or more selected users and one or more
channels, either immediately or up to 90 days ahead. Each queued delivery still requires an enabled
channel rule, configured provider, verified destination and recipient channel preference. Marking
the message promotional additionally requires marketing consent. Scheduled jobs persist across API
restarts. Bulk requests are bounded to 500 selected accounts per submission.

## Consent and opt-outs

Consent is per channel, stored on the profile (`Settings → Contacts & notifications`). Message
sends require consent for that channel. Account and security messages, including the OTP, are
essential and are never suppressed by the marketing opt-out; the marketing flag exists for future
promotional templates, of which there are none today.

## Delivery log

**Delivery History** lists user, event, channel, recipient, provider message id, request time,
status, error and retry count, filterable by channel, status, user and date range. Message bodies
and OTPs are never stored. A send interrupted by a restart is recorded as `unknown` rather than
guessed, because the provider contracts document no idempotency key.

## Duplicate protection and retries

An event is deduplicated by `${eventKey}:${userId}` (for example
`subscription:sub_ab12:ending:3`), and each channel adds its own key. A queued job is stored on
disk before the request goes out. Retries happen only for an explicit `429` or the SMS
device-offline `503`, twice at most, using the provider's `Retry-After` clamped to 1 s - 1 h. A
timeout, a network error or any other status is terminal and logged.

An event that matches no channel (channel disabled, provider off, consent withdrawn, contact
missing) is not marked as seen, so it can still be delivered once the admin enables the channel.

## Testing without messaging real users

Use only the admin test recipient on each card: **Test connection** proves the credentials, **Send
test SMS** and **Send test email** (when email exists) and the per-template test button send to
that saved number or address. Nothing in the admin UI can message an ordinary user.

The source tests cover the provider request contracts, the OTP lifecycle, dedupe, retry ceilings,
template validation and the subscription scheduler: `cd api && npm test`, files
`api/test/notifications-*.test.js`.
