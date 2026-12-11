# The morning text (Twilio)

On weekdays around 6:45 a.m. Eastern, the app texts Mr. Waller and whoever else is listed a short line with what's on
Today, plus a link. If there's nothing to do, it sends nothing.

Example:

> Waller Leads today: 2 new leads: Mountainview Elementary School safe school entrance... ($7.2M school) + 1 more. 1 call to make.
> https://waller-leads.example.workers.dev/

## This is the only text the app sends

The morning text goes to Waller's own staff, who asked for it. The app never texts a prospect. When an outreach plan
calls for a text (right after a call nobody picked up), the app writes it and opens the person's own Messages app, and
they send it from their own phone. That's on purpose: US carriers and the federal texting law (the TCPA) expect the
receiver's OK before a business texts them automatically, and this Twilio registration below is for staff reminders only.
Don't point Twilio at prospects without a lawyer's say-so and a new carrier registration for that use.

## What Waller sets up once (about 30 minutes, then a wait for approval)

US phone carriers only deliver business texts from numbers that are registered with them. This is called A2P 10DLC.
Because Waller Corporation has a federal tax ID (EIN), it registers as a **Low-Volume Standard** brand.

1. **Make a Twilio account** for Waller at twilio.com, with a company card on file.
2. **Buy one local phone number** (a 724 or 412 number is fine). About $1 to $2 a month.
3. **Register the brand and campaign:** Twilio Console → Messaging → Regulatory Compliance → A2P 10DLC.
   - Brand type: **Low-Volume Standard**, using Waller Corporation's legal name, EIN and address.
   - Campaign use case: **Account notifications** (or "Low volume mixed").
   - Description to paste: *"A daily reminder text to Waller Corporation's own staff listing the sales follow-ups waiting
     for them in the company's internal lead app. Recipients are employees who asked to get it. No marketing."*
   - Sample message: copy the example above.
   - How people opt in: *"Staff add their own number in the app's settings page."*
   - Twilio's fees at the time of writing: $4 once for the brand, $15 once for campaign vetting, then $1.50 to $10 a month
     for the campaign. Approval usually takes a few days.
4. **Attach the number to the campaign** once it's approved (Twilio walks you through this).

## Connect it to the app

In Cloudflare: Workers & Pages → `waller-leads` → Settings → Variables and Secrets. Add these three as **Secrets**:

| Name | Where to find it |
|---|---|
| `TWILIO_ACCOUNT_SID` | Twilio Console home page ("Account SID", starts with AC) |
| `TWILIO_AUTH_TOKEN` | Twilio Console home page ("Auth Token") |
| `TWILIO_FROM` | The number you bought, written like `+17245550100` |

Then in the app: **Settings and help** (top right; it says "Help" on a phone) → **Morning text** → type the phone numbers → **Save** →
**Send a test text now**.

## Good to know

- Anyone who replies STOP stops getting texts. Twilio handles that automatically.
- A day's text costs about a cent per person.
- If texts stop arriving, the most common cause is the campaign registration lapsing or being rejected. Check
  Twilio Console → Messaging → Regulatory Compliance.
