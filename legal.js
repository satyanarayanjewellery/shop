// Fills the shop contact lines on legal.html from the shared profile (shop-config.js).
// A classic script of its own, so legal.html can keep script-src 'self' without 'unsafe-inline'.
(function () {
  'use strict';
  var shop = window.SJShop;
  if (!shop) return;
  var profile = shop.profile;
  var shopLine = document.getElementById('legal-shop-line');
  if (shopLine) shopLine.textContent = profile.name + ' \u00b7 ' + profile.address.locality + ', ' + profile.address.region + ' \u00b7 GSTIN ' + profile.gstin;
  var addressLine = document.getElementById('legal-contact-line');
  if (addressLine) addressLine.textContent = shop.addressLines().join(', ');
  var links = document.getElementById('legal-contact-links');
  if (links) {
    links.textContent = '';
    var items = [];
    var addSafeLink = function (href, label, external, allowedPrefix) {
      var cleanHref = String(href || '').trim();
      var cleanLabel = String(label || '').trim();
      if (!cleanHref || !cleanLabel || cleanHref.indexOf(allowedPrefix) !== 0) return;
      var a = document.createElement('a');
      a.setAttribute('href', cleanHref);
      if (external) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
      a.textContent = cleanLabel;
      items.push(a);
    };
    addSafeLink(shop.telHref(), profile.phone, false, 'tel:');
    addSafeLink(shop.mailtoHref('Grievance \u2014 Satyanarayan Jewellers'), profile.email, false, 'mailto:');
    if (shop.whatsappNumber()) {
      addSafeLink(shop.whatsappHref('Hello Satyanarayan Jewellers, I have a question about your policy.'), 'WhatsApp enquiry', true, 'https://');
    }
    addSafeLink(shop.mapsHref(), 'Directions', true, 'https://');
    for (var i = 0; i < items.length; i += 1) {
      if (i > 0) links.appendChild(document.createTextNode(' \u00b7 '));
      links.appendChild(items[i]);
    }
  }
})();
