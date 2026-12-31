// Home and landing page: shows up to three of the newest approved customer
// reviews (4 or 5 stars) from across the coffees. The section stays hidden
// until at least one real, approved review exists.
(function () {
  "use strict";
  var SLUGS = ["range-line-roast", "full-power-dark", "brazil", "guatemala", "ethiopia", "stillwater-decaf"];
  var section = document.getElementById("reviews-strip");
  var list = document.getElementById("reviews-strip-list");
  if (!section || !list) return;
  function esc(t) { return String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  Promise.all(SLUGS.map(function (slug) {
    return fetch("/.netlify/functions/get-reviews?slug=" + encodeURIComponent(slug))
      .then(function (r) { return r.ok ? r.json() : { reviews: [] }; })
      .catch(function () { return { reviews: [] }; });
  })).then(function (results) {
    var all = [];
    results.forEach(function (r) { (r.reviews || []).forEach(function (v) { if (v.rating >= 4) all.push(v); }); });
    if (!all.length) return;
    all.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
    list.innerHTML = all.slice(0, 3).map(function (v) {
      return '<div class="review-card"><div class="review-stars">' + "★".repeat(v.rating) + "☆".repeat(5 - v.rating) +
        '</div><p class="review-text">' + esc(v.body) + '</p><span class="review-author">— ' + esc(v.author) + "</span></div>";
    }).join("");
    section.hidden = false;
  });
})();
