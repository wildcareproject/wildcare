/* La fabbrica dei suoni invisibili: contributors' page of the soundscape (the laptop console).
 * wildcareproject.org/it/suoni-invisibili/
 *
 * ENDPOINT  read from the <script type="text/plain" id="dropbox-config"> block in index.html,
 *           the one place to change it (the console reads it there too).
 * ROOM      ?room= in the address if given, otherwise the name of this page's folder:
 *           /it/suoni-invisibili/  ->  room "suoni-invisibili". The console collecting the
 *           sounds must use that same room.
 * The site's security policy allows no JSONP and no form posts, so this page only uses fetch:
 * a sound counts as sent when the drop box says so, or when its count for the room goes up.
 */
(function () {
  'use strict';
  var cfgText = (document.getElementById('dropbox-config') || {}).textContent || '';
  var m = /const ENDPOINT\s*=\s*'([^']*)'/.exec(cfgText);
  var ENDPOINT = m ? m[1] : '';
  var RECORD_MAX_S = 120;   // stops by itself; 2 min of WAV is ~7.7 MB, inside the drop box limit
  var CAP_MB = 12;          // Apps Script refuses bodies near 50 MB; base64 adds a third

  function slug(x) {
    return String(x || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }
  // Same rule as the console: the last part of the address, without .html and without "add-a-sound-".
  var parts = location.pathname.split('/').filter(Boolean);
  if (parts.length && /^index\.html?$/i.test(parts[parts.length - 1])) parts.pop();
  var PAGE_ROOM = (parts.pop() || '').replace(/\.html?$/i, '').replace(/^add-a-sound-?/i, '');
  var params = new URLSearchParams(location.search);
  var DEPLOY = slug(params.get('room') || PAGE_ROOM) || 'default';
  var DEBUG = params.has('debug');

  var $ = function (id) { return document.getElementById(id); };
  var btn = $('recbtn'), lbl = $('reclbl'), stage = $('stage'), send = $('send'), st = $('status'), bar = $('bar');
  var stream = null, rec = null, chunks = [], t0 = 0, tick = 0, actx = null, raf = 0, waitHint = 0;
  var ready = null, readyName = null, url = null, sent = false, busy = false;

  function status(cls, txt) { st.className = 'status ' + (cls || ''); st.textContent = txt || ''; }
  function progress(f) { if (f == null) { bar.hidden = true; return; } bar.hidden = false; bar.firstElementChild.style.width = Math.round(f * 100) + '%'; }
  // Contributors read one calm sentence. The detail goes to the console, and on screen with ?debug=1.
  function fail(e, extra) {
    var detail = [extra, e && e.message ? e.message : (e || ''), 'room ' + DEPLOY, 'endpoint ' + ENDPOINT].filter(Boolean).join(' — ');
    try { console.error('[suoni-invisibili]', detail); } catch (_) {}
    status('err', DEBUG ? 'DEBUG: ' + detail : 'Non è stato possibile inviare. Il suono è ancora qui: riprova fra un momento.');
  }
  function clock(s) { s = Math.floor(s); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); }
  function canSend() { send.disabled = !(ready && !sent && !busy); }

  /* ---- recording ---- */
  function pickType() {
    var c = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/aac'];
    for (var i = 0; i < c.length; i++) try { if (window.MediaRecorder && MediaRecorder.isTypeSupported(c[i])) return c[i]; } catch (_) {}
    return '';
  }
  function meter() {
    var an = actx.createAnalyser(); an.fftSize = 1024;
    actx.createMediaStreamSource(stream).connect(an);
    var buf = new Float32Array(an.fftSize), sm = 0;
    (function loop() {
      an.getFloatTimeDomainData(buf);
      var s = 0; for (var i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      var v = Math.max(0, Math.min(1, (10 * Math.log10(s / buf.length + 1e-12) + 60) / 50));
      sm = Math.max(v, sm * .9);
      btn.style.setProperty('--lvl', sm.toFixed(3));
      raf = requestAnimationFrame(loop);
    })();
  }
  function micError(err) {
    var n = err && err.name || 'errore';
    var msg = {
      NotAllowedError: 'Il microfono è bloccato. Consentilo dall’icona accanto all’indirizzo, oppure apri questa pagina in Safari o Chrome.',
      NotFoundError: 'Nessun microfono trovato su questo dispositivo.',
      NotReadableError: 'Il microfono è occupato da un’altra app. Chiudila e riprova.',
      SecurityError: 'Il browser blocca il microfono su questa pagina. Aprila in Safari o Chrome.'
    }[n] || 'Il microfono non parte. Prova ad aprire la pagina in Safari o Chrome.';
    status('err', msg + (DEBUG ? ' (' + n + ')' : ''));
  }
  function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      status('err', 'Questo browser non registra. Apri la pagina in Safari o Chrome, oppure scegli un file qui sotto.'); return;
    }
    btn.disabled = true; status('work', '');
    waitHint = setTimeout(function () { status('work', 'Consenti l’uso del microfono nella richiesta del browser.'); }, 2500);
    // No echo cancellation, noise suppression or automatic gain: they are made for speech
    // and would erase exactly the hisses, rustles and breaths this exercise asks for.
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      .then(function (s) {
        clearTimeout(waitHint); status('', '');
        stream = s; chunks = [];
        var type = pickType();
        try { rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined); }
        catch (_) { rec = new MediaRecorder(stream); }
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = finish;
        rec.start(1000);
        try { actx = new (window.AudioContext || window.webkitAudioContext)(); meter(); } catch (_) { /* the halo is decoration */ }
        t0 = Date.now(); btn.classList.add('on'); stage.classList.add('on');
        btn.setAttribute('aria-pressed', 'true'); btn.disabled = false;
        lbl.innerHTML = 'tocca per fermare<span class="t">0:00</span>';
        tick = setInterval(function () {
          var el = (Date.now() - t0) / 1000;
          lbl.lastChild.textContent = clock(el);
          if (el >= RECORD_MAX_S) stop();
        }, 250);
      })
      .catch(function (err) {
        clearTimeout(waitHint); btn.disabled = false;
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        micError(err);
      });
  }
  function stop() { clearInterval(tick); if (rec && rec.state !== 'inactive') rec.stop(); }
  function finish() {
    cancelAnimationFrame(raf); btn.style.setProperty('--lvl', 0);
    if (actx) { try { actx.close(); } catch (_) {} actx = null; }
    stream.getTracks().forEach(function (t) { t.stop(); });
    var dur = (Date.now() - t0) / 1000;
    btn.classList.remove('on'); stage.classList.remove('on'); btn.setAttribute('aria-pressed', 'false');
    lbl.innerHTML = 'registrato<span class="t">' + clock(dur) + '</span>';
    var mt = rec.mimeType || 'audio/webm';
    review(new Blob(chunks, { type: mt }), 'recording.' + (/mp4|aac/.test(mt) ? 'm4a' : 'webm'));
  }

  /* ---- review: convert to WAV now, so what you hear is exactly what is sent ---- */
  function review(b, name) {
    ready = null; readyName = null; sent = false; canSend();
    if (!b.size) { status('err', 'La registrazione è vuota: riprova.'); return; }
    status('work', 'Preparazione…');
    toWav(b).then(function (w) {
      ready = w; readyName = name.replace(/\.[A-Za-z0-9]+$/, '') + '.wav';
    }, function (e) {
      console.warn('[suoni-invisibili] could not convert; the original will be sent', e);
      ready = b; readyName = name;
    }).then(function () {
      if (ready.size > CAP_MB * 1048576) {
        ready = null; status('err', 'Il suono è troppo lungo: registrane uno più breve.'); canSend(); return;
      }
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(ready);
      var a = $('takeaudio'); a.src = url; fixDuration(a);
      $('take').hidden = false;
      status('', 'Riascolta, poi premi invia.');
      canSend();
    });
  }
  // For a WebM that could not be converted: seeking far past the end makes Chrome find its length.
  function fixDuration(a) {
    a.onloadedmetadata = function () {
      if (a.duration === Infinity || isNaN(a.duration)) {
        a.currentTime = 1e101; a.ontimeupdate = function () { a.ontimeupdate = null; a.currentTime = 0; };
      }
    };
  }
  // Mono WAV at 32 kHz: every Mac reads it without ffmpeg (Chrome and Android record WebM).
  var WAV_RATE = 32000;
  function toWav(blob) {
    var Ctx = window.AudioContext || window.webkitAudioContext, ac = new Ctx();
    return blob.arrayBuffer().then(function (ab) {
      return new Promise(function (res, rej) { var p = ac.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });
    }).then(function (buf) {
      try { ac.close(); } catch (_) {}
      var frames = Math.max(1, Math.ceil(buf.duration * WAV_RATE));
      var off = new OfflineAudioContext(1, frames, WAV_RATE);
      var src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
      return off.startRendering();
    }).then(function (rendered) {
      var out = rendered.getChannelData(0), n = out.length, bytes = 44 + n * 2, v = new DataView(new ArrayBuffer(bytes));
      var w = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, WAV_RATE, true); v.setUint32(28, WAV_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      w(36, 'data'); v.setUint32(40, n * 2, true);
      for (var i = 0; i < n; i++) { var x = Math.max(-1, Math.min(1, out[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7FFF, true); }
      return new Blob([v], { type: 'audio/wav' });
    });
  }
  function reset() {
    ready = null; sent = false; $('take').hidden = true; $('takeaudio').removeAttribute('src');
    lbl.innerHTML = 'tocca per<br>registrare'; status('', ''); progress(null); canSend();
  }

  /* ---- sending: same request as add-a-sound.html (POST text/plain, JSON {name, deploy, data}) ---- */
  function b64(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(String(fr.result).split(',')[1]); };
      fr.onerror = function () { rej(new Error('could not read the recording')); };
      fr.readAsDataURL(blob);
    });
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // How many sounds wait in this room: the confirmation used when an answer is lost on the way back.
  function dropCount() {
    return fetch(ENDPOINT + (ENDPOINT.indexOf('?') >= 0 ? '&' : '?') + 'ping=1&deploy=' + encodeURIComponent(DEPLOY), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d || d.ok !== true) throw new Error('drop box unhappy'); return Number(d.waiting || 0); });
  }
  function waitForRise(before, tries) {
    var i = 0;
    function step() {
      if (i++ >= tries) return false;
      return wait(2000).then(dropCount).then(function (n) { return n > before ? true : step(); }, step);
    }
    return step();
  }
  function done() {
    sent = true; progress(1);
    status('ok', 'Arrivato. Il tuo suono è partito verso il mondo lontano: resta in ascolto.');
    lbl.innerHTML = 'inviato<span class="t">✓</span>';
    $('take').hidden = true;
  }
  function settle() {
    if (!sent) progress(null);
    busy = false; btn.disabled = false; $('redo').disabled = false; canSend();
  }
  send.addEventListener('click', function () {
    if (!ready || sent || busy) return;
    if (!ENDPOINT) { fail(null, 'no ENDPOINT in the dropbox-config block'); return; }
    if (location.protocol === 'file:') { fail(null, 'page opened from file:// — browsers block uploads there'); return; }
    busy = true; canSend(); btn.disabled = true; $('redo').disabled = true;
    status('work', 'Invio in corso, non chiudere la pagina…'); progress(.25);
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 120000), before = null;
    // Count BEFORE sending, so a sound that arrives without an answer can still be confirmed.
    dropCount().then(function (n) { before = n; }, function () { before = null; })
      .then(function () { return b64(ready); })
      .then(function (data) {
        progress(.55);
        return fetch(ENDPOINT, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ name: readyName, deploy: DEPLOY, data: data }) });
      })
      .then(function (r) {
        if (!r.ok) { fail(null, 'drop box returned HTTP ' + r.status); return; }
        return r.json().then(function (d) { if (d && d.ok) done(); else fail(null, (d && d.error) || 'drop box replied ok:false'); });
      }, function (e) {
        // The answer did not come back. Nothing is claimed unless the room's count goes up;
        // nothing is re-sent automatically, so a sound never arrives twice.
        if (before === null) { fail(e, e && e.name === 'AbortError' ? 'no answer after 120 s' : 'could not reach the drop box'); return; }
        status('work', 'Controllo che sia arrivato…');
        return waitForRise(before, 6).then(function (ok) { if (ok) done(); else fail(e, 'no answer, and the room count did not change'); });
      })
      .catch(function (e) { fail(e, 'unexpected'); })
      .then(function () { clearTimeout(timer); settle(); });
  });

  /* ---- wiring ---- */
  btn.addEventListener('click', function () {
    if (rec && rec.state === 'recording') { stop(); return; }
    if (ready && !sent && !confirm('Cancellare questa registrazione e farne una nuova?')) return;
    reset(); start();
  });
  $('redo').addEventListener('click', function () { if (confirm('Cancellare questa registrazione?')) reset(); });
  $('file').addEventListener('change', function (e) {
    var f = e.target.files[0]; e.target.value = '';
    if (!f || (rec && rec.state === 'recording')) return;
    lbl.innerHTML = 'file scelto<span class="t">♪</span>';
    review(f, f.name || 'sound');
  });
  window.addEventListener('beforeunload', function (e) {
    if (busy || (ready && !sent) || (rec && rec.state === 'recording')) { e.preventDefault(); e.returnValue = ''; }
  });
  if (DEBUG) status('work', 'DEBUG: room ' + DEPLOY + (ENDPOINT ? '' : ' — NO ENDPOINT'));
})();
