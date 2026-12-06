// Powerhouse Roasters -- one tracking layer for the whole site.
//
// Replaces meta-pixel.js. Loaded on every public page (not the ops dashboard).
// Everything here is safe to ship before the IDs exist: each tool only turns on
// when its ID below is filled in, and any failure is swallowed so tracking can
// never break browsing, the cart, or checkout.
//
//   GA4        -> pageviews, product views, cart, checkout, purchases, leads, clicks
//   Meta Pixel -> same funnel for Facebook/Instagram ads (Purchase carries value)
//   Clarity    -> free heatmaps + session recordings
//   Attribution-> remembers where every visitor came from (first + last touch) and
//                 attaches it to forms (-> portal leads) and Stripe orders.
//
// Server side (netlify/functions/stripe-webhook.js) re-sends Purchase to Meta's
// Conversions API and GA4's Measurement Protocol so ad-blockers and Safari can't
// hide a sale. Both sides use the same event id so nothing is double counted.
(function () {
  'use strict';

  var CFG = {
    GA4_ID: 'G-3Y5HYNPKCD',             // GA4 property "Powerhouse Roasters Website" (created Dec 6 2026)
    META_PIXEL_ID: '2154409848483174',  // "Powerhouse Roasters Website" dataset
    CLARITY_ID: ''                      // e.g. 'abcd1234ef'    (clarity.microsoft.com)
  };

  var PRODUCTS = {
    '/rangeline': 'Range Line Roast',
    '/fullpowerdark': 'Full Power Dark',
    '/brazil': 'Brazil',
    '/guatemala': 'Guatemala',
    '/ethiopia': 'Ethiopia',
    '/stillwaterdecaf': 'Stillwater Decaf'
  };
  var PRICE = 19; // dollars; matches PRODUCT_PRICE_CENTS in create-checkout.js

  function safe(fn) { try { return fn(); } catch (e) { /* never break the page */ } }
  function lsGet(k) { return safe(function () { return localStorage.getItem(k); }); }
  function lsSet(k, v) { safe(function () { localStorage.setItem(k, v); }); }
  function cookie(name) {
    var m = document.cookie.match('(?:^|; )' + name.replace(/[.$?*|{}()\[\]\\\/+^]/g, '\\$&') + '=([^;]*)');
    return m ? decodeURIComponent(m[1]) : '';
  }
  function slugPath() { return location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/'; }

  // ---------------------------------------------------------------- tools --

  if (CFG.GA4_ID) {
    var gs = document.createElement('script');
    gs.async = true;
    gs.src = 'https://www.googletagmanager.com/gtag/js?id=' + CFG.GA4_ID;
    document.head.appendChild(gs);
  }
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
  if (CFG.GA4_ID) {
    gtag('js', new Date());
    gtag('config', CFG.GA4_ID);
  }

  !function (f, b, e, v, n, t, s) { if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); }; if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = []; t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s); }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', CFG.META_PIXEL_ID);
  fbq('track', 'PageView');

  if (CFG.CLARITY_ID) {
    (function (c, l, a, r, i, t, y) { c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); }; t = l.createElement(r); t.async = 1; t.src = 'https://www.clarity.ms/tag/' + i; y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y); })(window, document, 'clarity', 'script', CFG.CLARITY_ID);
  }

  // ----------------------------------------------------------- attribution --

  var PAID_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'msclkid', 'ttclid'];
  var NINETY_DAYS = 90 * 24 * 3600 * 1000;

  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function mediumFor(host) {
    if (/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|brave|baidu|yandex)\./.test(host)) return 'organic';
    if (/(facebook|instagram|fb\.com|t\.co|twitter|x\.com|pinterest|tiktok|youtube|linkedin|reddit)/.test(host)) return 'social';
    return 'referral';
  }

  function readTouch() {
    var q = new URLSearchParams(location.search);
    var t = { landing: location.pathname + location.search, ts: Date.now() };
    var tagged = false;
    PAID_KEYS.forEach(function (k) { var v = q.get(k); if (v) { t[k] = v.slice(0, 200); tagged = true; } });
    var refHost = hostOf(document.referrer);
    var ownHost = location.hostname.replace(/^www\./, '');
    var external = refHost && refHost !== ownHost;
    if (!tagged && external) { t.utm_source = refHost; t.utm_medium = mediumFor(refHost); tagged = true; }
    t._real = tagged;
    return t;
  }

  var touch = safe(readTouch) || { landing: location.pathname, ts: Date.now() };
  var first = safe(function () { return JSON.parse(lsGet('ph_ft') || 'null'); });
  var last = safe(function () { return JSON.parse(lsGet('ph_lt') || 'null'); });
  var now = Date.now();
  if (!first || now - first.ts > NINETY_DAYS) {
    first = touch.utm_source || touch.gclid || touch.fbclid ? touch : Object.assign({}, touch, { utm_source: '(direct)', utm_medium: '(none)' });
    lsSet('ph_ft', JSON.stringify(first));
  }
  if (touch._real || !last || now - last.ts > NINETY_DAYS) {
    last = touch._real ? touch : (last && now - last.ts <= NINETY_DAYS ? last : Object.assign({}, touch, { utm_source: '(direct)', utm_medium: '(none)' }));
    lsSet('ph_lt', JSON.stringify(last));
  }

  function gaClientId() {
    var m = cookie('_ga').split('.');
    return m.length >= 4 ? m[2] + '.' + m[3] : '';
  }
  function fbc() {
    var c = cookie('_fbc');
    if (c) return c;
    var id = (last && last.fbclid) || (first && first.fbclid);
    return id ? 'fb.1.' + (last ? last.ts : now) + '.' + id : '';
  }

  // Compact, Stripe-metadata-safe description of where this visitor came from.
  function attribution() {
    var o = {
      ft_source: first && first.utm_source, ft_medium: first && first.utm_medium, ft_campaign: first && first.utm_campaign,
      lt_source: last && last.utm_source, lt_medium: last && last.utm_medium, lt_campaign: last && last.utm_campaign, lt_content: last && last.utm_content,
      gclid: (last && last.gclid) || (first && first.gclid),
      fbclid: (last && last.fbclid) || (first && first.fbclid),
      landing: (first && first.landing) || '',
      fbp: cookie('_fbp'), fbc: fbc(), ga_cid: gaClientId()
    };
    Object.keys(o).forEach(function (k) { if (!o[k]) delete o[k]; else o[k] = String(o[k]).slice(0, 200); });
    return o;
  }

  // The portal reads the ad tag off the form page's address (see attribution.ts
  // in the portal: utm_* + kss_lp on the "referrer"). Rebuild that here.
  function portalReferrer() {
    var u = new URL(location.origin + location.pathname);
    var src = last || first || {};
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'].forEach(function (k) { if (src[k]) u.searchParams.set(k, src[k]); });
    var lp = (first && first.landing || src.landing || '').split('?')[0];
    if (lp) u.searchParams.set('kss_lp', lp);
    return u.toString();
  }

  // ----------------------------------------------------------- event helper --

  function ga(name, params) { safe(function () { if (CFG.GA4_ID) gtag('event', name, params || {}); }); }
  function fb(name, params, opts) { safe(function () { if (window.fbq) fbq('track', name, params || {}, opts || undefined); }); }
  function fbCustom(name, params) { safe(function () { if (window.fbq) fbq('trackCustom', name, params || {}); }); }
  function item(name, qty, price) { return { item_id: String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-'), item_name: name, price: price || PRICE, quantity: qty || 1 }; }

  var T = window.phTrack = {
    attribution: attribution,

    addToCart: function (name, qty, grind) {
      qty = qty || 1;
      ga('add_to_cart', { currency: 'USD', value: PRICE * qty, items: [Object.assign(item(name, qty), { item_variant: grind || 'whole-bean' })] });
      fb('AddToCart', { content_name: name, content_ids: [item(name).item_id], content_type: 'product', value: PRICE * qty, currency: 'USD' });
    },

    beginCheckout: function (cart) {
      cart = cart || [];
      var value = cart.reduce(function (s, i) { return s + PRICE * (i.quantity || 1); }, 0);
      var items = cart.map(function (i) { return Object.assign(item(i.name, i.quantity), { item_variant: i.grind }); });
      ga('begin_checkout', { currency: 'USD', value: value, items: items });
      fb('InitiateCheckout', { value: value, currency: 'USD', num_items: cart.reduce(function (s, i) { return s + (i.quantity || 1); }, 0), content_ids: items.map(function (i) { return i.item_id; }), content_type: 'product' });
    },

    beginSubscription: function (name, frequency, grind) {
      ga('begin_checkout', { currency: 'USD', value: 16, items: [Object.assign(item(name, 1, 16), { item_variant: grind, item_category: 'subscription:' + frequency })] });
      fb('InitiateCheckout', { value: 16, currency: 'USD', content_name: name, content_category: 'subscription', content_type: 'product' });
      ga('subscribe_click', { item_name: name, frequency: frequency });
    },

    lead: function (formName, extra) {
      extra = extra || {};
      ga('generate_lead', Object.assign({ form_name: formName }, extra));
      fb('Lead', { content_name: formName, content_category: extra.lead_type || formName });
    },

    event: function (name, params) { ga(name, params); fbCustom(name, params); }
  };

  // -------------------------------------------------- page-level events --

  function onReady(fn) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else fn(); }

  onReady(function () {
    var path = slugPath();

    // Product page view.
    if (PRODUCTS[path]) {
      ga('view_item', { currency: 'USD', value: PRICE, items: [item(PRODUCTS[path])] });
      fb('ViewContent', { content_name: PRODUCTS[path], content_ids: [item(PRODUCTS[path]).item_id], content_type: 'product', value: PRICE, currency: 'USD' });
    }

    // Cart page view.
    if (path === '/cart') {
      var cart = safe(function () { return JSON.parse(lsGet('powerhouse_cart') || '[]'); }) || [];
      if (cart.length) ga('view_cart', { currency: 'USD', value: cart.reduce(function (s, i) { return s + PRICE * (i.quantity || 1); }, 0), items: cart.map(function (i) { return item(i.name, i.quantity); }) });
    }

    // Wholesale page is the key B2B step.
    if (path === '/wholesale') {
      ga('view_wholesale', {});
      fbCustom('ViewWholesale', {});
    }

    // Order confirmation (one-time or subscription).
    var sid = new URLSearchParams(location.search).get('session_id');
    if (sid && (path === '/thank-you' || path === '/cart')) reportPurchase(sid);
    else if (path === '/thank-you') fb('Purchase', {}); // old behaviour if someone lands here without an id

    scrollDepth();
  });

  function reportPurchase(sid) {
    var key = 'ph_purchase_' + sid;
    if (lsGet(key)) return; // already counted (page refresh)
    fetch('/.netlify/functions/order-summary?session_id=' + encodeURIComponent(sid))
      .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
      .then(function (o) {
        lsSet(key, '1');
        var eventId = 'purchase_' + sid; // same id the server uses -> Meta dedupes
        ga('purchase', { transaction_id: sid, value: o.value, currency: (o.currency || 'usd').toUpperCase(), shipping: o.shipping || 0, tax: o.tax || 0, items: o.items || [] });
        fb('Purchase', {
          value: o.value, currency: (o.currency || 'usd').toUpperCase(),
          content_type: 'product', content_ids: (o.items || []).map(function (i) { return i.item_id; }),
          num_items: (o.items || []).reduce(function (s, i) { return s + (i.quantity || 1); }, 0)
        }, { eventID: eventId });
        if (o.mode === 'subscription') { ga('subscription_started', { value: o.value }); fbCustom('SubscriptionStarted', { value: o.value, currency: 'USD' }); }
      })
      .catch(function () { fb('Purchase', {}, { eventID: 'purchase_' + sid }); });
  }

  // ------------------------------------------------------------- clicks --

  document.addEventListener('click', function (e) {
    safe(function () {
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      var href = a.getAttribute('href') || '';
      var text = (a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      if (href.indexOf('tel:') === 0) { ga('phone_click', { link_url: href, link_text: text, page: slugPath() }); fb('Contact', { content_name: 'phone' }); }
      else if (href.indexOf('sms:') === 0) { ga('text_click', { link_url: href, page: slugPath() }); fb('Contact', { content_name: 'sms' }); }
      else if (href.indexOf('mailto:') === 0) { ga('email_click', { link_url: href.split('?')[0], page: slugPath() }); fb('Contact', { content_name: 'email' }); }
      else if (/(^|\/)wholesale(\.html)?(#|$)/.test(href) || /^#(inquiry-form|contact)$/.test(href)) ga('cta_click', { cta: 'wholesale_or_contact', link_text: text, link_url: href, page: slugPath() });
      else if (/^#coffees$/.test(href) || /our-story/.test(href)) ga('cta_click', { cta: href, link_text: text, page: slugPath() });
    });
  }, true);

  function scrollDepth() {
    var marks = [25, 50, 75, 100], sent = {};
    window.addEventListener('scroll', function () {
      var h = document.documentElement;
      var pct = Math.round(((h.scrollTop || document.body.scrollTop) + window.innerHeight) / h.scrollHeight * 100);
      marks.forEach(function (m) { if (pct >= m && !sent[m]) { sent[m] = 1; ga('scroll_depth', { percent: m, page: slugPath() }); } });
    }, { passive: true });
  }

  // -------------------------------------------------------------- forms --
  // Every Netlify form on the site (contact, wholesale, email signup) is sent in
  // the background so we can (1) count it as a lead and (2) attach where the
  // visitor came from. If anything goes wrong the browser's normal submit runs
  // instead, so a lead is never lost.

  var MESSAGES = {
    wholesale: 'Thanks. We got your inquiry and will reply within one business day.',
    contact: 'Thanks. We got your message and will reply within 24 hours.',
    email_signup: 'You are on the list. Watch your inbox.'
  };
  // Netlify form names are "wholesale-inquiry", "contact", "email-signup".
  function leadKind(name) { return /wholesale/i.test(name) ? 'wholesale' : /signup|email|news/i.test(name) ? 'email_signup' : 'contact'; }

  function hidden(form, name, value) {
    if (!value) return;
    var i = form.querySelector('input[name="' + name + '"]');
    if (!i) { i = document.createElement('input'); i.type = 'hidden'; i.name = name; form.appendChild(i); }
    i.value = value;
  }

  function decorate(form) {
    var a = attribution();
    var src = last || {};
    hidden(form, 'referrer', portalReferrer());
    hidden(form, 'page_source', location.pathname);
    hidden(form, 'first_source', [a.ft_source, a.ft_medium].filter(Boolean).join(' / '));
    hidden(form, 'last_source', [a.lt_source, a.lt_medium].filter(Boolean).join(' / '));
    hidden(form, 'utm_campaign', src.utm_campaign);
    hidden(form, 'landing_page', first && first.landing);
  }

  function bindForm(form) {
    if (form.__phBound) return;
    form.__phBound = true;
    form.addEventListener('submit', function (e) {
      if (!window.fetch || !window.URLSearchParams) return; // old browser: native submit
      if (form.__phBusy) { e.preventDefault(); return; }
      var name = (form.querySelector('input[name="form-name"]') || {}).value || form.getAttribute('name') || 'form';
      decorate(form);
      e.preventDefault();
      form.__phBusy = true;
      var btn = form.querySelector('button[type="submit"],input[type="submit"]');
      var label = btn && btn.textContent;
      if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
      var body = new URLSearchParams(new FormData(form)).toString();
      fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
        .then(function (r) { if (!r.ok) throw new Error('bad status'); })
        .then(function () {
          var extra = { lead_type: leadKind(name) };
          var bt = form.querySelector('[name="business-type"]'); if (bt) extra.business_type = bt.value;
          var mv = form.querySelector('[name="monthly-volume"]'); if (mv) extra.monthly_volume = mv.value;
          T.lead(name, extra);
          var note = document.createElement('p');
          note.className = 'form-success';
          note.setAttribute('role', 'status');
          note.style.cssText = 'padding:1rem 1.1rem;border-radius:12px;background:rgba(0,0,0,0.05);font-weight:600;';
          note.textContent = MESSAGES[leadKind(name)] || 'Thanks. We got it.';
          form.style.display = 'none';
          form.parentNode.insertBefore(note, form.nextSibling);
          safe(function () { form.reset(); });
        })
        .catch(function () {
          form.__phBusy = false;
          if (btn) { btn.disabled = false; btn.textContent = label; }
          form.submit(); // fall back to Netlify's normal submit; lead still arrives
        });
    });
  }

  onReady(function () {
    var forms = document.querySelectorAll('form[data-netlify="true"], form[data-netlify]');
    for (var i = 0; i < forms.length; i++) { decorate(forms[i]); bindForm(forms[i]); }
    // Forms injected later (the email popup) call phTrack.bindForm themselves.
    T.bindForm = bindForm;
    T.decorate = decorate;
  });
})();
