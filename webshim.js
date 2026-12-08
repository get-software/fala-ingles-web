/* Versão para navegador: oferece a mesma ponte do app Android (window.AndroidBridge)
   usando a voz, o microfone e a internet do próprio navegador. */
(function () {
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var synth = window.speechSynthesis;
  var call = function (fn, a, b) { if (window[fn]) window[fn](a, b); };

  /* ---- Voz ---- */
  var voices = [];
  function loadVoices() { try { voices = synth ? synth.getVoices() : []; } catch (e) { voices = []; } }
  loadVoices();
  if (synth && 'onvoiceschanged' in synth) synth.onvoiceschanged = loadVoices;
  function pickVoice(lang) {
    var want = lang.toLowerCase().indexOf('pt') === 0 ? 'pt' : 'en';
    var list = voices.filter(function (v) { return (v.lang || '').toLowerCase().indexOf(want) === 0; });
    var pref = want === 'pt' ? /pt[-_]br/i : /en[-_]us/i;
    return list.filter(function (v) { return pref.test(v.lang); })[0] || list[0] || null;
  }
  var currentId = null;

  /* ---- Microfone ---- */
  var rec = null, gotFinal = false;

  window.AndroidBridge = {
    ttsAvailable: function () { return !!synth; },
    dictationAvailable: function () { return !!SR; },

    speak: function (id, text, rate, lang) {
      if (!synth) { call('__ttsDone', id, 'error'); return; }
      if (currentId) { var old = currentId; currentId = null; call('__ttsDone', old, 'stopped'); }
      synth.cancel();
      var u = new SpeechSynthesisUtterance(String(text));
      lang = String(lang || 'en');
      u.lang = lang.toLowerCase().indexOf('pt') === 0 ? 'pt-BR' : 'en-US';
      var v = pickVoice(lang); if (v) u.voice = v;
      u.rate = Math.max(0.6, Math.min(1.4, Number(rate) || 1));
      currentId = id;
      var done = function (r) { if (currentId === id) { currentId = null; call('__ttsDone', id, r); } };
      u.onstart = function () { call('__ttsState', 'speaking', id); };
      u.onend = function () { done('ok'); };
      u.onerror = function (e) { done(e && e.error === 'interrupted' ? 'stopped' : 'error'); };
      setTimeout(function () { synth.speak(u); }, 30);
    },
    stopSpeaking: function () {
      if (!synth) return;
      if (currentId) { var old = currentId; currentId = null; call('__ttsDone', old, 'stopped'); }
      synth.cancel();
    },

    startListening: function (lang) {
      if (!SR) { call('__dict', 'state', 'idle'); return; }
      if (synth && synth.speaking) { window.AndroidBridge.stopSpeaking(); }
      try { if (rec) rec.abort(); } catch (e) {}
      rec = new SR();
      rec.lang = String(lang || 'en-US').toLowerCase().indexOf('pt') === 0 ? 'pt-BR' : 'en-US';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      gotFinal = false;
      var r = rec;
      r.onstart = function () { call('__dict', 'state', 'listening'); };
      r.onresult = function (ev) {
        var interim = '', fin = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          var t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) fin += t; else interim += t;
        }
        if (fin) { gotFinal = true; call('__dict', 'final', fin.trim()); }
        else if (interim) call('__dict', 'partial', interim.trim());
      };
      r.onerror = function (ev) {
        if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) call('__dict', 'denied', '');
      };
      r.onend = function () { if (rec === r) rec = null; call('__dict', 'state', 'idle'); };
      try { r.start(); } catch (e) { rec = null; call('__dict', 'state', 'idle'); }
    },
    stopListening: function () { try { if (rec) rec.stop(); } catch (e) {} },

    /* ---- Sair ---- */
    closeApp: function () {
      try { window.close(); } catch (e) {}
      setTimeout(function () {
        var t = document.getElementById('toast');
        if (!t) return;
        t.textContent = 'Seu progresso está salvo. Para sair, use o botão Início ou Voltar do celular, ou feche a aba.';
        t.className = 'toast on big';
        setTimeout(function () { t.className = 'toast'; }, 5000);
        var cb = document.getElementById('closeApp');
        if (cb) { cb.classList.remove('arm'); cb.textContent = '✕ Fechar'; }
      }, 400);
    },

    /* ---- Internet (IA) ---- */
    request: function (id, method, url, headersJson, body) {
      var h = {};
      try { h = JSON.parse(headersJson || '{}'); } catch (e) {}
      if (/api\.anthropic\.com/.test(url)) h['anthropic-dangerous-direct-browser-access'] = 'true';
      var opt = { method: method, headers: h };
      if (body && method !== 'GET') opt.body = body;
      fetch(url, opt).then(function (res) {
        return res.text().then(function (t) { return { status: res.status, body: t }; });
      }).catch(function (e) {
        return { status: 0, body: String(e && e.message || e) };
      }).then(function (o) { call('__askDone', id, JSON.stringify(o)); });
    }
  };
})();
