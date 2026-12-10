# Connecting Waller's Outlook mailbox

Waller's email runs on Microsoft 365. Once one mailbox is connected, the app sends approved outreach from it, reads
replies every hour, sorts them, and drafts answers that a person sends with one tap. Until it's connected, the **Send**
button opens each email in the user's own mail app instead.

This takes about 15 minutes and needs someone with admin rights in Waller's Microsoft 365 (Global Administrator or
Application Administrator, because of the "Grant admin consent" step).

## Which mailbox

Use a normal mailbox that can sign in: a person's own (for example the person running outreach) or a dedicated
licensed user like `leads@wallercorporation.com`. A Microsoft 365 *shared* mailbox can't sign in by itself, so it won't
work here. Replies come back to whichever mailbox sends.

## 1. Register the app in Microsoft Entra

1. Go to **entra.microsoft.com** → **Applications** → **App registrations** → **New registration**.
2. Name: `Waller Leads`.
3. Supported account types: **Accounts in this organizational directory only (single tenant)**.
4. Redirect URI: platform **Web**, address `https://waller-leads.<your-subdomain>.workers.dev/api/microsoft/callback`
   (the app's address from Cloudflare, with `/api/microsoft/callback` on the end).
5. **Register**.

## 2. Give it permission to send and read mail

1. In the new app: **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**.
2. Tick: `Mail.Send`, `Mail.ReadWrite`, `User.Read`, `offline_access`, `openid`, `email`, `profile`.
3. **Add permissions**, then **Grant admin consent for Waller Corporation** → **Yes**.

These are *delegated* permissions: the app can only act as the one mailbox that signs in, never the whole company.

## 3. Make a client secret

1. **Certificates & secrets** → **Client secrets** → **New client secret**. Description `Waller Leads`, expiry 24 months.
2. Copy the **Value** right away (it's shown once).
3. Put a reminder on the calendar a few weeks before it expires: a new secret has to go into Cloudflare then.

## 4. Put three values in Cloudflare

Cloudflare → Workers & Pages → **waller-leads** → **Settings** → **Variables and Secrets**:

| Name | Type | Value |
|---|---|---|
| `MS_CLIENT_ID` | Secret | the app's **Application (client) ID** (Overview page) |
| `MS_CLIENT_SECRET` | Secret | the secret **Value** from step 3 |
| `MS_TENANT` | Text | the **Directory (tenant) ID** (Overview page) |

## 5. Connect

The app's owner opens **How it works** → **Waller's mailbox (Outlook)** → **Connect Outlook**, and signs in as the
mailbox from step 0. The page then says "Connected" with the address.

## How sending works after that

- Every first email and follow-up still waits for a tap on the **Outreach** page.
- Two weeks after the first email goes out, the owner can turn on **Send approved emails and follow-ups without a tap**.
  Even then it only sends on weekdays, 8 to 5 Eastern, and at most 10 an hour.
- A follow-up only goes out if nobody has answered. Any reply from a real person stops it.
- Replies are sorted (interested, not now, pointed to someone else, not interested, out of office, bounced). Answers
  to real people always wait for a person to read and send them.
- **Disconnect Outlook** (How it works) stops everything at once. Removing the app in Entra does the same from
  Microsoft's side.

## Proofpoint

Waller's mail passes through Proofpoint Essentials on the way in. Replies reach the mailbox after Proofpoint, so
nothing changes there. If replies to outreach ever stop showing up, check Proofpoint's quarantine first.
