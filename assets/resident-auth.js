/* ── Pattra Villa 8 · แผ่นยืนยันตัวตนลูกบ้าน (shared) ───────────────────────
   Published to https://pattra8.com/assets/resident-auth.js.

   One login surface for the whole site. Before this file every page drew its
   own — a full-screen overlay here, a centred modal there, an inline panel on
   /insurance/, a PIN-only dialog on /data/, and nothing at all on /expense/ —
   so a resident met a different door behind every card on the home page.

   The agreed model is "B+C":

     B · the home page is the main way in. It mounts the sheet itself, and a
         deep page that needs a session but has none sends the resident to
         `/?next=<path>` — PattraAuth.returnTo() carries them back after they
         sign in.

     C · a deep page still OPENS for a signed-out resident and describes what
         it does. Nothing that comes from a Cloud Function is drawn until
         require() resolves. Feature copy lives in the page's own HTML, so the
         rule is simply: no session, no fetch.

   Usage:
     <link rel="stylesheet" href="/assets/resident-auth.css">
     <script src="/assets/resident-auth.js" defer></script>
     …
     // C: the resident pressed the page's primary button
     PattraAuth.require({ service: 'ใบเสร็จของฉัน' }).then(function (session) {
       if (!session) return;            // they backed out — leave the page as is
       loadReceipts(session);
     });

     // B: the home page's own button
     PattraAuth.open({ onDone: PattraAuth.returnTo });

   The script is deferred, so call it from a DOMContentLoaded handler, the same
   way pages mount PattraBadge.

   Session rules this file will not break:
     · the key is the site-wide `pattra_resident_session_v1`, shared with every
       other tool — clearSession() runs on an explicit sign-out or a backend
       401 and NOTHING else. A 403 means "signed in, not allowed here", and a
       failed lookup or a cold-start timeout means nothing at all.
     · the 30-day stamp slides on every read, so a weekly visitor is never
       signed out on day 30.
   ────────────────────────────────────────────────────────────────────────── */
