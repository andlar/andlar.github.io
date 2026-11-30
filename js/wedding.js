(function () {
  // Photos arrive in "shuffle" order (SHA1 of path) from tools/build-wedding-gallery.mjs.
  // Each has `taken`: camera-local capture time "YYYY-MM-DDTHH:MM:SS", or null.
  var photos = window.WEDDING_PHOTOS || [];
  var base = '../assets/wedding/';
  var gallery = document.getElementById('gallery');
  var toggle = document.getElementById('order-toggle');
  var STORAGE_KEY = 'wedding-gallery-order';

  if (photos.length === 0) {
    document.getElementById('gallery-empty').hidden = false;
    return;
  }

  // Build every thumbnail once; switching order just re-appends the same elements.
  var links = photos.map(function (photo) {
    var link = document.createElement('a');
    link.href = base + photo.full;
    link.target = '_blank'; // fallback if the lightbox fails: open the full image
    link.setAttribute('data-pswp-width', photo.width);
    link.setAttribute('data-pswp-height', photo.height);

    var img = document.createElement('img');
    img.src = base + photo.thumb;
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

  function render(order) {
    var frag = document.createDocumentFragment();
    orders[order].forEach(function (index, position) {
      var link = links[index];
      link.firstChild.alt = 'Wedding photo ' + (position + 1) + ' of ' + photos.length;
      frag.appendChild(link);
    });
    gallery.appendChild(frag); // moves existing nodes into the new order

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

  // Only offer the toggle if there are capture times to sort by.
  toggle.hidden = !photos.some(function (p) { return p.taken; });
  render(toggle.hidden ? 'shuffle' : savedOrder());

  // Click/tap a thumbnail for a full-screen viewer with zoom and swipe.
  // PhotoSwipe reads the gallery's children when opened, so it follows the current order.
  var lightbox = new PhotoSwipeLightbox({
    gallery: '#gallery',
    children: 'a',
    pswpModule: PhotoSwipe,
    bgOpacity: 0.92,
    loop: true
  });
  lightbox.init();
})();
