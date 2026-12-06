# Powerhouse Roasters: tracking setup

Built Dec 5 2026. One browser file (`tracking.js`) plus server pieces. Everything
is inert until its ID is filled in, and nothing here can break browsing or checkout.

## What is tracked

| Where | Event (GA4 / Meta) |
|---|---|
| Every page | page_view / PageView |
| Product pages | view_item / ViewContent |
| Add to cart | add_to_cart / AddToCart (value) |
| Cart page | view_cart |
| Checkout button, subscribe button | begin_checkout / InitiateCheckout |
| Thank-you page (one-time + subscription) | purchase / Purchase with the real total (from `order-summary` function), de-duplicated per order |
| Contact form, wholesale form, email signup | generate_lead / Lead (lead_type = contact, wholesale, email_signup) |
| tel:, sms:, mailto: clicks | phone_click, text_click, email_click / Contact |
| Wholesale/contact/story button clicks | cta_click |
| Scroll | scroll_depth 25/50/75/100 |
| Wholesale page view | view_wholesale |

Server side (Stripe webhook): Purchase is re-sent to Meta Conversions API and GA4
Measurement Protocol with the same event id, so ad-blockers/Safari can't hide a sale
and nothing is counted twice.

## Attribution

`tracking.js` remembers first touch and last touch (utm_*, gclid, fbclid, referrer,
landing page) for 90 days. It is attached to:
- every form submission (hidden fields) -> reaches the portal's lead-webhook, which
  reads `referrer` + `kss_lp` to match a Meta campaign. No tag = organic or direct.
- every Stripe order (session metadata: ft_*, lt_*, fbp, fbc, ga_cid) -> visible in the
  Stripe dashboard and used for server-side reporting.

Organic visitors with no tags are labelled by referrer: google.com / organic,
facebook.com / social, otherwise referral; none = (direct) / (none).

## UTM rules (use these on every link you control)

`?utm_source=<where>&utm_medium=<type>&utm_campaign=<name>`
- Instagram bio: `utm_source=instagram&utm_medium=social&utm_campaign=bio`
- Facebook post: `utm_source=facebook&utm_medium=social&utm_campaign=<post name>`
- Email: `utm_source=mailchimp&utm_medium=email&utm_campaign=<send name>`
- Google Business Profile: `utm_source=google&utm_medium=organic&utm_campaign=gbp`
- Café sample-kit card / QR code: `utm_source=sample-kit&utm_medium=print&utm_campaign=<café name>`
- Email signature: `utm_source=email-signature&utm_medium=email&utm_campaign=signature`

## Current setup (Dec 6 2026)

- GA4: account "Powerhouse Roasters" (418768998), property 567545260, stream 16488739295, Measurement ID G-3Y5HYNPKCD (in tracking.js).
  In GA4 Admin > Events, mark `purchase` and `generate_lead` as key events.
- Meta: pixel/dataset 2154409848483174 (in tracking.js); Conversions API token is Netlify env META_CAPI_TOKEN.
- Netlify env: GA4_MEASUREMENT_ID, GA4_API_SECRET, META_CAPI_TOKEN (all set; secrets are write-only in the UI).
- Clarity: project z7n1fk5enx is loaded by the Netlify snippet "KSS Clarity". Keep CFG.CLARITY_ID empty in tracking.js or it loads twice.
- Forms (contact, wholesale-inquiry, email-signup) -> Netlify outgoing webhook -> portal lead-webhook (site-wide hook, already present).

## Still open

1. Email popup: `ENABLED` is false in popup.js. Confirm Stripe promotion code POWERHOUSE10 exists and set MAILCHIMP_* env vars, then flip it on.
2. Test with one real order: check GA4 Realtime/DebugView, Meta Events Manager > Test events (add META_TEST_EVENT_CODE temporarily), and the Stripe order metadata (ft_*/lt_*).
3. Bing Webmaster Tools.