(function (global) {
  'use strict';

  var SESSION_KEY = 'pattra_resident_session_v1';
  var ADMIN_CACHE_KEY = 'pattra_admin_access_v1';
  var TTL = 30 * 24 * 60 * 60 * 1000;
  var AUTH_API =
    'https://asia-southeast1-pattra8-54c3f.cloudfunctions.net/getResidentData';
  var HOUSE_PREFIX = '38/';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
      }[c];
    });
  }

  /* ── session ─────────────────────────────────────────────────────────── */

  function renew(session) {
    if (Number(session.expiresAt) - Date.now() > TTL / 2) return session;
    session.expiresAt = Date.now() + TTL;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (e) { /* private mode — the session still works for this visit */ }
    return session;
  }

  function getSession() {
    try {
      var s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!s || !s.houseNo || !s.pin) return null;
      if (Number(s.expiresAt) <= Date.now()) return null;
      return renew(s);
    } catch (e) { return null; }
  }

  function storeSession(houseNo, pin, residentName) {
    var session = {
      houseNo: houseNo,
      pin: pin,
      residentName: residentName || '',
      expiresAt: Date.now() + TTL
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (e) { /* ignore — the session lives for this page view */ }
    return session;
  }

  function clearSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(ADMIN_CACHE_KEY);
    } catch (e) { /* ignore */ }
  }

  var listeners = [];

  function announce(session) {
    listeners.forEach(function (fn) {
      try { fn(session); } catch (e) { /* one bad listener must not stop the rest */ }
    });
    if (global.PattraBadge && typeof global.PattraBadge.refresh === 'function') {
      global.PattraBadge.refresh();
    }
  }

  /* ── where to come back to (option B) ────────────────────────────────── */

  // Only a same-origin path is ever followed. The browser's own URL parser
  // decides, because it treats "/\host" and "/<tab>/host" as another site even
  // though both start with a single "/".
  function safeNext(value) {
    var path = String(value || '');
    if (path.charAt(0) !== '/' || path.indexOf('\\') !== -1) return '';
    try {
      var url = new URL(path, location.origin);
      if (url.origin !== location.origin) return '';
      var clean = url.pathname + url.search + url.hash;
      // "/.//host" normalises to "//host", which would leave the site when used.
      return clean.charAt(1) === '/' ? '' : clean;
    } catch (e) { return ''; }
  }

  function currentPath() {
    return location.pathname + location.search + location.hash;
  }

  // A deep page with no session hands the resident to the home page's sheet.
  function gotoLogin(next) {
    var target = safeNext(next || currentPath()) || '/';
    location.href = '/?next=' + encodeURIComponent(target);
  }

  // The home page calls this after a successful sign-in.
  function returnTo(fallback) {
    var params = new URLSearchParams(location.search);
    var next = safeNext(params.get('next'));
    if (next) { location.href = next; return true; }
    if (fallback) { location.href = fallback; return true; }
    return false;
  }

  /* ── the sheet ───────────────────────────────────────────────────────── */

  var root = null;
  var state = null;   // { resolve, dismissible, onDone }

  function build() {
    if (root) return root;
    root = document.createElement('div');
    root.className = 'pv-auth';
    root.setAttribute('hidden', 'hidden');
    root.innerHTML =
      '<div class="pv-auth-scrim" data-pv-dismiss></div>' +
      '<div class="pv-auth-sheet" role="dialog" aria-modal="true"' +
        ' aria-labelledby="pvAuthTitle">' +
        '<div class="pv-auth-grip" aria-hidden="true"></div>' +
        '<div class="pv-auth-service" data-pv-service hidden></div>' +
        '<h2 class="pv-auth-title" id="pvAuthTitle">ยืนยันว่าเป็นบ้านของคุณ</h2>' +
        '<p class="pv-auth-reason" data-pv-reason>' +
          'ใส่เลขบ้านกับ PIN 6 หลัก ครั้งเดียวใช้ได้กับทุกบริการ ระบบจำไว้ 30 วัน' +
        '</p>' +
        '<form class="pv-auth-form" novalidate>' +
          '<label class="pv-auth-label" for="pvAuthHouse">เลขบ้าน</label>' +
          '<div class="pv-auth-house">' +
            '<span class="pv-auth-prefix" aria-hidden="true">' + HOUSE_PREFIX + '</span>' +
            '<input id="pvAuthHouse" class="pv-auth-input" type="text"' +
              ' inputmode="numeric" autocomplete="off" maxlength="3"' +
              ' aria-describedby="pvAuthHouseHint" placeholder="24">' +
          '</div>' +
          '<span class="pv-auth-hint" id="pvAuthHouseHint">เฉพาะเลขต่อท้าย ' +
            HOUSE_PREFIX + '</span>' +
          '<label class="pv-auth-label" for="pvAuthPin">PIN 6 หลัก</label>' +
          '<input id="pvAuthPin" class="pv-auth-input pv-auth-pin" type="password"' +
            ' inputmode="numeric" maxlength="6" autocomplete="current-password">' +
          '<p class="pv-auth-error" data-pv-error role="alert" hidden></p>' +
          '<button type="submit" class="pv-auth-submit" data-pv-submit>เข้าสู่ระบบ</button>' +
        '</form>' +
        '<div class="pv-auth-foot">' +
          '<button type="button" class="pv-auth-link" data-pv-dismiss>ไว้ก่อน</button>' +
          '<a class="pv-auth-link" data-pv-forgot href="/forgot-pin/">ลืม PIN?</a>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);

    root.querySelectorAll('[data-pv-dismiss]').forEach(function (el) {
      el.addEventListener('click', function () { dismiss(); });
    });
    root.querySelector('form').addEventListener('submit', function (event) {
      event.preventDefault();
      submit();
    });
    // The house field is a suffix, so hop to the PIN as soon as it reads like one.
    root.querySelector('#pvAuthHouse').addEventListener('input', function () {
      this.value = this.value.replace(/\D/g, '');
    });
    root.querySelector('#pvAuthPin').addEventListener('input', function () {
      this.value = this.value.replace(/\D/g, '');
    });
    // Carry a typed house number over, so it is not asked for twice.
    root.querySelector('[data-pv-forgot]').addEventListener('click', function () {
      var suffix = root.querySelector('#pvAuthHouse').value.trim();
      this.href = '/forgot-pin/' + (suffix ? '?house=' + suffix : '');
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state && state.dismissible) dismiss();
    });
    return root;
  }

  function setError(message) {
    var box = root.querySelector('[data-pv-error]');
    if (!message) { box.hidden = true; box.textContent = ''; return; }
    box.textContent = message;
    box.hidden = false;
  }

  function close() {
    if (!root) return;
    root.setAttribute('hidden', 'hidden');
    document.body.classList.remove('pv-auth-open');
    var opener = state && state.opener;
    state = null;
    if (opener && typeof opener.focus === 'function') opener.focus();
  }

  function dismiss() {
    if (!state || !state.dismissible) return;
    var resolve = state.resolve;
    close();
    if (resolve) resolve(null);
  }

  function submit() {
    var houseField = root.querySelector('#pvAuthHouse');
    var pinField = root.querySelector('#pvAuthPin');
    var button = root.querySelector('[data-pv-submit]');
    var suffix = houseField.value.trim();
    var pin = pinField.value.trim();

    if (!/^\d{1,3}$/.test(suffix)) {
      setError('กรอกเลขบ้านให้ถูกต้อง');
      houseField.focus();
      return;
    }
    if (pin.length < 4) {
      setError('กรอก PIN ให้ครบ');
      pinField.focus();
      return;
    }

    var houseNo = HOUSE_PREFIX + suffix;
    setError('');
    button.disabled = true;
    button.textContent = 'กำลังตรวจสอบ…';

    fetch(AUTH_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ houseNo: houseNo, pin: pin })
    }).then(function (res) {
      return res.json().then(function (data) {
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    }).then(function (r) {
      if (r.status === 429 || r.status >= 500) {
        // Locked for a while, or our side failed: neither says the PIN is wrong.
        setError(r.status === 429 ?
          'ลอง PIN ผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่ หรือกด ลืม PIN?' :
          'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง');
        return;
      }
      if (!r.ok || !r.data.ok) {
        setError('เลขบ้านหรือ PIN ไม่ถูกต้อง');
        pinField.value = '';
        pinField.focus();
        return;
      }
      var session = storeSession(
        houseNo, pin, r.data.resident ? r.data.resident.name : ''
      );
      var resolve = state && state.resolve;
      var onDone = state && state.onDone;
      pinField.value = '';
      houseField.value = '';
      close();
      announce(session);
      if (resolve) resolve(session);
      if (typeof onDone === 'function') onDone(session);
    }).catch(function () {
      // A cold start can take a couple of seconds — this is not a bad PIN, and
      // it must never clear a session the resident already has.
      setError('เชื่อมต่อไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    }).finally(function () {
      button.disabled = false;
      button.textContent = 'เข้าสู่ระบบ';
    });
  }

  /* ── public API ──────────────────────────────────────────────────────── */

  // opts: { service, reason, dismissible, onDone }
  function open(opts) {
    opts = opts || {};
    build();

    var service = root.querySelector('[data-pv-service]');
    if (opts.service) {
      service.innerHTML = '<span>กำลังจะเข้า</span> <strong>' +
        esc(opts.service) + '</strong>';
      service.hidden = false;
    } else {
      service.hidden = true;
    }

    root.querySelector('[data-pv-reason]').textContent = opts.reason ||
      'ใส่เลขบ้านกับ PIN 6 หลัก ครั้งเดียวใช้ได้กับทุกบริการ ระบบจำไว้ 30 วัน';

    var dismissible = opts.dismissible !== false;
    root.querySelector('[data-pv-dismiss].pv-auth-link').hidden = !dismissible;
    root.querySelector('.pv-auth-scrim').style.pointerEvents =
      dismissible ? '' : 'none';

    setError('');
    root.removeAttribute('hidden');
    document.body.classList.add('pv-auth-open');

    return new Promise(function (resolve) {
      state = {
        resolve: resolve,
        dismissible: dismissible,
        onDone: opts.onDone,
        opener: document.activeElement
      };
      setTimeout(function () { root.querySelector('#pvAuthHouse').focus(); }, 60);
    });
  }

  // The C-side entry point: resolve straight away when a session exists, and
  // otherwise ask for one without leaving the page.
  function require(opts) {
    var session = getSession();
    if (session) return Promise.resolve(session);
    return open(opts);
  }

  function signOut(afterwards) {
    clearSession();
    announce(null);
    if (typeof afterwards === 'function') afterwards();
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  window.addEventListener('storage', function (event) {
    if (event.key === SESSION_KEY) announce(getSession());
  });

  global.PattraAuth = {
    SESSION_KEY: SESSION_KEY,
    TTL: TTL,
    AUTH_API: AUTH_API,
    getSession: getSession,
    clearSession: clearSession,
    signOut: signOut,
    open: open,
    require: require,
    close: close,
    onChange: onChange,
    gotoLogin: gotoLogin,
    returnTo: returnTo
  };
})(window);
