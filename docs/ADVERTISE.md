# Getting advertisers for the News feed

The customer app carries **labelled sponsored slots inside the News feed only**
(`NEWS_ADS` in `app.js`, rendered by `renderNewsList`). Nothing is served by an
ad network: an advertiser buys a slot from the shop, the shop adds one entry,
and the card rotates between news stories. The second house slot in the app
("Advertise here") already invites enquiries on WhatsApp — this guide is how
to go and find the businesses behind those enquiries.

> Honest expectation-setting: this app's audience is small but unusually
> valuable — people in and around Cuttack checking the gold rate *today*,
> many of them about to buy. A local advertiser will pay more for 500 such
> visitors than a network pays for 50,000 random ones. Sell outcomes
> ("wedding customers", "enquiries on your WhatsApp"), not impressions.

## Who to approach first (in this order)

| Target | Why they fit | Best tab |
|---|---|---|
| Marriage halls, decorators, caterers, event photographers in Cuttack–Bhubaneswar | Gold-news readers are disproportionately wedding buyers | Gold |
| Saree / textile shops, blouse & tailoring, beauty parlours | Same wedding wallet, same customers | Gold |
| LIC agents, mutual-fund distributors, CA/loan contacts (your own referrals) | Readers of the stocks/rupee tabs are money-minded | Stocks, Rupee |
| Mobile/electronics shops, coaching institutes around CDA–Bidanasi | Local catchment, phone-first customers | All |
| Restaurants/cafés near Sector 6/7 market | Impulse/local footfall | All |

Avoid, at least at first: **another Cuttack jeweller**. A competitor's ad in
your own app sends your rate-checkers to their counter. If a jeweller from a
farther town (Berhampur, Sambalpur, Kolkata) wants Cuttack customers, that is
a seller's-market conversation — charge accordingly.

## Where the first three advertisers come from

1. **People you already trade with** — the saree shop whose customers you see
   at weddings, your photographer/decorator contacts, your CA, your LIC agent.
   A warm "I have something new, want the first slot?" beats cold outreach.
2. **A 20-minute walk in Sector 6/7 market and Bidanasi main road**, phone in
   hand showing the live News feed with an ad card in it. Seeing beats telling.
3. **Your own counter** — put a small "Today's gold rate — scan to check"
   standee/QR by the billing desk (the Admin QR price-tag tool can make the
   artwork) and ask happy customers who run businesses for referrals.
4. **Cross-promotion swaps** — the hall advertises your rate card on *their*
   WhatsApp Status; you run their slot for a month. Both sides gain audience.

## Suggested pricing (owner decides — start here)

Only three paid slots exist at a time. Scarcity is the pricing power; do not
sell a fourth slot just to be nice — add it only when the feed rotation and
traffic justify it.

| Package | Suggested price | Notes |
|---|---|---|
| 15-day trial | ₹999 | First advertiser in a category; converts to monthly |
| Monthly | ₹1,999 | Rotates with the house slots; first in the rotation order |
| 3 months | ₹4,999 | Paid in advance; best-seller framing |
| Category-exclusive (e.g. only wedding hall) | ₹2,999/month | No same-category competitor in the other paid slots |

Frame it against local alternatives: a flex banner nobody photographs, or a
boosted Instagram post seen by strangers in another state. Your slot is seen
by named-intent locals, daily, inside a trusted app they installed.

## The pitch

**30-second version (in person):**

> "Our jewellery app gives the live gold rate every day, and people open the
> News section daily to read market headlines. We have started three sponsored
> slots inside that News feed — labelled clearly as ads, never on the rate
> page. Your shop would be seen by exactly the people planning purchases this
> week. First slot is a 15-day trial for nine ninety-nine; enquiries come
> straight to your WhatsApp. Shall I show you how it looks?"

**WhatsApp first message (copy-paste; replace the brackets):**

```text
Namaskar [Name] ji, Satyanarayan Jewellers (Sector 7, CDA) nua-kichhi
katha — ama app re loka pratidin gold rate dekhu-chhanti, au News section
re market khabar padhuchhanti. Ama News feed re 3-ti sponsored slot
khali achhi — apananka business ra na/header, photo au apananka
WhatsApp number sahita dekha-jiba, loka directly apananku WhatsApp
karibe. 15 dina trial ₹999. Apananka business pain kemiti heba,
dekhai deli? — Satyanarayan Jewellers
```

**Follow-up (2–3 days later, if no reply):**

```text
Bhaina, sei ad slot katha — pratham slot pain 7 dina free trial diyi-paribi,
fruit dekhile pachhe continue karibe. Design apananku kariba darkar nahin,
ama kebala apananka shop na au offer ta lekhiba. Chaliba ki?
```

**If they say "proof of traffic?":** offer the trial, and show the only proof
that matters — the house "Advertise here" slot already collects enquiries on
the shop WhatsApp, and every merchant slot's CTA lands on the *advertiser's*
WhatsApp, so enquiries are visible to them directly. Never invent visitor
numbers; the app deliberately keeps analytics on-device.

## What to collect from an advertiser

- Business name exactly as it should appear
- One-line offer (English and/or Odia; e.g. "Wedding bookings open for
  Magha season — hall + decoration in one place")
- Photo/logo on WhatsApp (the shop side hosts it; slots accept an https image)
- Their WhatsApp number (CTA destination) or website link
- Preferred tab: All / Gold / Silver / Stocks / Rupee
- Start date and duration paid for

House rules worth stating upfront: clearly labelled as an ad, no
"guaranteed returns" or price promises, no misleading discounts, shop may
remove a slot that hurts customer trust, and renewal is monthly/advance.
Direct competitor jewellers in Cuttack are not accepted.

## Prospect tracker

| # | Business | Category | Contact (WhatsApp) | Asked on | Reply | Trial/Paid from | Amount |
|---|---|---|---|---|---|---|---|
| 1 |  |  |  |  |  |  |  |
| 2 |  |  |  |  |  |  |  |
| 3 |  |  |  |  |  |  |  |
| 4 |  |  |  |  |  |  |  |
| 5 |  |  |  |  |  |  |  |
| 6 |  |  |  |  |  |  |  |
| 7 |  |  |  |  |  |  |  |
| 8 |  |  |  |  |  |  |  |
| 9 |  |  |  |  |  |  |  |
| 10 |  |  |  |  |  |  |  |

## Why not Google AdSense (for now)

AdSense would need a publisher account, site approval, external ad scripts
that break the app's `script-src 'self'` CSP, third-party cookies/trackers
against the published privacy promise, and consent handling. Earnings are
per-thousand-views and tiny at a local app's scale — one ₹1,999/month local
slot is worth far more than months of network pennies. Revisit only if the
audience grows to lakhs of monthly news readers, as a separate deliberate
change with its own privacy/legal update.

## After a slot sells

Tell the developer/Arena: *"Add an ad slot: [business, offer line, photo,
WhatsApp number, tab, duration]."* The entry goes first in the rotation
order, the card appears after the 4th news story onward, and a screenshot of
the live feed is the advertiser's monthly proof.
