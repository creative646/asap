/* ASAP sync: sends every printed proposal version and every printed invoice
 * to the ASAP server, and lets the invoice load an approved proposal version.
 * Included with one <script src="asap-sync.js"></script> line at the end of
 * proposal.html and invoice.html. Does not change how the pages look on paper:
 * everything it adds sits in the toolbar, which is hidden in print.
 */
(function () {
  'use strict';

  // Address of the "ASAP Quotes" Apps Script web app (Deploy -> Web app URL, ends with /exec).
  var SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzCdP1w2-8GrKAM2Q622VR1JkQpg3klafj6d8gn3ajfHBKH6BLp8t3MVj-Uqn3C5C3kqg/exec';
  // ?mock=1 sends to the local mock server (solution/quote-sync/mock_server.py) instead of the real sheet.
  var MOCK = /[?&]mock=1(&|$)/.test(window.location.search);
  // Opened from this computer (localhost) = test environment: TEST sheet, TEST folders, TEST Master Index.
  // Stage 1 (30.11): versions, approval, AN numbers, PDFs and saved invoices work the same in live;
  // ClickUp card suggestions work in both (live: cards in intake, quote/pricing, aproved/deposit).
  var TEST = !MOCK && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
  var ENDPOINT = window.ASAP_SYNC_URL || (MOCK ? '/exec' : SCRIPT_URL + (TEST ? '?env=test' : ''));
  function url(params) { return ENDPOINT + (ENDPOINT.indexOf('?') < 0 ? '?' : '&') + params; }
  var PDF_LIB = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
  var META_KEY = MOCK ? 'asap_mock_quote_meta' : 'asap_quote_meta';
  var QUEUE_KEY = MOCK ? 'asap_mock_sync_queue' : 'asap_sync_queue';
  var page = document.getElementById('items-body') ? 'invoice' : 'proposal';

  // ---------- storage helpers (never throw) ----------
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }

  // ---------- toast ----------
  function toast(text, isError) {
    var t = document.getElementById('asap-sync-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'asap-sync-toast';
      t.style.cssText = 'position:fixed;bottom:56px;right:20px;padding:10px 18px;border-radius:10px;' +
        'font-size:12px;font-family:Inter,sans-serif;color:#fff;z-index:1000;transition:opacity .3s;pointer-events:none';
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.style.background = isError ? '#B42318' : '#1A1A2E';
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.style.opacity = '0'; }, isError ? 5000 : 2500);
  }

  // ---------- sending with an offline queue ----------
  // text/plain keeps the request "simple", so the browser sends no CORS preflight.
  function post(payload, big) {
    if (!ENDPOINT) return Promise.reject(new Error('ASAP server address is not set'));
    return fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload),
      keepalive: !big               // keepalive bodies are capped at 64 KB, a PDF is bigger
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
  }

  function flushQueue() {
    var queue = load(QUEUE_KEY, []);
    if (!queue.length) return Promise.resolve();
    var item = queue[0];
    return post(item).then(function (r) { return r.json(); }).then(function (reply) {
      if (!reply.ok) {
        var error = new Error(reply.error || 'Save failed');
        if (item.type === 'invoice') {
          store(QUEUE_KEY, load(QUEUE_KEY, []).filter(function (q) { return q.sent_id !== item.sent_id; }));
          error.permanent = true;
        }
        throw error;
      }
      var rest = load(QUEUE_KEY, []).filter(function (q) { return q.sent_id !== item.sent_id; });
      store(QUEUE_KEY, rest);
      return flushQueue();
    }).catch(function (error) { if (error.permanent) throw error; /* still offline, keep the queue */ });
  }

  function send(payload, okText) {
    payload.sent_id = payload.sent_id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    var queue = load(QUEUE_KEY, []);
    queue.push(payload);
    store(QUEUE_KEY, queue);
    return flushQueue().then(function () {
      var left = load(QUEUE_KEY, []).some(function (q) { return q.sent_id === payload.sent_id; });
      if (left) toast('Not sent: no connection to ASAP server. Will retry on next open.', true);
      else toast(okText);
      return !left;
    });
  }

  // ---------- PDF of the page to Drive ----------
  var libPromise = null;
  function loadPdfLib() {
    if (window.html2pdf) return Promise.resolve();
    if (!libPromise) libPromise = new Promise(function (res, rej) {
      var sc = document.createElement('script');
      sc.src = PDF_LIB; sc.onload = res; sc.onerror = function () { libPromise = null; rej(new Error('PDF library did not load')); };
      document.head.appendChild(sc);
    });
    return libPromise;
  }
  function sendPdf(meta) {
    var el = document.querySelector('.page') || document.body;
    if (!document.getElementById('asap-pdf-css')) {                 // same things the page hides in print
      var css = document.createElement('style');
      css.id = 'asap-pdf-css';
      css.textContent = 'body.asap-pdf .add-btn,body.asap-pdf .delbtn,body.asap-pdf .settings,' +
        'body.asap-pdf #csv-tip,body.asap-pdf .cp-tier-select{display:none!important}';
      document.head.appendChild(css);
    }
    document.body.classList.add('asap-pdf');
    return loadPdfLib().then(function () {
      return window.html2pdf().set({ margin: 6, html2canvas: { scale: 1.5, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'] } })
        .from(el).outputPdf('datauristring');
    }).then(function (uri) {
      document.body.classList.remove('asap-pdf');
      meta.type = 'pdf'; meta.pdf = uri;
      return post(meta, true);
    }).then(function (r) { return r.json(); }).then(function (j) {
      toast(j.ok ? 'PDF saved to the Drive folder' : 'PDF not saved: ' + j.error, !j.ok);
      return !!j.ok;
    }).catch(function (e) { document.body.classList.remove('asap-pdf'); toast('PDF not saved: ' + e.message, true); return false; });
  }

  // ---------- small DOM helpers ----------
  function val(id) { var el = document.getElementById(id); return el ? (el.value || el.textContent || '').trim() : ''; }
  function txt(id) { var el = document.getElementById(id); return el ? el.textContent.trim() : ''; }
  function shortHash(s) { // djb2, enough to tell "nothing changed since the last version"
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  function num(s) { var n = parseFloat(String(s).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n; }

  function addToolbarBox(html) {
    var actions = document.querySelector('.toolbar .tb-actions');
    if (!actions) return null;
    var box = document.createElement('div');
    box.className = 'asap-sync-box';
    box.style.cssText = 'display:flex;gap:6px;align-items:center;margin-right:8px;font-size:12px;font-family:Inter,sans-serif';
    box.innerHTML = (MOCK ? '<strong title="Local test receiver">LOCAL TEST</strong>' : '') + (TEST ? '<span title="Writes to TEST sheet, TEST folders and TEST Master Index" ' +
      'style="background:#B42318;color:#fff;border-radius:6px;padding:4px 8px;font-weight:700">TEST</span>' : '') + html;
    actions.insertBefore(box, actions.firstChild);
    return box;
  }
  var INPUT_CSS = 'padding:6px 8px;border:1px solid #d0d0d8;border-radius:8px;font-size:12px;font-family:inherit';

  // Saving a version with its PDF takes ~20 s: the button counts seconds so nobody clicks again or leaves.
  function busy(button, text) {
    var html = button.innerHTML, started = Date.now();
    function tick() { button.textContent = text + ' ' + Math.round((Date.now() - started) / 1000) + 's'; }
    tick();
    var h = setInterval(tick, 1000);
    return function () { clearInterval(h); button.innerHTML = html; };
  }

  // =====================================================================
  // Proposal page
  // =====================================================================
  function newQuoteId() {
    var d = new Date();
    var ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    return 'Q-' + ymd + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  }

  function initProposal() {
    var meta = load(META_KEY, null);
    if (!meta || !meta.quote_id) {
      meta = { quote_id: newQuoteId(), client: '', location: '', version: 0, last_hash: '' };
      store(META_KEY, meta);
    }

    var box = addToolbarBox(
      '<input id="asap-client" placeholder="Client" style="' + INPUT_CSS + ';width:100px">' +
      '<button type="button" class="btn btn-ghost" id="asap-recent">Recent quotes</button>' +
      '<button type="button" class="btn btn-ghost" id="asap-approve" title="The client agreed to this version: the invoice is made from it">Client approved</button>' +
      '<span id="asap-quote-label" title="Quote number and last sent version" style="color:#666;white-space:nowrap;font-size:11px"></span>'
    );
    if (!box) return;
    var client = document.getElementById('asap-client');
    client.value = meta.client || '';
    function label() {
      var v = meta.open_version || meta.version;   // a version opened from Recent quotes is the one on screen
      document.getElementById('asap-quote-label').textContent = meta.quote_id + (v ? ' · v' + v : ' · not sent') +
        (meta.open_version && meta.open_version < meta.version ? ' (latest v' + meta.version + ')' : '');
    }
    label();

    // ---------- ClickUp card: the Client field suggests open order cards; picking one links the quote to it ----------
    // No card picked: the server opens a new card at intake, unless an open card for this client already exists
    // (then the quote must be linked to it by hand; clickup_sync.same_client_cards is the same rule).
    var cards = [];
    var list = document.createElement('datalist'); list.id = 'asap-cards'; document.body.appendChild(list);
    client.setAttribute('list', 'asap-cards');
    function clientOf(name) {
      var parts = String(name).split(' — ');
      return (parts[0] === 'TEST' && parts.length > 1 ? parts[1] : parts[0]).trim();
    }
    function showLink() {
      var card = cards.filter(function (c) { return c.id === meta.clickup_task_id; })[0];
      client.style.borderColor = meta.clickup_task_id ? '#137333' : '';
      client.style.background = meta.clickup_task_id ? '#E6F4EA' : '';
      client.title = meta.clickup_task_id ? 'ClickUp card: ' + (card ? card.name + ' (' + card.status.trim() + ')' : meta.clickup_task_id) +
        '. Type another client to unlink.' : 'Client. Pick the client\'s ClickUp card from the list to link this quote to it' +
        '; otherwise a new ' + (TEST ? 'TEST ' : '') + 'card is opened at intake.';
    }
    // Same rule as clickup_sync.same_client_cards (keep both in step).
    var CLIENT_STOP = ('llc inc usa ltd corp company group the and potential pottential client need dima follow master order test ' +
      'labs lab nutra nutrition health wellness natural naturals life pharma supplements supplement brand brands ' +
      'new green true big source collagen beef organic vita bio importers').split(' ');
    function tokens(s) { return String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []; }
    function clientWords(s) {
      return tokens(s).filter(function (w) { return w.length >= 3 && CLIENT_STOP.indexOf(w) < 0 && !/\d/.test(w); });
    }
    function cardClientPart(name) {
      return String(name || '').replace(/\(do not use[^)]*\)/ig, '').replace(/^\s*(master order|client)\b[\s:-]*/i, '').split(/\s[—–-]\s|,|:/)[0];
    }
    function sameClientCards(name) {
      var words = clientWords(name), whole = tokens(name).join(' '); if (!whole) return [];
      return cards.filter(function (k) {
        if (!/^(intake|quote\/pricing|aproved\/deposit)$/i.test(String(k.status).trim())) return false;
        var part = cardClientPart(k.name);
        if (!words.length) return (tokens(part).join(' ') + ' ').indexOf(whole + ' ') === 0;
        var have = clientWords(part);
        return words.some(function (w) { return have.indexOf(w) >= 0; });
      });
    }
    fetch(url('action=cards')).then(function (r) { return r.json(); }).then(function (j) {
      cards = (j.cards || []).filter(function (c) { return !/^(closed|problems)$/i.test(String(c.status).trim()); });
      list.replaceChildren();
      cards.forEach(function (c) { var o = document.createElement('option'); o.value = c.name; o.label = c.status.trim(); list.appendChild(o); });
      showLink();
    }).catch(function () { /* no suggestions; a new card is opened */ });
    showLink();
    client.addEventListener('input', function () {
      var card = cards.filter(function (c) { return c.name === client.value; })[0];
      if (card) { meta.clickup_task_id = card.id; client.value = clientOf(card.name); toast('Linked to ClickUp card: ' + card.name); }
      else if (meta.clickup_task_id && client.value.trim() !== meta.client) meta.clickup_task_id = '';
      meta.client = client.value.trim(); store(META_KEY, meta); showLink();
    });

    // Reset in the page clears the proposal; it must also start a new quote number.
    if (typeof window.resetData === 'function') {
      window.resetData = function () {
        if (!confirm('Reset all data to default template? This cannot be undone.')) return;
        try { localStorage.removeItem('asap_proposal_v1'); localStorage.removeItem(META_KEY); } catch (e) { /* ignore */ }
        window.location.reload();
      };
    }


    // ---------- Item ID picker: every ingredient and packaging row gets a code from the registry ----------
    // A button, not an <input>: proposal.html reads the 1st and 2nd <input> of a row as mg and price.
    meta.item_ids = meta.item_ids || {};
    var registryStatus = 'loading';
    var REG = [], regByName = {}, regById = {}, rerender = null;   // rerender: the open picker refreshes when the registry arrives
    var pickCss = document.createElement('style');
    pickCss.textContent = '@media print{.asap-id,.asap-price{display:none!important}} body.asap-pdf .asap-id,body.asap-pdf .asap-price{display:none!important}' +
      '.asap-unit-warn{outline:2px solid #DC2626!important;outline-offset:-1px;background:#FEF2F2!important}' +
      '@media print{.asap-unit-warn{outline:none!important;background:none!important}} body.asap-pdf .asap-unit-warn{outline:none!important;background:none!important}' +
      '.asap-price{display:block;margin:0 0 4px 10px;font:500 10px Inter,sans-serif;color:#6B7280}.asap-price a{color:#6B3FA0;font-weight:700;cursor:pointer;margin-left:4px}' +
      '.asap-id{display:block;margin:3px 0 2px 10px;border:none;border-radius:6px;padding:2px 8px;font:600 11px Inter,sans-serif;cursor:pointer}';
    document.head.appendChild(pickCss);
    function rowName(tr) { var ta = tr.querySelector('.ing-ta'); return ta ? ta.value.trim() : ''; }
    function groupFor(item) {
      if (item[2] === 'Raw Material') return 'ingredient';
      if (item[2] === 'Packaging' || item[2] === 'Label') return 'packaging';
      return '';
    }
    function rowGroup(tr) { return tr.parentNode.id === 'tbody' ? 'ingredient' : 'packaging'; }
    function idFor(tr, name) {
      var group = rowGroup(tr), k = name.toLowerCase(), key = group + ':' + k;
      var id = meta.item_ids[key] || meta.item_ids[k];
      if (regById[id] && groupFor(regById[id]) === group) return id;
      return regByName[key] || '';
    }
    function paint(tr) {
      var b = tr.querySelector('.asap-id'); if (!b) return;
      var n = rowName(tr), id = n ? idFor(tr, n) : '';
      b.style.display = n ? '' : 'none';
      b.textContent = id || (registryStatus === 'loading' ? 'Item ID...' : '+ Item ID');
      b.style.background = id ? '#E6F4EA' : '#FEF3C7';
      b.style.color = id ? '#137333' : '#92400E';
      b.title = id ? ((regById[id] ? regById[id][1] : id) + ' (click to change)') : 'No Item ID yet: click to pick it from the Item ID Registry';
      paintPrice(tr, id);
    }
    // Known price of the code (Price Log = purchases, Supplier Price List): shown under the code, filled into an empty
    // price field when the code is picked; a typed price is never overwritten, the hint offers "use" instead.
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    // Price mode, a preference of this browser (not part of the quote): Auto fills and hints prices from the
    // registry, Manual leaves every price to the user (many codes have no price yet).
    var PRICE_MODE_KEY = 'asap_price_mode';
    var priceMode = 'auto';
    try { if (localStorage.getItem(PRICE_MODE_KEY) === 'manual') priceMode = 'manual'; } catch (e) { /* ignore */ }
    function autoPrices() { return priceMode === 'auto'; }
    function fillEmptyPrices() {
      document.querySelectorAll('#tbody tr, #pbody tr').forEach(function (tr) {
        var n = rowName(tr), id = n ? idFor(tr, n) : '', f = priceField(tr);
        if (id && f && !f.value.trim()) usePrice(tr, priceOf(id));
      });
    }
    (function addPriceModeSwitch() {
      var settings = document.querySelector('.settings'); if (!settings) return;
      var box = document.createElement('div'); box.className = 'spill';
      box.innerHTML = '<label for="asap-price-mode">Prices</label><select id="asap-price-mode" style="' + INPUT_CSS + '">' +
        '<option value="auto">Auto from Item ID</option><option value="manual">Manual</option></select>';
      settings.appendChild(box);
      var sel = box.querySelector('select'); sel.value = priceMode;
      sel.title = 'Auto: a price known for the Item ID is filled into an empty price field and shown under the code. Manual: you type every price.';
      sel.addEventListener('change', function () {
        priceMode = sel.value;
        try { localStorage.setItem(PRICE_MODE_KEY, priceMode); } catch (e) { /* ignore */ }
        if (autoPrices()) fillEmptyPrices();
        decorateAll();
      });
    })();
    function priceOf(id) { var x = regById[id]; return x && x[3] ? x[3] : null; }
    function priceField(tr) { var ins = tr.querySelectorAll('input'); return rowGroup(tr) === 'ingredient' ? ins[1] : ins[0]; }
    function priceValue(tr, p) {
      var unit = rowGroup(tr) === 'ingredient' ? 'kg' : 'pcs';
      if (!p || p[1] !== unit) return '';
      return String(unit === 'kg' && p[0] >= 1 ? Math.round(p[0] * 100) / 100 : p[0]);
    }
    function usePrice(tr, p) {
      var f = priceField(tr), v = priceValue(tr, p); if (!f || !v) return;
      f.value = v; f.dispatchEvent(new Event('input', { bubbles: true }));
      paintPrice(tr, idFor(tr, rowName(tr)));
    }
    function paintPrice(tr, id) {
      var h = tr.querySelector('.asap-price'), p = id && autoPrices() ? priceOf(id) : null;
      var pf0 = priceField(tr); if (pf0) pf0.classList.remove('asap-unit-warn');
      if (!p) { if (h) h.remove(); return; }
      if (!h) { h = document.createElement('span'); h.className = 'asap-price'; var b = tr.querySelector('.asap-id'); b.parentNode.insertBefore(h, b.nextSibling); }
      var d = p[2] ? p[2].split('-') : null;
      var age = d ? (Date.now() - Date.UTC(+d[0], +d[1] - 1, +d[2])) / 864e5 : 9999;
      var txt = (p[4] === 'purchase' ? 'Last purchase ' : 'Price list ') + '$' + p[0] + '/' + p[1] +
        (d ? ' · ' + (+d[2]) + ' ' + MONTHS[+d[1] - 1] + ' ' + d[0] : '') + (p[3] ? ' · ' + p[3] : '');
      var v = priceValue(tr, p), f = priceField(tr);
      var unitName = rowGroup(tr) === 'ingredient' ? 'kg' : 'unit';
      h.textContent = txt + (v ? '' : ' · not per ' + unitName + ', type the $/' + unitName + ' by hand');
      h.style.color = age > 180 ? '#92400E' : '#6B7280';
      h.style.fontWeight = '';
      if (!v) {   // a price in gal / roll: can't be filled in, so make it stand out until a price is typed
        var empty = !f || !f.value.trim();
        if (empty) { h.style.color = '#DC2626'; h.style.fontWeight = '700'; if (f) f.classList.add('asap-unit-warn'); }
      }
      if (age > 180) h.textContent += ' · older than 6 months';
      if (v && f && Number(f.value) !== Number(v)) {
        var a = document.createElement('a'); a.textContent = 'use';
        a.title = 'Put $' + v + ' into the price field';
        a.onclick = function (e) { e.preventDefault(); usePrice(tr, p); };
        h.appendChild(a);
      }
    }
    function decorate(tr) {
      var ta = tr.querySelector('.ing-ta'); if (!ta) return;
      if (!tr.querySelector('.asap-id')) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'asap-id';
        b.addEventListener('click', function (e) { e.preventDefault(); openPicker(tr); });
        ta.parentNode.appendChild(b);
        ta.addEventListener('input', function () { paint(tr); });
        var pf = priceField(tr); if (pf) pf.addEventListener('input', function () { paintPrice(tr, idFor(tr, rowName(tr))); });
      }
      paint(tr);
    }
    function decorateAll() { document.querySelectorAll('#tbody tr, #pbody tr').forEach(decorate); }
    ['tbody', 'pbody'].forEach(function (id) {
      var body = document.getElementById(id);
      if (body) new MutationObserver(decorateAll).observe(body, { childList: true });
    });
    decorateAll();
    fetch(url('action=registry')).then(function (r) { return r.json(); }).then(function (j) {
      if (!Array.isArray(j.items)) throw new Error(j.error || 'Invalid registry response');
      REG = j.items;
      registryStatus = 'ready';
      REG.forEach(function (x) { regByName[groupFor(x) + ':' + x[1].toLowerCase()] = x[0]; regById[x[0]] = x; });
      decorateAll();
      if (rerender) rerender();
    }).catch(function () {
      registryStatus = 'error';
      decorateAll();
      if (rerender) rerender();
      toast('Item ID Registry did not load', true);
    });

    function openPicker(tr) {
      var name = rowName(tr);
      var ov = document.createElement('div');
      ov.id = 'asap-picker';
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:2000;display:flex;align-items:flex-start;justify-content:center;padding-top:80px';
      ov.innerHTML = '<div style="background:#fff;border-radius:12px;width:min(560px,92vw);padding:16px;font:13px Inter,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.25)">' +
        '<div style="font-weight:700;margin-bottom:4px">Item ID for: <span id="asap-pk-name"></span></div>' +
        '<div style="color:#666;font-size:12px;margin-bottom:8px">Pick an existing code. If it is not in the registry, leave it empty: a new code is made only after Olena checks it.</div>' +
        '<input id="asap-pk-q" placeholder="Search by name or code" style="' + INPUT_CSS + ';width:100%;box-sizing:border-box;font-size:13px">' +
        '<div id="asap-pk-list" style="max-height:340px;overflow:auto;margin-top:8px"></div>' +
        '<div style="display:flex;justify-content:space-between;margin-top:10px">' +
        '<button type="button" id="asap-pk-clear" class="btn btn-ghost">No code / remove</button>' +
        '<button type="button" id="asap-pk-close" class="btn btn-ghost">Close</button></div></div>';
      document.body.appendChild(ov);
      ov.querySelector('#asap-pk-name').textContent = name;
      var q = ov.querySelector('#asap-pk-q'), list = ov.querySelector('#asap-pk-list');
      function close() { ov.remove(); rerender = null; }
      function choose(id) {
        var key = rowGroup(tr) + ':' + name.toLowerCase();
        if (id) meta.item_ids[key] = id; else delete meta.item_ids[key];
        delete meta.item_ids[name.toLowerCase()];
        store(META_KEY, meta);
        var pf = priceField(tr);
        if (id && pf && autoPrices() && !pf.value.trim()) usePrice(tr, priceOf(id));
        paint(tr); close();
      }
      function render() {
        var words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
        var hits = REG.filter(function (x) {
          if (groupFor(x) !== rowGroup(tr)) return false;
          var hay = (x[0] + ' ' + x[1]).toLowerCase();
          return words.every(function (w) { return hay.indexOf(w) >= 0; });
        }).slice(0, 40);
        list.innerHTML = '';
        if (registryStatus === 'loading') list.textContent = 'Registry is loading...';
        else if (registryStatus === 'error') list.textContent = 'Registry unavailable. Reload the page to retry.';
        else if (!REG.length) list.textContent = 'The registry is empty.';
        else if (!hits.length) list.textContent = 'Nothing found. Try another word, or leave the code empty.';
        hits.forEach(function (x) {
          var row = document.createElement('div');
          row.className = 'asap-pk-row';
          row.style.cssText = 'padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;gap:10px';
          var b = document.createElement('b'); b.style.minWidth = '150px'; b.textContent = x[0];
          var sp = document.createElement('span'); sp.textContent = x[1];
          row.appendChild(b); row.appendChild(sp);
          if (x[3]) { var pr = document.createElement('span'); pr.style.cssText = 'margin-left:auto;color:#6B7280;white-space:nowrap'; pr.textContent = '$' + x[3][0] + '/' + x[3][1]; row.appendChild(pr); }
          row.onmouseenter = function () { row.style.background = '#F3F0FF'; };
          row.onmouseleave = function () { row.style.background = ''; };
          row.onclick = function () { choose(x[0]); };
          list.appendChild(row);
        });
      }
      q.value = name.split(/[\s,(]+/)[0] || '';
      q.addEventListener('input', render);
      q.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
      ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
      ov.querySelector('#asap-pk-close').onclick = close;
      ov.querySelector('#asap-pk-clear').onclick = function () { choose(''); };
      rerender = render;
      render(); q.focus(); q.select();
    }
    function pickedIds() {
      var out = {}, groups = {}, missing = 0;
      document.querySelectorAll('#tbody tr, #pbody tr').forEach(function (tr) {
        var n = rowName(tr); if (!n) return;
        var id = idFor(tr, n);
        var key = n.toLowerCase(), group = rowGroup(tr);
        // Older receivers look up IDs by name alone. Omit ambiguous names across sections.
        if (groups[key] && groups[key] !== group) { delete out[key]; groups[key] = 'ambiguous'; missing++; return; }
        groups[key] = group;
        if (id) out[key] = id; else missing++;
      });
      return { map: out, missing: missing };
    }

    function totals() {
      var tierBtn = document.querySelector('#tier-btns .active');
      return {
        ingredients_per_serving: num(txt('r-serv')),
        ingredients_per_unit: num(txt('r-unit')),
        packaging_per_unit: num(txt('r-pkg')),
        mfg_fee_per_unit: num(txt('r-mfg')),
        total_per_unit: num(txt('r-total')),
        tier: tierBtn ? (tierBtn.title || tierBtn.textContent).trim() : null
      };
    }

    // Any print (button or Ctrl+P) = a version handed to the client.
    function saveVersion() {
      var state = window.collectState();
      var t = totals();
      var ids = pickedIds();
      var hash = shortHash(JSON.stringify([state, t, meta.client, ids.map, meta.clickup_task_id || '']));
      if (hash === meta.last_hash) return flushQueue().then(function () {
        return meta.version ? sendPdf({ kind: 'quote', quote_id: meta.quote_id, version: meta.version }) : true;
      });
      if (!meta.client) toast('Client is empty. Version is sent without a client name.', true);
      meta.version += 1;
      meta.last_hash = hash;
      delete meta.open_version; delete meta.open_key;   // the new version is the one on screen now
      store(META_KEY, meta);
      label();
      var version = meta.version;
      return send({
        type: 'quote_version',
        quote_id: meta.quote_id,
        version: meta.version,
        client: meta.client,
        clickup_task_id: meta.clickup_task_id || '',
        product: state.prodName || '',
        saved_at: new Date().toISOString(),
        totals: t,
        item_ids: ids.map,
        state: state
      }, 'Saved to ASAP: ' + meta.quote_id + ' v' + meta.version +
        (ids.missing ? ' (' + ids.missing + ' line(s) without Item ID)' : '')).then(function (ok) {
        if (ok) return sendPdf({ kind: 'quote', quote_id: meta.quote_id, version: version });
        return false;
      });
    }
    var preparedPrint = false;
    window.addEventListener('beforeprint', function () {
      if (preparedPrint) { preparedPrint = false; return; }
      saveVersion();
    });
    {
      var printButton = document.querySelector('.toolbar .btn-brand[onclick*="print"]');
      if (printButton) printButton.addEventListener('click', function (event) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (printButton.disabled) return;
        printButton.disabled = true;
        var done = busy(printButton, 'Saving…');
        toast('Saving the version and its PDF to Drive. This takes about 20 seconds, please wait.');
        saveVersion().then(function (ok) {
          done(); printButton.disabled = false; showApproval();
          if (!ok) { toast('Quote or PDF was not saved. Please retry.', true); return; }
          var own = cards.filter(function (k) { return (k.quotes || []).indexOf(meta.quote_id) >= 0; })[0];
          var same = meta.clickup_task_id || own ? [] : sameClientCards(meta.client);
          if (own && !meta.clickup_task_id)
            toast('Saved. ClickUp card: ' + own.name);
          else if (!TEST && same.length)                 // live: an open card for this client exists, no new card is made
            toast('Saved, but not in ClickUp: card "' + same[0].name + '" exists. Pick it in the Client field and Download PDF again.', true);
          else if (!meta.clickup_task_id)
            toast('Saved. A new ClickUp card for this quote opens at intake in about a minute.');
          preparedPrint = true;
          window.print();
        }).catch(function (e) {
          done(); printButton.disabled = false;
          toast('Save failed: ' + e.message, true);
        });
      }, true);
    }

    // ---------- "Client approved" in the toolbar: approves the version on screen ----------
    var approveBtn = document.getElementById('asap-approve'), approvedVersion = 0;
    function unchangedSinceSave() {
      return meta.version > 0 && shortHash(JSON.stringify([window.collectState(), totals(), meta.client, pickedIds().map, meta.clickup_task_id || ''])) === meta.last_hash;
    }
    // A version opened from Recent quotes and not edited since is approvable as it is (no new Download PDF needed).
    function openUnchanged() {
      return !!meta.open_version && JSON.stringify([window.collectState(), meta.client || '', meta.item_ids || {}]) === meta.open_key;
    }
    function versionOnScreen() {
      if (openUnchanged()) return meta.open_version;
      return !meta.open_version && unchangedSinceSave() ? meta.version : 0;
    }
    function showApproval() {
      var v = meta.open_version || meta.version;
      var on = v > 0 && approvedVersion === v;
      approveBtn.textContent = on ? '\u2713 Approved v' + v : 'Client approved';
      approveBtn.style.background = on ? '#E6F4EA' : '';
      approveBtn.style.color = on ? '#137333' : '';
    }
    // After Open: proposal.html restores the saved state on 'load' (its listener runs before this one); what the page
    // shows then is the opened version, so remember it. Any later edit makes openUnchanged() false.
    if (meta.open_key === 'pending') window.addEventListener('load', function () {
      meta.open_key = JSON.stringify([window.collectState(), meta.client || '', meta.item_ids || {}]);
      store(META_KEY, meta);
      label(); showApproval();
    });
    if (meta.version) fetch(url('quote_id=' + encodeURIComponent(meta.quote_id))).then(function (r) { return r.json(); }).then(function (q) {
      if (q.final) { approvedVersion = Number(q.version); showApproval(); }
    }).catch(function () { /* label stays "Client approved" */ });
    approveBtn.onclick = function () {
      if (!meta.version) { toast('Save this version first: Download PDF.', true); return; }
      var v = versionOnScreen();
      if (!v) { toast('The proposal changed after v' + (meta.open_version || meta.version) + '. Download PDF to save the new version, then approve it.', true); return; }
      if (approvedVersion === v) return;
      if (!confirm('Mark ' + meta.quote_id + ' v' + v + ' as approved by the client? The invoice will be made from this version.')) return;
      approveBtn.disabled = true;
      post({ type: 'approve', quote_id: meta.quote_id, version: v }).then(function (r) { return r.json(); }).then(function (result) {
        if (!result.ok) throw new Error(result.error || 'Approval failed');
        approvedVersion = v; showApproval();
        toast(meta.quote_id + ' v' + v + ' approved. It is now in the invoice list.');
      }).catch(function (e) { toast(e.message, true); }).finally(function () { approveBtn.disabled = false; });
    };
    document.getElementById('asap-recent').onclick = function () {
      var overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:#0008;z-index:2000;display:flex;justify-content:center;align-items:center';
      overlay.innerHTML = '<div style="background:white;padding:20px;border-radius:12px;width:min(850px,90vw);max-height:80vh;overflow:auto"><h2>Recent quote versions</h2><input id="asap-search" placeholder="Search client, product or quote" style="' + INPUT_CSS + ';width:260px"><select id="asap-sort" style="' + INPUT_CSS + '"><option value="new">Newest first</option><option value="old">Oldest first</option></select><div id="asap-recent-list">Loading quotes… (usually a few seconds)</div><button type="button" id="asap-recent-close">Close</button></div>';
      document.body.appendChild(overlay);
      overlay.querySelector('#asap-recent-close').onclick = function () { overlay.remove(); };
      var list = overlay.querySelector('#asap-recent-list');
      var search = overlay.querySelector('#asap-search'), sort = overlay.querySelector('#asap-sort');
      var quotes = [];
      function render() {
        list.replaceChildren();
        var term = search.value.trim().toLowerCase();
        var shown = quotes.filter(function (q) { return [q.client, q.product, q.quote_id].join(' ').toLowerCase().indexOf(term) !== -1; });
        shown.sort(function (a, b) { return (sort.value === 'new' ? -1 : 1) * ((Date.parse(a.date) || 0) - (Date.parse(b.date) || 0)); });
        if (!shown.length) list.textContent = term ? 'No matching quotes.' : 'No saved quotes yet.';
        shown.forEach(function (q) {
          var row = document.createElement('div');
          row.style.cssText = 'padding:10px 0;border-bottom:1px solid #ddd;display:flex;gap:12px;align-items:center';
          var details = document.createElement('span'); details.style.flex = '1';
          var date = q.date && !isNaN(Date.parse(q.date)) ? new Date(q.date).toLocaleString() : '';
          details.textContent = [date, q.client, q.product, q.quote_id + ' v' + q.version, q.tier, q.rate == null ? '' : '$' + q.rate].filter(Boolean).join(' · ');
          var open = document.createElement('button'); open.type = 'button'; open.textContent = 'Open';
          open.onclick = function () {
            if (!confirm('Open this version? The current unsaved proposal will be replaced.')) return;
            open.disabled = true;
            fetch(url('quote_id=' + encodeURIComponent(q.quote_id) + '&version=' + encodeURIComponent(q.version))).then(function (r) { return r.json(); }).then(function (data) {
              if (!data.state || data.quote_id !== q.quote_id) throw new Error(data.error || 'Could not open quote');
              var maxVersion = quotes.filter(function (x) { return x.quote_id === q.quote_id; }).reduce(function (n, x) { return Math.max(n, Number(x.version) || 0); }, 0);
              store('asap_proposal_v1', data.state);
              store(META_KEY, { quote_id: q.quote_id, client: data.client || '', version: maxVersion, last_hash: '', item_ids: data.item_ids || {}, clickup_task_id: data.clickup_task_id || '',
                open_version: Number(q.version), open_key: 'pending' });   // fixed after the reload, once the page shows the version
              window.location.reload();
            }).catch(function (e) { open.disabled = false; toast(e.message, true); });
          };
          var button = document.createElement('button'); button.type = 'button';
          button.textContent = q.final ? 'Approved' : 'Client approved'; button.disabled = q.final;
          button.onclick = function () {
            button.disabled = true;
            post({ type: 'approve', quote_id: q.quote_id, version: q.version }).then(function (r) { return r.json(); }).then(function (result) {
              if (!result.ok) throw new Error(result.error || 'Approval failed');
              if (q.quote_id === meta.quote_id) { approvedVersion = Number(q.version); showApproval(); }
              refresh();
            }).catch(function (e) { button.disabled = false; toast(e.message, true); });
          };
          row.append(details, open, button); list.appendChild(row);
        });
      }
      search.addEventListener('input', render); sort.addEventListener('change', render);
      function refresh() {
        fetch(url('action=recent')).then(function (r) { return r.json(); }).then(function (data) {
          if (!Array.isArray(data.quotes)) throw new Error(data.error || 'Could not load quotes');
          quotes = data.quotes; render();
        }).catch(function (e) { list.textContent = e.message; });
      }
      refresh();
    };

  }

  // =====================================================================
  // Invoice page
  // =====================================================================
  function initInvoice() {
    var linked = null;
    var box = addToolbarBox('<select id="asap-quote-ref" aria-label="Approved quote" style="' + INPUT_CSS + '"></select>');
    if (!box) return;
    var ref = box.querySelector('select');
    var savedRef = null, pdfLink = null, restored = false;
    var defaultNotes = document.getElementById('inv-notes').value;
    var defaultPaymentLabel = document.getElementById('pay-req-label').value;
    var defaultBank = Array.prototype.map.call(document.querySelectorAll('.bank-card input'), function (input) { return input.value; });
    {
      savedRef = document.createElement('select');
      savedRef.id = 'asap-invoice-history';
      savedRef.setAttribute('aria-label', 'Saved invoice');
      savedRef.style.cssText = INPUT_CSS;
      savedRef.add(new Option('Loading saved invoices…', ''));
      savedRef.disabled = true;
      box.appendChild(savedRef);
      pdfLink = document.createElement('a');
      pdfLink.textContent = 'Original PDF';
      pdfLink.target = '_blank';
      pdfLink.rel = 'noopener noreferrer';
      pdfLink.hidden = true;
      box.appendChild(pdfLink);
      var loadSaved = function () { fetch(url('action=invoices')).then(function (r) { return r.json(); }).then(function (data) {
        if (!Array.isArray(data.invoices)) throw new Error(data.error || 'Saved invoices unavailable');
        savedRef.options.length = 0;
        savedRef.add(new Option(data.invoices.length ? 'Saved invoices' : 'No saved invoices', ''));
        data.invoices.forEach(function (invoice) {
          savedRef.add(new Option([invoice.invoice_no + (invoice.void ? ' (VOID)' : ''), invoice.client, invoice.quote_id + ' v' + invoice.quote_version].join(' — '), invoice.invoice_no));
        });
        savedRef.disabled = !data.invoices.length;
      }).catch(function (e) { savedRef.options[0].text = 'Saved invoices unavailable'; toast(e.message, true); }); };
      loadSaved();
      savedRef.onchange = function () {
        var invoiceNo = savedRef.value;
        if (!invoiceNo) return;
        savedRef.disabled = true;
        var wasRefDisabled = ref.disabled;
        ref.disabled = true;
        fetch(url('action=invoice&invoice_no=' + encodeURIComponent(invoiceNo))).then(function (r) { return r.json(); }).then(function (data) {
          if (!data.invoice) throw new Error(data.error || 'Invoice unavailable');
          var invoice = data.invoice;
          linked = { quote_id: invoice.quote_id, version: invoice.quote_version };
          restored = true;
          document.getElementById('inv-num').value = invoice.invoice_no || ''; fitNumber();
          document.getElementById('inv-date').value = invoice.invoice_date || '';
          document.getElementById('inv-terms').value = invoice.terms || '';
          document.getElementById('bill-name').value = invoice.client || '';
          document.getElementById('bill-addr').value = invoice.bill_address || '';
          document.getElementById('adv-pay').value = invoice.advance_payment || '';
          document.getElementById('t-received').value = invoice.received == null ? '0' : invoice.received;
          document.getElementById('inv-notes').value = invoice.notes == null ? '' : invoice.notes;
          document.getElementById('pay-req-label').value = invoice.payment_label == null ? '' : invoice.payment_label;
          document.querySelectorAll('.bank-card input').forEach(function (input, i) {
            input.value = Array.isArray(invoice.bank_fields) && invoice.bank_fields[i] != null ? invoice.bank_fields[i] : '';
          });
          document.getElementById('items-body').replaceChildren();
          (invoice.items || []).forEach(function (item) { window.addItem(item.description || '', item.qty, item.rate); });
          window.recalc();
          document.querySelectorAll('.page input, .page textarea').forEach(function (el) { el.readOnly = true; });
          document.querySelectorAll('.page button').forEach(function (el) { el.disabled = true; });
          pdfLink.hidden = !data.pdf_url;
          if (data.pdf_url) pdfLink.href = data.pdf_url;
          ref.selectedIndex = 0;
          toast(data.pdf_url ? 'Saved invoice opened read-only. Use Original PDF.' : 'Original PDF not found; some older fields may be missing.', !data.pdf_url);
          if (!invoice.bank_fields) toast('Older invoice: some fields were not saved. Use Original PDF.', true);
        }).catch(function (e) { toast(e.message, true); }).finally(function () { savedRef.disabled = false; ref.disabled = wasRefDisabled; });
      };
    }
    // Defaults when an approved quote is picked: today's date, 50% advance (kept in step with the total until
    // typed over), the address from this client's last invoice. Everything stays editable.
    var advTyped = false, adv = document.getElementById('adv-pay');
    adv.addEventListener('input', function () { advTyped = true; });
    function money(n) { return '$ ' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USD'; }
    function syncAdvance() {
      if (advTyped || restored || !linked) return;
      var total = num(txt('t-total'));
      adv.value = total > 0 ? money(Math.round(total * 50) / 100) : '';
    }
    var origRecalc = window.recalc;
    window.recalc = function () { var r = origRecalc.apply(this, arguments); syncAdvance(); return r; };
    function fillDefaults(q) {
      var date = document.getElementById('inv-date');
      if (!date.value) date.value = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      advTyped = false; window.recalc();
      var addr = document.getElementById('bill-addr');
      if (addr.value) return;
      fetch(url('action=invoices')).then(function (r) { return r.json(); }).then(function (data) {
        var last = (data.invoices || []).filter(function (i) { return String(i.client).trim().toLowerCase() === String(q.client || '').trim().toLowerCase(); })[0];
        if (!last) return null;
        return fetch(url('action=invoice&invoice_no=' + encodeURIComponent(last.invoice_no))).then(function (r) { return r.json(); });
      }).then(function (data) {
        if (data && data.invoice && data.invoice.bill_address && linked === q && !addr.value) {
          addr.value = data.invoice.bill_address; if (window.autoH) window.autoH(addr);
          toast('Address taken from invoice ' + data.invoice.invoice_no + '. Check it.');
        }
      }).catch(function () { /* address stays empty */ });
    }
    var quotes = [];
    var testNumberReady = false;                  // the number comes from the AN Registry
    var invNum = document.getElementById('inv-num');
    // Manual mode (no approved quote picked): works as before stage 1 — the number is typed by hand
    // (taken from the AN Registry page), Download PDF prints without saving anything.
    invNum.readOnly = false;
    invNum.addEventListener('input', function () { if (!linked) fitNumber(); });
    function fitNumber() {                       // long TEST numbers get a smaller font instead of being cut
      var long = invNum.value.length > 10;
      invNum.style.fontSize = long ? '20px' : '';
      invNum.style.width = (long ? invNum.value.length * 14 + 20 : Math.max(140, invNum.value.length * 20 + 20)) + 'px';
    }
    ref.disabled = true;
    ref.add(new Option('Loading approved quotes…', ''));
    function refreshQuotes() {
      if (linked) return;
      fetch(url('action=quotes')).then(function (r) { return r.json(); }).then(function (result) {
        if (!Array.isArray(result.quotes)) throw new Error(result.error || 'Receiver does not support approved quotes');
        if (linked) return;
        ref.options.length = 1;
        quotes = result.quotes;
        ref.options[0].text = quotes.length ? 'Select approved quote' : 'No approved quotes';
        ref.options[0].disabled = true;
        quotes.forEach(function (q, i) {
          ref.add(new Option([q.client, q.product, q.quote_id + ' v' + q.version, '$' + q.rate].join(' — '), i));
        });
        ref.disabled = !quotes.length;
      }).catch(function (e) { ref.options[0].text = 'Approved quotes unavailable'; toast(e.message, true); });
    }
    refreshQuotes();
    window.addEventListener('focus', refreshQuotes);
    ref.onchange = function () {
      if (restored) {
        document.querySelectorAll('.page input, .page textarea').forEach(function (el) { el.readOnly = false; });
        document.querySelectorAll('.page button').forEach(function (el) { el.disabled = false; });
        document.getElementById('inv-num').readOnly = true;
        ['inv-num', 'inv-date', 'bill-addr', 'adv-pay'].forEach(function (id) { document.getElementById(id).value = ''; });
        document.getElementById('t-received').value = '0.00';
        document.getElementById('inv-notes').value = defaultNotes;
        document.getElementById('pay-req-label').value = defaultPaymentLabel;
        document.querySelectorAll('.bank-card input').forEach(function (input, i) { input.value = defaultBank[i]; });
        savedRef.selectedIndex = 0; pdfLink.hidden = true; restored = false;
      }
      linked = quotes[Number(ref.value)];
      invNum.readOnly = true;
      document.getElementById('bill-name').value = linked.client || '';
      document.getElementById('items-body').replaceChildren();
      var exact = /^\s*(\d+|\d{1,3}(?:,\d{3})+)(?:\s+units)?\s*$/i.exec(linked.tier || '');
      window.addItem([linked.product, linked.subtitle].filter(Boolean).join(' — '),
        exact ? exact[1].replace(/,/g, '') : '', linked.rate == null ? '' : linked.rate);
      fillDefaults(linked);
      {
        var selected = linked;
        testNumberReady = false;
        document.getElementById('inv-num').value = '';
        post({ type: 'reserve_an', quote_id: selected.quote_id, quote_version: selected.version })
          .then(function (r) { return r.json(); }).then(function (result) {
            if (!result.ok || !result.invoice_no) throw new Error(result.error || 'Could not reserve the invoice number');
            if (linked !== selected) return;
            invNum.value = result.invoice_no; fitNumber();
            testNumberReady = true;
          }).catch(function (e) { if (linked === selected) toast('Invoice number: ' + e.message, true); });
      }
    };

    function saveInvoice() {
      if (restored) { toast('Use Original PDF for a saved invoice.', true); return Promise.resolve(false); }
      var items = [];
      document.querySelectorAll('#items-body tr').forEach(function (tr) {
        var ta = tr.querySelector('textarea');
        var ins = tr.querySelectorAll('input[type=number]');
        items.push({ description: ta ? ta.value.trim() : '', qty: num(ins[0] && ins[0].value), rate: num(ins[1] && ins[1].value) });
      });
      if (!val('inv-num') || !items.length || !testNumberReady || !linked || items.some(function (x) { return !(x.qty > 0); })) {
        toast('Select an approved quote, enter invoice number and quantity.', true); return Promise.resolve(false);
      }
      var invoiceNo = val('inv-num');
      return send({
        type: 'invoice', invoice_no: invoiceNo, invoice_date: val('inv-date'), terms: val('inv-terms'),
        client: val('bill-name'), bill_address: val('bill-addr'), items: items, subtotal: num(txt('t-sub')),
        received: num(val('t-received')), total_due: num(txt('t-total')), advance_payment: val('adv-pay'),
        notes: document.getElementById('inv-notes').value, payment_label: document.getElementById('pay-req-label').value,
        bank_fields: Array.prototype.map.call(document.querySelectorAll('.bank-card input'), function (input) { return input.value; }),
        quote_id: linked ? linked.quote_id : '', quote_version: linked ? linked.version : null,
        saved_at: new Date().toISOString()
      }, 'Invoice ' + invoiceNo + ' saved to ASAP').then(function (ok) {
        return ok ? sendPdf({ kind: 'invoice', invoice_no: invoiceNo }) : false;
      });
    }
    var preparedPrint = false;
    window.addEventListener('beforeprint', function () {
      if (preparedPrint) { preparedPrint = false; return; }
      if (!linked) return;                        // manual invoice: Ctrl+P just prints
      saveInvoice();
    });
    {
      var printButton = document.querySelector('.toolbar .btn-brand[onclick*="print"]');
      if (printButton) printButton.addEventListener('click', function (event) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (printButton.disabled) return;
        if (!linked && !restored) {
          toast('No approved quote selected: printing without saving. Take the AN number from the AN Registry.');
          preparedPrint = true; window.print(); return;
        }
        printButton.disabled = true;
        var done = busy(printButton, 'Saving…');
        toast('Saving the invoice and its PDF to Drive. This takes about 20 seconds, please wait.');
        saveInvoice().then(function (ok) {
          done(); printButton.disabled = false;
          if (!ok) { toast('Invoice or PDF was not saved. Please check and retry.', true); return; }
          preparedPrint = true; window.print();
          loadSaved();                              // the new invoice appears in Saved invoices
        }).catch(function (e) { done(); printButton.disabled = false; toast('Save failed: ' + e.message, true); });
      }, true);
    }

  }

  function start() {
    flushQueue();
    if (page === 'invoice') initInvoice(); else initProposal();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
