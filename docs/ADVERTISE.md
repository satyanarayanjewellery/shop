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

## Other ways to earn without selling slots yourself

Ranked for a single-city jewellery app. None of these is built yet except the
direct slots above — treat this section as the menu to choose from.

### 1. Sponsor the daily rate-card image (best fit after direct slots)

The app already generates a shareable rates image that customers forward on
WhatsApp Status and into family groups. A local business pays to be printed
on it — *"Today's rates presented by _____ · Sector 6, CDA"* — so every
forward carries their name far beyond your own customer list. Suggested
₹2,999–5,999/month for the single presenting sponsor (illustrative; festival
months command more). Needs one small build (a sponsor config entry drawn at
the foot of the canvas in `shareRatesImage`); empty config = today's image,
unchanged. Sell this to the same wedding/saree/local list as the news slots.

### 2. Automatic ad networks (AdSense and friends) — slow money, real costs

- **Google AdSense** is the only automatic network realistically open today:
  create an account, add `satyanarayanjewellery.github.io/shop`, pass review,
  then serve ads (news feed only, to keep the trust promise). Costs: external
  ad scripts break the shipped `script-src 'self'` CSP, third-party cookies
  need consent handling and a privacy/legal-page rewrite, and finance-content
  ad policies restrict some ad categories. Note `ads.txt` normally sits at a
  domain root, while this site is a project sub-path — another small friction.
- **Journey by Mediavine** now requires ~5,000 sessions/month from the US,
  UK, Canada, Australia, Germany, France or the Netherlands — Indian traffic
  does not count toward that minimum, so a Cuttack audience cannot qualify.
- **Ezoic** asks new sites for ~250,000 monthly active users. Also closed.
- Low-quality pop-under/social-bar networks accept anyone and pay accordingly;
  on a finance/trust app they cost more in reputation than they earn. Skip.

Earnings maths (illustrative): `revenue = monthly news pageviews ÷ 1,000 ×
page RPM`. Published India finance RPM estimates vary widely (roughly
₹40–₹830 per 1,000 pageviews depending on source, season and placement), so
plan conservatively at ~₹100–300: 10,000 news views ≈ ₹1,000–3,000/month,
50,000 ≈ ₹5,000–15,000/month. One local slot at ₹1,999/month beats the first
two rows with a single phone call — which is why networks are the *last*
step, taken only if news traffic grows by an order of magnitude.

### 3. Affiliate and referral commissions (no ads shown at all)

- **Gold-loan partner:** introduce customers who need a loan against gold
  to an NBFC branch you trust and negotiate a per-disbursement referral fee
  directly — zero build (a WhatsApp introduction), usually the fattest payout
  per lead. Keep it to partners whose rates/service you would vouch for.
- **Marketplace affiliate:** silver pooja articles, wedding gifts and similar
  goods you do *not* sell, via Amazon Associates etc. Small tickets, small
  commissions; disclosure ("we may earn a commission") is required. Avoid
  promoting gold coins on Amazon while selling your own.
- **Demat/insurance referrals:** only through official partner programmes and
  with no return promises or personalised advice — investment advice is a
  regulated activity, a referral link is not advice if worded carefully.

### 4. White-label the price desk to other jewellers (biggest long-term prize)

The codebase is built for this: shop identity, phone, hours and town all live
in one file (`shop-config.js`). Sell another Odisha jeweller the same desk
under their name — setup fee plus a monthly update/support fee (suggested
₹4,999 setup + ₹999/month to start, illustrative). This is services income,
not ads; the licence is Apache-2.0 (commercial use allowed — keep their brand
separate from Satyanarayan Jewellers').

| Route | Effort | Money speed | Fit today |
|---|---|---|---|
| Direct local news slots (§ above) | Phone calls | Fastest | ✅ Built |
| Rate-card presenting sponsor | Calls + small build | Fast | High — shares carry it |
| Gold-loan referral | One partner conversation | Fast per lead | Zero build |
| White-label to jewellers | Sales + support | Medium, compounding | High long-term |
| AdSense auto-ads | Build + approval + consent | Slow, small | Poor until traffic ×10 |

## After a slot sells

Tell the developer/Arena: *"Add an ad slot: [business, offer line, photo,
WhatsApp number, tab, duration]."* The entry goes first in the rotation
order, the card appears after the 4th news story onward, and a screenshot of
the live feed is the advertiser's monthly proof.
