(function () {
  // The gallery loads once the guest has signed the guestbook (js/wedding-guestbook.js),
  // and refilters whenever they save a new entry. Photos flagged "hasher" show only to
  // guests whose entry says they're a hasher. If the guestbook script didn't load, the
  // gallery shows only the photos that aren't flagged.
  var guestbook = window.WeddingGuestbook;
  if (guestbook) guestbook.ready(start);
  else start();

  function isHasher() {
    var entry = guestbook && guestbook.entry();
    return !!entry && entry.type === 'hasher';
  }

  function start() {
    // Photos arrive in "shuffle" order (SHA1 of path) from tools/build-wedding-gallery.mjs.
    // Each has `taken`: camera-local capture time "YYYY-MM-DDTHH:MM:SS", or null.
    var photos = window.WEDDING_PHOTOS || [];
    var base = '../assets/wedding/';
    var gallery = document.getElementById('gallery');
    var toggle = document.getElementById('order-toggle');
    var empty = document.getElementById('gallery-empty');
    var STORAGE_KEY = 'wedding-gallery-order';
    var currentOrder = 'shuffle';

    // Build every thumbnail once; switching order or filter just re-appends the same
    // elements. Each thumbnail gets its src the first time it's shown, so photos a
    // guest can't see are never downloaded.
    var links = photos.map(function (photo) {
      var link = document.createElement('a');
      link.href = base + photo.full;
      link.target = '_blank'; // fallback if the lightbox fails: open the full image
      link.setAttribute('data-pswp-width', photo.width);
      link.setAttribute('data-pswp-height', photo.height);

      var img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';

      link.appendChild(img);
      return link;
    });

    var orders = {
      shuffle: photos.map(function (_, i) { return i; }),
      // Oldest first; same-second ties keep shuffle order; undated photos go last.
      chrono: photos
        .map(function (p, i) { return { i: i, t: p.taken }; })
        .sort(function (a, b) {
          if (a.t === b.t) return a.i - b.i;
          if (!a.t) return 1;
          if (!b.t) return -1;
          return a.t < b.t ? -1 : 1;
        })
        .map(function (x) { return x.i; })
    };

    function visible(index) {
      return !photos[index].hasher || isHasher();
    }

    function render(order) {
      currentOrder = order;
      var shown = orders[order].filter(visible);
      var frag = document.createDocumentFragment();
      shown.forEach(function (index, position) {
        var link = links[index];
        var img = link.firstChild;
        if (!img.getAttribute('src')) img.src = base + photos[index].thumb;
        img.alt = 'Wedding photo ' + (position + 1) + ' of ' + shown.length;
        frag.appendChild(link);
      });
      // Replaces the gallery's contents: hidden photos drop out, the rest move into order.
      gallery.replaceChildren(frag);
      empty.hidden = shown.length > 0;

      // Only offer the toggle if the photos on show have capture times to sort by.
      toggle.hidden = !shown.some(function (index) { return photos[index].taken; });
      toggle.querySelectorAll('button').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-order') === order));
      });
    }

    function savedOrder() {
      var fromUrl = new URLSearchParams(location.search).get('order');
      if (orders[fromUrl]) return fromUrl;
      try {
        var stored = localStorage.getItem(STORAGE_KEY);
        if (orders[stored]) return stored;
      } catch (e) { /* storage blocked: fall through */ }
      return 'shuffle';
    }

    toggle.addEventListener('click', function (event) {
      var button = event.target.closest('button[data-order]');
      if (!button) return;
      var order = button.getAttribute('data-order');
      render(order);
      try { localStorage.setItem(STORAGE_KEY, order); } catch (e) { /* ignore */ }
      // Keep the URL shareable without adding history entries.
      try {
        var url = new URL(location.href);
        url.searchParams.set('order', order);
        history.replaceState(null, '', url);
      } catch (e) { /* some browsers block this on file:// pages */ }
    });

    render(photos.some(function (p) { return p.taken; }) ? savedOrder() : 'shuffle');

    // A saved guestbook change (for example, to or from "hasher") refilters the gallery.
    if (guestbook) guestbook.onChange(function () { render(currentOrder); });

    // Click/tap a thumbnail for a full-screen viewer with zoom and swipe.
    // PhotoSwipe reads the gallery's children when opened, so it follows the current
    // order and filter.
    var lightbox = new PhotoSwipeLightbox({
      gallery: '#gallery',
      children: 'a',
      pswpModule: PhotoSwipe,
      bgOpacity: 0.92,
      loop: true
    });
    lightbox.init();
  }
})();
