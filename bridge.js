/* Liga o app às funções do Android: IA (Google Gemini ou Anthropic), voz e microfone.
   Expõe window.claude.use(nome) com a mesma forma que a versão web usa. */
(function () {
  var A = window.AndroidBridge;
  if (!A) return;

  var cfg = function () {
    if (window.__fiApi && window.__fiApi.key) return window.__fiApi;
    try { return JSON.parse(localStorage.getItem('fi_api') || '{}') || {}; } catch (e) { return {}; }
  };

  /* ---- IA (Google Gemini ou Anthropic Claude) ---- */
  var seq = 0, pend = {};
  window.__askDone = function (id, res) { var p = pend[id]; if (p) { delete pend[id]; p(res); } };
  var TIMEOUT = 35000;
  function progress(t) { try { if (typeof window.__fiProgress === 'function') window.__fiProgress(t); } catch (e) {} }
  function http(method, url, headers, body) {
    return new Promise(function (r) {
      var id = 'a' + (++seq), done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true; delete pend[id];
        r(JSON.stringify({ status: -1, body: 'O servidor da IA não respondeu em ' + (TIMEOUT / 1000) + ' segundos.' }));
      }, TIMEOUT);
      pend[id] = function (t) { if (done) return; done = true; clearTimeout(timer); r(t); };
      try { A.request(id, method, url, JSON.stringify(headers || {}), body ? JSON.stringify(body) : ''); }
      catch (e) { done = true; clearTimeout(timer); delete pend[id]; r(JSON.stringify({ status: 0, body: String(e && e.message || e) })); }
    }).then(function (t) { try { return JSON.parse(t); } catch (e) { return { status: 0, body: 'resposta ilegível' }; } });
  }
  function errFrom(res) {
    var msg = '';
    try { msg = JSON.parse(res.body).error.message || ''; } catch (e) { msg = res.body || ''; }
    var code = res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid|invalid x-api-key/i.test(msg) ? 'bad_key'
      : res.status === 429 || res.status === 529 ? 'rate_limited'
      : /credit|billing/i.test(msg) ? 'no_credit'
      : res.status === -1 ? 'timeout'
      : res.status === 0 ? 'offline' : 'error';
    return { code: code, message: msg, status: res.status };
  }
  var GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
  function verOf(name) { var m = name.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; }
  async function listGemini(key, fast) {
    progress('buscando os modelos do Google…');
    var res = await http('GET', GBASE + 'models?pageSize=200', { 'x-goog-api-key': key });
    if (res.status !== 200) throw errFrom(res);
    var list = (JSON.parse(res.body).models || []).filter(function (m) {
      var n = m.name || '';
      return (m.supportedGenerationMethods || []).indexOf('generateContent') > -1 &&
        (/gemini-[\d.]+-flash/.test(n) || /gemini-flash(-lite)?-latest/.test(n)) &&
        !/image|tts|audio|live|embedding|thinking-exp|computer/.test(n);
    }).map(function (m) { return m.name; });
    list.sort(function (a, b) {
      var al = /latest/.test(a) ? 1 : 0, bl = /latest/.test(b) ? 1 : 0;
      if (al !== bl) return al - bl;
      var pa = /preview|exp/.test(a) ? 1 : 0, pb = /preview|exp/.test(b) ? 1 : 0;
      if (pa !== pb) return pa - pb;
      var la = /lite/.test(a) ? 1 : 0, lb = /lite/.test(b) ? 1 : 0;
      if (la !== lb) return fast ? lb - la : la - lb;
      return verOf(b) - verOf(a);
    });
    if (!list.length) throw { code: 'error', message: 'Nenhum modelo Gemini disponível para esta chave.' };
    return list;
  }
  function jsonOk(t) { try { var a = t.indexOf('{'), b = t.lastIndexOf('}'); JSON.parse(t.slice(a, b + 1)); return true; } catch (e) { return false; } }
  async function askGoogle(c, messages) {
    var contents = messages.map(function (m) { return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }; });
    var fast = c.gspeed !== 'quality';
    if (c.gsortv !== 2) { c.gsortv = 2; c.gmodel = ''; save(c); }
    c.nothink = c.nothink || {};
    var tried = [], all = null, lastErr = null, timeouts = 0;
    for (var i = 0; i < 5; i++) {
      var model = (i === 0 && c.gmodel) ? c.gmodel : null;
      if (!model) {
        if (!all) all = await listGemini(c.key, fast);
        model = all.filter(function (m) { return tried.indexOf(m) < 0; })[0];
        if (!model) break;
      }
      if (tried.indexOf(model) > -1) continue;
      tried.push(model);
      progress('perguntando ao ' + model.replace('models/', '') + '…');
      var gen = { responseMimeType: 'application/json', maxOutputTokens: 4096, temperature: 0.8 };
      var useThink = !c.nothink[model];
      if (useThink) gen.thinkingConfig = { thinkingLevel: 'low' };
      var res = await http('POST', GBASE + model + ':generateContent', { 'x-goog-api-key': c.key, 'content-type': 'application/json' },
        { contents: contents, generationConfig: gen });
      if (useThink && res.status === 400 && /thinking/i.test(res.body || '')) {
        c.nothink[model] = true; save(c);
        delete gen.thinkingConfig;
        res = await http('POST', GBASE + model + ':generateContent', { 'x-goog-api-key': c.key, 'content-type': 'application/json' },
          { contents: contents, generationConfig: gen });
      }
      if (res.status === 200) {
        var j = {}; try { j = JSON.parse(res.body); } catch (e) {}
        var cand = (j.candidates || [])[0];
        var text = cand && cand.content ? (cand.content.parts || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('') : '';
        if (text && jsonOk(text)) {
          if (c.gmodel !== model) { c.gmodel = model; save(c); }
          return { text: text, truncated: false };
        }
        var why = cand ? (cand.finishReason || 'sem texto') : (j.promptFeedback && j.promptFeedback.blockReason) || 'sem resposta';
        lastErr = { code: 'error', message: model.replace('models/', '') + ': resposta incompleta (' + why + ')' };
        continue;
      }
      var e = errFrom(res);
      if (e.code === 'bad_key' || e.code === 'offline') throw e;
      if (e.code === 'timeout') { timeouts = (timeouts || 0) + 1; if (timeouts >= 2) throw e; }
      e.message = model.replace('models/', '') + ' (' + res.status + '): ' + e.message;
      lastErr = e;
      if (c.gmodel === model) { c.gmodel = ''; save(c); }
    }
    throw lastErr || { code: 'error', message: 'Nenhum modelo respondeu.' };
  }
  async function askAnthropic(c, messages) {
    progress('perguntando ao Claude…');
    var res = await http('POST', 'https://api.anthropic.com/v1/messages',
      { 'x-api-key': c.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      { model: c.model || 'claude-haiku-5-5', max_tokens: 1200, messages: messages });
    if (res.status !== 200) throw errFrom(res);
    var j = JSON.parse(res.body);
    var text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
    return { text: text, truncated: j.stop_reason === 'max_tokens' };
  }
  function save(c) { window.__fiApi = c; try { localStorage.setItem('fi_api', JSON.stringify(c)); } catch (e) {} }
  async function sample(input) {
    var c = cfg();
    if (!c.key) throw { code: 'no_key', message: 'Sem chave da API' };
    var messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    return (c.provider || 'anthropic') === 'google' ? askGoogle(c, messages) : askAnthropic(c, messages);
  }

  /* ---- Voz ---- */
  var tseq = 0, tp = {}, ttsCbs = [], rate = 1;
  window.__ttsState = function () { ttsCbs.forEach(function (f) { f({ state: 'speaking' }); }); };
  window.__ttsDone = function (id, r) {
    var p = tp[id];
    if (p) { delete tp[id]; if (r === 'ok') p.res(); else p.rej({ code: r }); }
    if (!Object.keys(tp).length) ttsCbs.forEach(function (f) { f({ state: 'idle', reason: r }); });
  };
  var tts = {
    speak: function (text, o) {
      o = o || {};
      var id = 't' + (++tseq);
      return new Promise(function (res, rej) { tp[id] = { res: res, rej: rej }; A.speak(id, String(text), o.rate || rate, String(o.language || 'en')); });
    },
    stop: function () { A.stopSpeaking(); },
    setRate: function (r) { rate = r; },
    onState: function (f) { ttsCbs.push(f); }
  };

  /* ---- Microfone ---- */
  var dc = { p: [], f: [], s: [] };
  window.__dict = function (k, t) {
    if (k === 'partial') dc.p.forEach(function (f) { f({ text: t }); });
    else if (k === 'final') dc.f.forEach(function (f) { f({ text: t }); });
    else if (k === 'state') dc.s.forEach(function (f) { f({ state: t, reason: 'stopped' }); });
    else if (k === 'denied') dc.s.forEach(function (f) { f({ state: 'idle', reason: 'not_granted' }); });
  };
  var dictation = {
    start: function (o) { A.startListening(String((o && o.language) || 'en-US')); return Promise.resolve(); },
    stop: function () { A.stopListening(); return Promise.resolve(); },
    onPartial: function (f) { dc.p.push(f); },
    onFinal: function (f) { dc.f.push(f); },
    onState: function (f) { dc.s.push(f); }
  };

  var caps = { sample: sample, tts: tts, dictation: A.dictationAvailable() ? dictation : null };
  window.claude = { use: function (n) { return Promise.resolve(caps[n] || null); } };
})();
