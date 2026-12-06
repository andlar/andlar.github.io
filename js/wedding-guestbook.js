(function () {
  // Guestbook overlay for the wedding photo page. A first-time visitor signs it before the
  // gallery loads. The entry is saved in this browser's localStorage and, once SYNC_URL is
  // set, sent to the Google Sheet behind tools/guestbook-apps-script.gs. js/wedding.js waits
  // for WeddingGuestbook.ready() before building the gallery, and uses onChange() to
  // refilter it when the guest saves a new entry.

  // Web app URL from deploying tools/guestbook-apps-script.gs (ends in /exec).
  // Leave empty to keep entries in the browser only.
  var SYNC_URL = 'https://script.google.com/macros/s/AKfycbxk_PymbobKVsgR1enDgU9g3GtvJXAtcYfq7LrwOAWN96FpH2G2_xIJhq17gDn_HXuA/exec';

  var STORAGE_KEY = 'wedding-guestbook';
  var TYPES = ['family', 'friend', 'hasher'];

  var dialog = document.getElementById('guestbook');
  var form = document.getElementById('guestbook-form');
  var closeButton = document.getElementById('guestbook-close');
  var submitButton = form.querySelector('.guestbook-submit');
  var reopenLink = document.getElementById('guestbook-reopen');
  var waiting = [];
  var listeners = [];
  var signed = false;
  // The entry in effect for this visit. If storage is blocked it still holds this
  // visit's answers, so the gallery filters by them until the guest leaves.
  var current = null;

  // 32 random hex characters: the entry's ID in the Sheet, which other people can't guess.
  function newId() {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
  }

  // Saved entry: { id, type, name, note, signedAt, updatedAt, syncedAt }. signedAt is the
  // first signing; updatedAt the latest save; syncedAt the updatedAt the Sheet confirmed.
  function loadEntry() {
    try {
      var entry = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) return null;
      // Entries saved before syncing existed have no ID or update time yet.
      if (!entry.id || !entry.updatedAt) {
        entry.id = entry.id || newId();
        entry.updatedAt = entry.updatedAt || entry.signedAt || new Date().toISOString();
        entry.signedAt = entry.signedAt || entry.updatedAt;
        storeEntry(entry);
      }
      return entry;
    } catch (e) { /* storage blocked or bad data: treat as not signed */ }
    return null;
  }

  function storeEntry(entry) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    } catch (e) { /* storage blocked: the guest gets in, and signs again next visit */ }
  }

  // The one place entries are saved: in this browser, then to the Sheet.
  function saveEntry(entry) {
    storeEntry(entry);
    sendEntry(entry);
  }

  // Sends the entry to the Sheet unless it has already confirmed this version. Failures
  // are silent: the entry stays unconfirmed and goes again on the next visit.
  function sendEntry(entry) {
    if (!SYNC_URL || !window.fetch || entry.syncedAt === entry.updatedAt) return;
    var body = JSON.stringify({
      id: entry.id,
      type: entry.type,
      name: entry.name,
      note: entry.note,
      signedAt: entry.signedAt,
      updatedAt: entry.updatedAt,
      website: form.elements.website.value // trap field: only bots fill it in
    });
    // text/plain avoids a CORS preflight, which Apps Script web apps can't answer.
    fetch(SYNC_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body })
      .then(function (response) { return response.json(); })
      .then(function (result) {
        // Only mark it sent if the guest hasn't saved a newer version meanwhile.
        if (result && result.ok && current && current.id === entry.id &&
            current.updatedAt === entry.updatedAt) {
          current.syncedAt = entry.updatedAt;
          storeEntry(current);
        }
      })
      .catch(function () { /* offline or Google unavailable: retry next visit */ });
  }

  function fillForm(entry) {
    var type = entry && TYPES.indexOf(entry.type) >= 0 ? entry.type : 'family';
    form.elements.type.value = type;
    form.elements.name.value = entry ? entry.name : '';
    form.elements.note.value = entry && entry.note ? entry.note : '';
  }

  function open() {
    fillForm(current);
    // A guest who has already signed may close without changes.
    closeButton.hidden = !signed;
    submitButton.textContent = signed ? 'Save changes' : 'Sign & see the photos';
    document.body.classList.add('guestbook-open');
    dialog.showModal();
    form.elements.name.focus();
  }

  function finish() {
    signed = true;
    var callbacks = waiting;
    waiting = [];
    callbacks.forEach(function (callback) { callback(); });
  }

  form.elements.name.addEventListener('input', function () {
    this.setCustomValidity('');
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var nameInput = form.elements.name;
    var name = nameInput.value.trim();
    if (!name) {
      nameInput.value = '';
      nameInput.setCustomValidity('Please write your name.');
      nameInput.reportValidity();
      return;
    }
    var type = form.elements.type.value;
    var now = new Date().toISOString();
    current = {
      id: current ? current.id : newId(),
      type: TYPES.indexOf(type) >= 0 ? type : 'family',
      name: name.slice(0, 80),
      note: form.elements.note.value.trim().slice(0, 1000),
      signedAt: current ? current.signedAt : now,
      updatedAt: now,
      syncedAt: current ? current.syncedAt : null
    };
    saveEntry(current);
    dialog.close('signed');
  });

  closeButton.addEventListener('click', function () {
    dialog.close();
  });

  // Escape only works once the guest has signed.
  dialog.addEventListener('cancel', function (event) {
    if (!signed) event.preventDefault();
  });

  dialog.addEventListener('close', function () {
    // Some browsers let a repeated Escape close a modal anyway: put it back until signed.
    if (!signed && dialog.returnValue !== 'signed') {
      dialog.showModal();
      return;
    }
    var saved = dialog.returnValue === 'signed';
    dialog.returnValue = '';
    document.body.classList.remove('guestbook-open');
    if (!signed) finish();
    else if (saved) listeners.forEach(function (callback) { callback(current); });
  });

  reopenLink.addEventListener('click', function (event) {
    event.preventDefault();
    open();
  });

  window.WeddingGuestbook = {
    // Runs the callback once the guest has signed (straight away for returning guests).
    ready: function (callback) {
      if (signed) callback();
      else waiting.push(callback);
    },
    // Runs the callback with the new entry each time a signed guest saves changes.
    onChange: function (callback) {
      listeners.push(callback);
    },
    // The entry in effect for this visit, or null before the guest signs.
    entry: function () {
      return current;
    }
  };

  current = loadEntry();
  if (current) {
    signed = true;
    sendEntry(current); // retries an entry the Sheet hasn't confirmed yet
  } else {
    open();
  }
})();
