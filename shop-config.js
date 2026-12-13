/* ===========================================================================
   SATYANARAYAN JEWELLERS — SHOP PROFILE (single editable source of truth)
   ===========================================================================
   This is the ONLY file you need to edit to change the shop's contact details.
   Both apps load it before their own scripts:
     - index.html        (customer price desk)   <script src="shop-config.js">
     - admin/index.html  (admin desk)            <script src="../shop-config.js">

   Everything marked TODO is intentionally blank so the site never shows a
   wrong phone number. Fill a field in and it appears everywhere automatically
   (contact card, WhatsApp enquiry buttons, structured data, legal page and the
   Admin "Shop Profile" completeness check).

   Values must stay inside this file: no network calls, no secrets. Never put a
   GitHub token or API key here — this file is published to the public site.
   =========================================================================== */
(function () {
  'use strict';

  var SHOP_PROFILE = {
    name: 'Satyanarayan Jewellers',
    legalName: 'Satyanarayan Jewellers',
    gstin: '21AFNPP7926E1ZC',
    tagline: 'Live gold & silver price desk · Cuttack, Odisha',

    /* --- Contact ------------------------------------------------------ */
    // WhatsApp enquiry number (10-digit Indian mobile).
    whatsapp: '9583201185',
    // Display/callable showroom number.
    phone: '+91 95832 01185',
    // TODO: enquiry mailbox, e.g. 'care@satyanarayanjewellers.in'.
    email: '',

    /* --- Showroom location ------------------------------------------- */
    address: {
      // Sector 7, Markat Nagar (CDA) — the CDA/Bidanasi side of Cuttack.
      street: 'Plot D37, Sector 7, Markat Nagar (CDA)',
      locality: 'Cuttack',
      region: 'Odisha',
      // Markat Nagar Sector 7 delivers under the Bidanasi (753014) PIN.
      postalCode: '753014',
      country: 'IN'
    },
    // Optional map pin. Leave null to fall back to a Google Maps search link.
    geo: null,
    mapsQuery: 'Satyanarayan Jewellers, Plot D37, Sector 7, Markat Nagar, Cuttack 753014',

    /* --- Opening hours (India Standard Time) ------------------------- */
    // 0 = Sunday … 6 = Saturday. `null` means the showroom is closed that day.
    // TODO: confirm the showroom timings with the owner before launch.
    hours: [
      { open: '11:00', close: '18:00' }, // Sunday
      { open: '10:30', close: '20:30' }, // Monday
      { open: '10:30', close: '20:30' }, // Tuesday
      { open: '10:30', close: '20:30' }, // Wednesday
      { open: '10:30', close: '20:30' }, // Thursday
      { open: '10:30', close: '20:30' }, // Friday
      { open: '10:30', close: '20:30' }  // Saturday
    ],
    // Optional closures as ISO dates ('2027-01-26'); shown as "Closed today".
    holidayClosures: [],

    /* --- Storefront behaviour ---------------------------------------- */
    languages: ['en', 'or', 'hi'],
    defaultLanguage: 'en',
    // Local-only analytics: counters and the error ring buffer never leave the device.
    analytics: { enabled: true },
    // Optional external endpoint for aggregate vitals. Blank = stay fully local.
    analyticsEndpoint: '',
    social: {
      whatsappChannel: 'https://whatsapp.com/channel/0029Vb9XXVnKgsNmtesNKy1A'
    },
    legal: { privacy: 'legal.html#privacy', terms: 'legal.html#terms', returns: 'legal.html#returns' }
  };

  var IST_OFFSET_MINUTES = 330; // Asia/Kolkata is UTC+05:30, no DST.

  function digits(value) {
    return String(value == null ? '' : value).replace(/\D/g, '');
  }

  // wa.me needs a full country code; Indian numbers are normalised to 91XXXXXXXXXX.
  function whatsappNumber() {
    var raw = digits(SHOP_PROFILE.whatsapp);
    if (!raw) return '';
    if (raw.length === 10) return '91' + raw;
    if (raw.length === 11 && raw.charAt(0) === '0') return '91' + raw.slice(1);
    if (raw.length === 12 && raw.indexOf('91') === 0) return raw;
    return raw.length >= 11 ? raw : '';
  }

  function whatsappHref(text) {
    var number = whatsappNumber();
    var message = text ? '?text=' + encodeURIComponent(text) : '';
    // With no number configured, wa.me still opens WhatsApp with the draft message
    // so the enquiry is never lost — it just asks the visitor to pick a chat.
    return 'https://wa.me/' + number + message;
  }

  function telHref() {
    var raw = digits(SHOP_PROFILE.phone).replace(/^0+/, '');
    if (!raw) return '';
    var withCountry = raw.length === 10 ? '91' + raw : raw;
    return 'tel:+' + withCountry;
  }

  function mailtoHref(subject) {
    var email = String(SHOP_PROFILE.email == null ? '' : SHOP_PROFILE.email).trim();
    if (!email || !/^[^\s@<>?"'#\x00-\x1f\x7f]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) return '';
    var query = subject ? '?subject=' + encodeURIComponent(subject) : '';
    return 'mailto:' + email + query;
  }

  function mapsHref() {
    var geo = SHOP_PROFILE.geo;
    if (geo && Number.isFinite(Number(geo.lat)) && Number.isFinite(Number(geo.lng))) {
      return 'https://www.google.com/maps/search/?api=1&query=' + Number(geo.lat) + ',' + Number(geo.lng);
    }
    var query = SHOP_PROFILE.mapsQuery || [SHOP_PROFILE.name, SHOP_PROFILE.address.locality].filter(Boolean).join(' ');
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query);
  }

  function addressLines() {
    var a = SHOP_PROFILE.address || {};
    var cityLine = [a.locality, a.region].filter(Boolean).join(', ');
    var withPin = [cityLine, a.postalCode].filter(Boolean).join(' - ');
    return [SHOP_PROFILE.name, a.street, withPin, a.country === 'IN' ? 'India' : a.country].filter(Boolean);
  }

  // IST wall clock for a given instant, independent of the visitor's own timezone.
  function istNow(date) {
    var now = date instanceof Date ? date : new Date();
    var istEpoch = new Date(now.getTime() + IST_OFFSET_MINUTES * 60000);
    return {
      day: istEpoch.getUTCDay(),
      minutes: istEpoch.getUTCHours() * 60 + istEpoch.getUTCMinutes(),
      isoDate: istEpoch.toISOString().slice(0, 10),
      date: istEpoch
    };
  }

  function toMinutes(hhmm) {
    var parts = String(hhmm || '').split(':');
    var h = Number(parts[0]);
    var m = Number(parts[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  function hoursFor(dayIndex) {
    var hours = Array.isArray(SHOP_PROFILE.hours) ? SHOP_PROFILE.hours : [];
    return hours[dayIndex] || null;
  }

  function isClosedForHoliday(dateOrStamp) {
    var stamp = typeof dateOrStamp === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrStamp)
      ? dateOrStamp
      : istNow(dateOrStamp instanceof Date ? dateOrStamp : new Date()).isoDate;
    return (SHOP_PROFILE.holidayClosures || []).indexOf(stamp) !== -1;
  }

  function openState(date) {
    var now = istNow(date);
    var today = hoursFor(now.day);
    if (isClosedForHoliday(now.isoDate)) return { open: false, reason: 'holiday', today: today };
    if (!today) return { open: false, reason: 'closed', today: null };
    var open = toMinutes(today.open);
    var close = toMinutes(today.close);
    if (open == null || close == null) return { open: false, reason: 'closed', today: null };
    var isOpen = now.minutes >= open && now.minutes < close;
    return { open: isOpen, reason: isOpen ? 'open' : 'outside', today: today, minutes: now.minutes };
  }

  // Fields the owner still has to supply — surfaced in the Admin profile card.
  function missingFields() {
    var missing = [];
    if (!whatsappNumber()) missing.push('whatsapp');
    if (!SHOP_PROFILE.phone) missing.push('phone');
    if (!SHOP_PROFILE.email) missing.push('email');
    if (!SHOP_PROFILE.address.street) missing.push('street');
    if (!SHOP_PROFILE.address.postalCode) missing.push('postalCode');
    if (!SHOP_PROFILE.geo) missing.push('geo');
    return missing;
  }

  var api = {
    profile: SHOP_PROFILE,
    digits: digits,
    whatsappNumber: whatsappNumber,
    whatsappHref: whatsappHref,
    telHref: telHref,
    mailtoHref: mailtoHref,
    mapsHref: mapsHref,
    addressLines: addressLines,
    istNow: istNow,
    hoursFor: hoursFor,
    openState: openState,
    missingFields: missingFields,
    isConfigured: function () { return missingFields().length === 0; }
  };

  // Exposed for the two apps and for unit tests (vm).
  if (typeof globalThis !== 'undefined') globalThis.SJShop = api;
  if (typeof window !== 'undefined') window.SJShop = api;
})();
