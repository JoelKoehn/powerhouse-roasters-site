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

## Turn-on checklist (what still needs an ID)

1. GA4: create a property + web stream for powerhouseroasters.com, put the `G-` id in
   `CFG.GA4_ID` (top of tracking.js). Mark `purchase` and `generate_lead` as key events.
2. Clarity (free heatmaps): new project, put the id in `CFG.CLARITY_ID`.
3. Netlify env vars (Site settings > Environment variables):
   - `META_CAPI_TOKEN` (Events Manager > dataset > Settings > Conversions API)
   - `GA4_MEASUREMENT_ID` and `GA4_API_SECRET` (GA4 > Data streams > Measurement Protocol)
   - optional `META_TEST_EVENT_CODE` while testing, then delete it
4. Forms -> portal: Netlify > Forms > Form notifications > add "Outgoing webhook" for
   each of: contact, wholesale-inquiry, email-signup, pointing at the portal
   lead-webhook URL for the Powerhouse org.
5. Search Console: already verified; also add the site to Bing Webmaster Tools.
6. Email popup: `ENABLED` is false in popup.js. Before turning it on, confirm the
   Stripe promotion code POWERHOUSE10 exists, and set the MAILCHIMP_* env vars.
