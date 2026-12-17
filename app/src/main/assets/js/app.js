/* Saathi — application core (calm-minimal shell).
   Tabs: Chat · Chats · Models · Settings, with the provider detail and the export
   screen as pushed pages. Conversation logic, streaming, providers and i18n are
   unchanged; only the presentation layer is new. */
(function () {
  var P = window.SaathiProviders;
  var MD = window.SaathiMarkdown;
  var I = window.SaathiI18n;
  var T = window.SaathiTree;
  var nodeById = T.nodeById;
  var childrenOf = T.childrenOf;
  var siblingsOf = T.siblingsOf;
  var activePath = T.activePath;
  var deepestLast = T.deepestLast;

  /* ---------------- persistence ---------------- */
  function readStore(key, def) {
    try {
      var s = window.Android ? window.Android.readStore(key) : (localStorage.getItem(key) || '');
      if (!s) return def;
      return JSON.parse(s);
    } catch (e) { return def; }
  }
  function writeStore(key, val) {
    var s = JSON.stringify(val);
    if (window.Android) window.Android.writeStore(key, s);
    else localStorage.setItem(key, s);
  }

  /* ---------------- helpers ---------------- */
  function $(id) { return document.getElementById(id); }
  function t(k) { return I.t(k); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function esc(s) { return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  var ICON = (window.SaathiIcons && window.SaathiIcons.svg) || function () { return ''; };
  var raf = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : function (fn) { fn(); };
  function icEl(name, size, cls) {
    var s = mk('span', cls || 'ico');
    s.innerHTML = ICON(name, size || 20);
    return s;
  }
  function actBtn(iconName, label, extra) {
    var b = mk('button', 'act' + (extra ? ' ' + extra : ''));
    b.appendChild(icEl(iconName, 15, 'act-ico'));
    b.appendChild(mk('span', 'act-label', label));
    return b;
  }
  function loadMoreRow(onClick) {
    var b = mk('button', 'load-more');
    b.appendChild(icEl('refresh', 15, 'load-ico'));
    b.appendChild(mk('span', null, t('nav.loadMore')));
    b.addEventListener('click', onClick);
    return b;
  }
  function fmtDate(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }
  function dayGroup(ts) {
    var d = new Date(ts);
    var now = new Date();
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff <= 0) return t('chats.today');
    if (diff === 1) return t('chats.yesterday');
    return t('chats.earlier');
  }
  function msgCount(c) {
    return activePath(c).filter(function (n) { return n.role !== 'system'; }).length;
  }
  function msgLabel(c) {
    var n = msgCount(c);
    return n + ' ' + (n === 1 ? t('chats.message') : t('chats.messages'));
  }
  function branchCount(c) {
    var max = 1;
    (c.nodes || []).forEach(function (n) {
      var s = siblingsOf(c, n).length;
      if (s > max) max = s;
    });
    return max;
  }
  function typingHtml() { return '<span class="typing"><i></i><i></i><i></i></span>'; }
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 1800);
  }
  /* Wrap fenced code blocks with a language bar + Copy, matching the design. */
  function decorate(html) {
    if (!html) return html;
    return html.replace(
      /<pre><button class="code-copy" data-code="([^"]*)">copy<\/button><code class="lang-([^"]*)">([\s\S]*?)<\/code><\/pre>/g,
      function (m, code, lang, body) {
        var label = (lang && lang !== 'text' && lang !== 'code' && lang !== 'plain') ? lang : '';
        return '<div class="code"><div class="code-head"><span class="code-lang">' + esc(label) +
          '</span><button class="code-copy" data-code="' + code + '">' + ICON('copy', 14) +
          '<span>' + esc(t('chat.copy')) + '</span></button></div><pre><code>' + body + '</code></pre></div>';
      });
  }

  var DEFAULT_SETTINGS = {
    theme: 'system',
    accent: '#0E6B5B',
    fontSize: 15,
    language: 'system',
    providers: [],
    activeProviderId: null,
    activeModel: null,
    systemPrompt: ''
  };

  var state = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    convs: [],
    currentId: null,
    streaming: false,
    activeCall: null,
    attachments: [],
    sysLocale: 'en',
    listLimit: 10,
    view: null,
    providerId: null,
    exportSel: {},
    exportLimit: 10,
    langExpanded: false
  };

  var ACCENTS = ['#0E6B5B', '#1A73E8', '#7C4DFF', '#D81B60', '#E8710A', '#00897B', '#5D4037', '#455A64'];
  var INDIAN_LANGS = [
    { code: 'as', name: 'অসমীয়া' },
    { code: 'bn', name: 'বাংলা' },
    { code: 'gu', name: 'ગુજરાતી' },
    { code: 'hi', name: 'हिन्दी' },
    { code: 'kn', name: 'ಕನ್ನಡ' },
    { code: 'ml', name: 'മലയാളം' },
    { code: 'mr', name: 'मराठी' },
    { code: 'ne', name: 'नेपाली' },
    { code: 'or', name: 'ଓଡ଼ିଆ' },
    { code: 'pa', name: 'ਪੰਜਾਬੀ' },
    { code: 'sa', name: 'संस्कृतम्' },
    { code: 'ta', name: 'தமிழ்' },
    { code: 'te', name: 'తెలుగు' }
  ];

  /* ---------------- theming / i18n ---------------- */
  /* ---------------- theming / i18n ---------------- */
  function resolvedTheme() {
    if (state.settings.theme === 'light') return 'light';
    if (state.settings.theme === 'dark') return 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function hexToRgb(hex) {
    var h = (hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n) || h.length !== 6) return { r: 14, g: 107, b: 91 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function mixWhite(c, amount) {
    return {
      r: Math.round(c.r + (255 - c.r) * amount),
      g: Math.round(c.g + (255 - c.g) * amount),
      b: Math.round(c.b + (255 - c.b) * amount)
    };
  }
  function applyTheme() {
    var root = document.documentElement;
    var dark = resolvedTheme() === 'dark';
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    var accent = state.settings.accent || '#0E6B5B';
    var c = hexToRgb(accent);
    var lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
    var text = dark ? mixWhite(c, 0.42) : c;
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-ink', lum > 0.62 ? '#101413' : '#ffffff');
    root.style.setProperty('--accent-text', 'rgb(' + text.r + ',' + text.g + ',' + text.b + ')');
    root.style.setProperty('--accent-soft', 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + (dark ? '.16' : '.09') + ')');
    root.style.setProperty('--accent-line', 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + (dark ? '.45' : '.30') + ')');
    root.style.setProperty('--fs', state.settings.fontSize + 'px');
  }
  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (e) {
      var v = t(e.getAttribute('data-i18n'));
      if (v) e.textContent = v;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(function (e) {
      e.setAttribute('placeholder', t(e.getAttribute('data-i18n-ph')));
    });
    document.querySelectorAll('[data-i18n-title]').forEach(function (e) {
      e.setAttribute('title', t(e.getAttribute('data-i18n-title')));
    });
  }
  function currentLang() {
    if (state.settings.language && state.settings.language !== 'system') return state.settings.language;
    var code = (state.sysLocale || 'en').split(/[-_]/)[0].toLowerCase();
    return code;
  }
  function refreshLang() {
    I.setLanguage(currentLang());
    applyI18n();
  }

  function newConv() {
    var c = {
      id: uid(),
      title: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      systemPrompt: '',
      providerId: null,
      model: null,
      nodes: [],
      leafId: null
    };
    state.convs.unshift(c);
    state.currentId = c.id;
    return c;
  }
  function convById(id) {
    for (var i = 0; i < state.convs.length; i++) if (state.convs[i].id === id) return state.convs[i];
    return null;
  }
  function currentConv() { return convById(state.currentId); }
  function addNode(c, parentId, role, content) {
    var n = { id: uid(), parentId: parentId || null, role: role, content: content || '', ts: Date.now() };
    c.nodes.push(n);
    c.leafId = n.id;
    c.updatedAt = Date.now();
    return n;
  }
  function saveConvs() { writeStore('conversations', state.convs); }
  function saveSettings() { writeStore('settings', state.settings); }

  /* ---------------- drawer ---------------- */
  function exportPayload(chats) {
    return {
      app: 'Saathi',
      schema: 1,
      exportedAt: new Date().toISOString(),
      chatCount: chats.length,
      chats: chats.map(function (c) {
        var path = activePath(c).filter(function (n) { return n.role !== 'system'; });
        return {
          id: c.id,
          title: c.title || '',
          createdAt: c.createdAt || null,
          updatedAt: c.updatedAt || null,
          providerId: c.providerId || null,
          model: c.model || null,
          systemPrompt: c.systemPrompt || '',
          messages: path.map(function (n) {
            var m = { role: n.role, content: n.content || '', ts: n.ts || null };
            if (n.model) m.model = n.model;
            if (n.attachments && n.attachments.length) {
              m.attachments = n.attachments.map(function (a) {
                var o = { kind: a.kind, name: a.name || '', mime: a.mime || '' };
                if (a.size != null) o.size = a.size;
                if (a.kind === 'text' && typeof a.text === 'string') o.text = a.text;
                return o;
              });
            }
            return m;
          })
        };
      })
    };
  }

  function effectiveProvider(c) {
    var pid = (c && c.providerId) || state.settings.activeProviderId;
    var list = state.settings.providers || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === pid) return list[i];
    return list[0] || null;
  }
  function effectiveModel(c) {
    return (c && c.model) || state.settings.activeModel || (effectiveProvider(c) ? (effectiveProvider(c).models || [])[0] : null);
  }

  function contextMessages(c) {
    var path = activePath(c);
    var out = [];
    // char budget, keep most recent
    var budget = 24000;
    for (var i = path.length - 1; i >= 0; i--) {
      var n = path[i];
      if (n.role === 'system') continue;
      var hasAtt = n.attachments && n.attachments.length;
      if (!n.content && !hasAtt) continue;
      budget -= (n.content || '').length;
      if (budget < 0 && out.length) break;
      var m = { role: n.role, content: n.content || '' };
      if (hasAtt) m.attachments = n.attachments;
      out.unshift(m);
    }
    return out;
  }

  function systemPromptFor(c) {
    return (c && c.systemPrompt) || state.settings.systemPrompt || '';
  }

  function sendMessage(text) {
    text = (text || '').trim();
    if (state.streaming) return;
    var atts = state.attachments.slice();
    if (!text && !atts.length) return;
    var c = currentConv() || newConv();
    var parent = c.leafId;
    var node = addNode(c, parent, 'user', text);
    if (atts.length) node.attachments = atts;
    state.attachments = [];
    renderAttachBar();
    if (!c.title) {
      var seed = text || (atts.length ? (atts[0].name || '') : '');
      c.title = seed.length > 40 ? seed.slice(0, 40) + '…' : seed;
    }
    saveConvs();
    renderAll();
    runAssistant(c);
  }

  function runAssistant(c) {
    var provider = effectiveProvider(c);
    var model = effectiveModel(c);
    if (!provider) { toast(t('error.noProvider')); return; }
    if (!model) { toast(t('error.noModel')); return; }
    if (provider.type !== 'ollama' && !provider.apiKey) { toast(t('error.noKey')); return; }

    var parent = c.leafId;
    var node = addNode(c, parent, 'assistant', '');
    node.model = model;
    c.providerId = provider.id;
    c.model = model;
    renderAll();

    var msgs = contextMessages(c);
    var req = P.buildChat(provider, model, msgs, systemPromptFor(c), true);
    var parser = P.createStreamParser(provider);
    var callId = 'c' + uid();
    state.streaming = true;
    state.activeCall = callId;
    setComposerState(true);

    window.__saathiStream = { node: node, c: c, callId: callId, parser: parser, rendered: false };

    window.Android.httpStart(callId, 'POST', req.url, JSON.stringify(req.headers), req.body, true);
  }

  function appendToStreaming(text, reasoning) {
    var s = window.__saathiStream;
    if (!s) return;
    if (text) s.node.content += text;
    var el = document.querySelector('.msg[data-id="' + s.node.id + '"] .bubble-text');
    if (el) {
      el.innerHTML = decorate(MD.render(s.node.content)) || '<span class="typing"><i></i><i></i><i></i></span>';
      scrollBottom();
    }
  }

  function finishStreaming() {
    var s = window.__saathiStream;
    if (!s) return;
    s.c.updatedAt = Date.now();
    saveConvs();
    state.streaming = false;
    state.activeCall = null;
    window.__saathiStream = null;
    setComposerState(false);
    renderAll();
  }

  function regenerate(c, node) {
    if (state.streaming) return;
    // new assistant sibling under the same user parent
    var parentId = node.parentId;
    var parentNode = nodeById(c, parentId);
    if (!parentNode) return;
    // temporarily make the user parent the leaf so addNode attaches correctly
    c.leafId = parentId;
    runAssistant(c);
  }

  function editMessage(c, node) {
    openEditorSheet(t('edit.title'), function (body) {
      var f = field(body, t('msg.you'), 'textarea', node.content);
      return function () {
        var val = f.value.trim();
        if (!val) return;
        // new sibling user node with same parent
        var parentId = node.parentId;
        var nn = addNode(c, parentId, 'user', val);
        saveConvs();
        renderAll();
        runAssistant(c);
      };
    });
  }

  /* ---------------- native stream callbacks ---------------- */
  window.__saathiHttpStatus = function (callId, status) { };
  window.__saathiHttpChunk = function (callId, chunk) {
    var s = window.__saathiStream;
    if (!s || s.callId !== callId) return;
    var events = s.parser.push(chunk);
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.error) { toast(ev.error); continue; }
      if (ev.text || ev.reasoning) appendToStreaming(ev.text, ev.reasoning);
      if (ev.done) { /* final content may still arrive in same batch */ }
    }
  };
  window.__saathiHttpDone = function (callId) {
    var s = window.__saathiStream;
    if (!s || s.callId !== callId) return;
    finishStreaming();
  };
  window.__saathiHttpError = function (callId, msg) {
    var s = window.__saathiStream;
    if (!s || s.callId !== callId) return;
    toast(t('error.title') + ': ' + msg);
    finishStreaming();
  };
  window.__saathiHttpResult = function (callId, status, body) {
    if (window.__saathiPending && window.__saathiPending[callId]) {
      window.__saathiPending[callId](status, body);
      delete window.__saathiPending[callId];
    }
  };

  function httpResult(method, url, headers, body, cb) {
    var callId = 'r' + uid();
    window.__saathiPending = window.__saathiPending || {};
    window.__saathiPending[callId] = cb;
    window.Android.httpStart(callId, method, url, JSON.stringify(headers || {}), body || '', false);
  }

  function stopStreaming() {
    if (state.activeCall) window.Android.httpCancel(state.activeCall);
    var s = window.__saathiStream;
    if (s) { s.c.updatedAt = Date.now(); saveConvs(); }
    state.streaming = false;
    state.activeCall = null;
    window.__saathiStream = null;
    setComposerState(false);
    renderAll();
  }

  function setComposerState(streaming) {
    $('sendBtn').classList.toggle('hidden', streaming);
    $('stopBtn').classList.toggle('hidden', !streaming);
    $('input').disabled = false;
  }

  /* ---------------- attachments ---------------- */
  var MAX_IMAGE_BYTES = 6 * 1024 * 1024;
  var MAX_TEXT_CHARS = 200000;

  function isTextFile(file) {
    if (file.type && file.type.indexOf('text/') === 0) return true;
    var n = (file.name || '').toLowerCase();
    return /\.(txt|md|markdown|json|csv|log|js|jsx|ts|tsx|py|java|kt|kts|xml|html|htm|css|scss|yml|yaml|sh|bash|sql|ini|toml|c|cpp|cc|h|hpp|rb|go|rs|php|env|conf|cfg|properties)$/.test(n);
  }
  function readAsDataUrl(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = rej;
      r.readAsDataURL(file);
    });
  }
  function readAsText(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = rej;
      r.readAsText(file);
    });
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var jobs = [];
    var rejected = false;
    files.forEach(function (f) {
      if (f.type && f.type.indexOf('image/') === 0) {
        if (f.size > MAX_IMAGE_BYTES) { rejected = true; return; }
        jobs.push(readAsDataUrl(f).then(function (url) {
          state.attachments.push({ kind: 'image', name: f.name || 'image', mime: f.type || 'image/png', dataUrl: url, size: f.size });
        }));
      } else if (isTextFile(f)) {
        jobs.push(readAsText(f).then(function (txt) {
          if (txt.length > MAX_TEXT_CHARS) txt = txt.slice(0, MAX_TEXT_CHARS) + '\n\u2026(truncated)';
          state.attachments.push({ kind: 'text', name: f.name || 'file', mime: f.type || 'text/plain', text: txt, size: f.size });
        }));
      } else {
        rejected = true;
      }
    });
    Promise.all(jobs).then(function () {
      renderAttachBar();
      if (rejected) toast(t('chat.attachUnsupported'));
    });
  }

  function renderAttachBar() {
    var bar = $('attachBar');
    bar.innerHTML = '';
    if (!state.attachments.length) {
      bar.classList.add('hidden');
      updateAttachHint();
      return;
    }
    bar.classList.remove('hidden');
    state.attachments.forEach(function (a, i) {
      var chip = mk('div', 'attach-chip');
      if (a.kind === 'image') {
        var im = mk('img'); im.src = a.dataUrl; im.alt = a.name;
        chip.appendChild(im);
      } else {
        chip.appendChild(icEl('file', 18, 'di'));
      }
      chip.appendChild(mk('span', 'ac-name', a.name));
      var rm = mk('button', 'ac-rm');
      rm.innerHTML = ICON('close', 15);
      rm.addEventListener('click', function () {
        state.attachments.splice(i, 1);
        renderAttachBar();
      });
      chip.appendChild(rm);
      bar.appendChild(chip);
    });
    updateAttachHint();
  }

  function updateAttachHint() {
    var hint = $('attachHint');
    var hasImg = state.attachments.some(function (a) { return a.kind === 'image'; });
    if (!state.attachments.length) {
      hint.classList.add('hidden'); hint.textContent = '';
      return;
    }
    var c = currentConv();
    var model = (c && c.model) || state.settings.activeModel || '';
    if (hasImg && !P.isVisionModel(model)) {
      hint.textContent = t('chat.visionHint');
      hint.classList.add('warn');
      hint.classList.remove('hidden');
    } else {
      hint.classList.add('hidden');
      hint.textContent = '';
    }
  }

  function clearAttachments() {
    if (!state.attachments.length) return;
    state.attachments = [];
    renderAttachBar();
  }

  /* ---------------- generic editor overlay ---------------- */
  function field(parent, label, type, value, placeholder) {
    var wrap = mk('div', 'field');
    if (label) wrap.appendChild(mk('label', null, label));
    var inp;
    if (type === 'textarea') { inp = mk('textarea'); inp.value = value || ''; }
    else if (type === 'select') { inp = mk('select'); }
    else { inp = mk('input'); inp.type = type; inp.value = value || ''; }
    if (placeholder) inp.placeholder = placeholder;
    wrap.appendChild(inp);
    parent.appendChild(wrap);
    return inp;
  }

  /* ---------------- navigation ---------------- */
  var TABS = ['chat', 'chats', 'models', 'settings'];
  var PUSHED = ['provider', 'export'];

  function setView(v) {
    if (state.view === v) { refreshView(v); renderTopbar(); renderTabbar(); return; }
    PUSHED.forEach(function (k) {
      if (k !== v) {
        var el = $('view-' + k);
        if (el && !el.classList.contains('hidden')) {
          el.classList.remove('open');
          setTimeout(function () { if (state.view !== k) el.classList.add('hidden'); }, 230);
        }
      }
    });
    TABS.forEach(function (k) { $('view-' + k).classList.toggle('hidden', k !== v); });
    state.view = v;
    if (PUSHED.indexOf(v) >= 0) {
      var el2 = $('view-' + v);
      el2.classList.remove('hidden');
      raf(function () { el2.classList.add('open'); });
    }
    renderTopbar();
    renderTabbar();
    refreshView(v);
  }

  function refreshView(v) {
    if (v === 'chat') renderMessages();
    else if (v === 'chats') renderChats();
    else if (v === 'models') renderModels();
    else if (v === 'settings') renderPrefs();
    else if (v === 'provider') renderProviderPage();
    else if (v === 'export') renderExport();
  }

  function renderTopbar() {
    var v = state.view;
    var title = t('app.name');
    var chip = false, back = false, close = false, more = true;
    if (v === 'chat') {
      var c = currentConv();
      title = (c && c.title) ? c.title : t('app.name');
      chip = true;
    } else if (v === 'chats') { title = t('nav.chats'); }
    else if (v === 'models') { title = t('models.title'); }
    else if (v === 'settings') { title = t('prefs.title'); }
    else if (v === 'provider') {
      var p = providerById(state.providerId);
      title = p ? p.name : t('providers.add');
      back = true;
    } else if (v === 'export') { title = t('export.title'); close = true; more = false; }
    $('topTitle').textContent = title;
    $('backBtn').classList.toggle('hidden', !back);
    $('closePageBtn').classList.toggle('hidden', !close);
    $('moreBtn').classList.toggle('hidden', !more);
    $('modelChip').classList.toggle('hidden', !chip);
    if (chip) updateModelChip();
  }

  function renderTabbar() {
    var active = state.view;
    if (active === 'provider') active = 'models';
    if (active === 'export') active = 'chats';
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === active);
    });
  }

  function updateModelChip() {
    var c = currentConv();
    var m = (c && c.model) || state.settings.activeModel;
    $('modelChipText').textContent = m || t('models.choose');
    $('modelChip').classList.toggle('is-empty', !m);
  }

  function openModelPicker() {
    var items = [];
    (state.settings.providers || []).forEach(function (p) {
      (p.models || []).forEach(function (m) {
        var sel = state.settings.activeProviderId === p.id && state.settings.activeModel === m;
        items.push({
          icon: sel ? 'check' : 'layers', label: m,
          action: function () {
            state.settings.activeProviderId = p.id;
            state.settings.activeModel = m;
            var c = currentConv();
            if (c) { c.providerId = p.id; c.model = m; saveConvs(); }
            saveSettings(); renderAll(); updateAttachHint();
          }
        });
      });
    });
    if (!items.length) { toast(t('error.noModel')); setView('models'); return; }
    openSheet(items, t('models.choose'));
  }

  function newChat() {
    newConv();
    saveConvs();
    clearAttachments();
    state.view = null;
    setView('chat');
    renderAll();
    $('input').focus();
  }

  function openChat(id) {
    state.currentId = id;
    clearAttachments();
    setView('chat');
    renderAll();
  }

  /* ---------------- chats tab ---------------- */
  function renderChats() {
    var list = $('chatList');
    list.innerHTML = '';
    if (!state.convs.length) {
      list.appendChild(mk('div', 'empty-line', t('chats.empty')));
      return;
    }
    var sorted = state.convs.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    var shown = sorted.slice(0, state.listLimit);
    var lastGroup = null;
    shown.forEach(function (c) {
      var g = dayGroup(c.updatedAt);
      if (g !== lastGroup) { list.appendChild(mk('div', 'group-title', g)); lastGroup = g; }
      var row = mk('div', 'row' + (c.id === state.currentId ? ' active' : ''));
      var main = mk('div', 'r-main');
      main.appendChild(mk('div', 'r-title', c.title || t('nav.newChat')));
      main.appendChild(mk('div', 'r-sub', fmtDate(c.updatedAt) + ' · ' + msgLabel(c)));
      row.appendChild(main);
      var b = branchCount(c);
      if (b > 1) row.appendChild(mk('span', 'badge', b + ' ' + t('chats.versions')));
      var more = mk('button', 'row-more');
      more.innerHTML = ICON('more', 16);
      more.addEventListener('click', function (ev) { ev.stopPropagation(); chatMenu(c); });
      row.appendChild(more);
      row.addEventListener('click', function () { openChat(c.id); });
      list.appendChild(row);
    });
    if (sorted.length > shown.length) {
      list.appendChild(loadMoreRow(function () {
        state.listLimit += 10;
        renderChats();
      }));
    }
  }

  function chatMenu(c) {
    openSheet([
      { icon: 'edit', label: t('nav.rename'), action: function () { renameConv(c); } },
      { icon: 'share', label: t('nav.share'), action: function () { shareConv(c); } },
      { icon: 'trash', label: t('nav.delete'), danger: true, action: function () { deleteConv(c); } }
    ], c.title || t('nav.newChat'));
  }

  function moreMenu() {
    var items = [];
    var v = state.view;
    if (v === 'chat') {
      var c = currentConv();
      items.push({ icon: 'plus', label: t('nav.newChat'), action: newChat });
      if (c) {
        items.push({ icon: 'edit', label: t('nav.rename'), action: function () { renameConv(c); } });
        items.push({ icon: 'share', label: t('nav.share'), action: function () { shareConv(c); } });
        items.push({ icon: 'download', label: t('nav.export'), action: function () { setView('export'); } });
        items.push({ icon: 'trash', label: t('nav.delete'), danger: true, action: function () { deleteConv(c); } });
      }
    } else if (v === 'provider') {
      var p = providerById(state.providerId);
      if (p) items.push({ icon: 'trash', label: t('common.delete'), danger: true, action: function () { deleteProvider(p); } });
    } else {
      items.push({ icon: 'plus', label: t('nav.newChat'), action: newChat });
      items.push({ icon: 'download', label: t('nav.export'), action: function () { setView('export'); } });
    }
    openSheet(items);
  }

  function renameConv(c) {
    openEditorSheet(t('nav.rename'), function (body) {
      var f = field(body, t('nav.rename'), 'text', c.title);
      return function () {
        c.title = f.value.trim() || c.title;
        c.updatedAt = Date.now();
        saveConvs(); renderAll();
      };
    });
  }
  function shareConv(c) {
    var path = activePath(c);
    var txt = path.map(function (n) {
      return (n.role === 'user' ? t('msg.you') : t('msg.assistant')) + ':\n' + n.content;
    }).join('\n\n');
    if (window.Android) window.Android.shareText(txt);
  }
  function deleteConv(c) {
    confirmDialog(t('confirm.deleteChat'), function () {
      state.convs = state.convs.filter(function (x) { return x.id !== c.id; });
      if (state.currentId === c.id) state.currentId = state.convs.length ? state.convs[0].id : null;
      saveConvs(); renderAll();
    });
  }

  /* ---------------- chat thread ---------------- */
  function greetingHtml() {
    var h = new Date().getHours();
    var g = h < 12 ? t('greet.morning') : (h < 17 ? t('greet.afternoon') : t('greet.evening'));
    return esc(g) + '<br><em>' + esc(t('greet.tail')) + '</em>';
  }

  function welcomeBlock() {
    var wrap = mk('div', 'welcome');
    var g = mk('h1', 'greeting');
    g.innerHTML = greetingHtml();
    wrap.appendChild(g);
    wrap.appendChild(mk('p', 'welcome-sub', t('welcome.sub')));
    if (!(state.settings.providers || []).length) {
      var b = mk('div', 'banner');
      var head = mk('div', 'banner-head');
      var ico = mk('div', 'banner-ico');
      ico.innerHTML = ICON('plug', 16);
      head.appendChild(ico);
      var txt = mk('div');
      txt.appendChild(mk('div', 'banner-title', t('welcome.noProvider')));
      txt.appendChild(mk('p', 'banner-text', t('welcome.noProviderSub')));
      head.appendChild(txt);
      b.appendChild(head);
      var btn = mk('button', 'btn btn-primary btn-block', t('providers.add'));
      btn.addEventListener('click', function () { setView('models'); });
      b.appendChild(btn);
      wrap.appendChild(b);
    }
    [1, 2, 3, 4].forEach(function (i) {
      var card = mk('button', 'sugg');
      card.appendChild(mk('div', 'sugg-title', t('sugg.' + i + '.t')));
      card.appendChild(mk('div', 'sugg-sub', t('sugg.' + i + '.s')));
      card.addEventListener('click', function () {
        var inp = $('input');
        inp.value = t('sugg.' + i + '.p');
        autoGrow(inp);
        inp.focus();
      });
      wrap.appendChild(card);
    });
    return wrap;
  }

  function renderMessages() {
    var box = $('messages');
    box.innerHTML = '';
    var c = currentConv();
    var path = c ? activePath(c) : [];
    if (!path.length) { box.appendChild(welcomeBlock()); return; }
    path.forEach(function (n) { box.appendChild(renderMessage(c, n)); });
    scrollBottom();
  }

  function renderMessage(c, n) {
    var isUser = n.role === 'user';
    var wrap = mk('div', 'msg ' + (isUser ? 'msg-user' : 'msg-ai'));
    wrap.dataset.id = n.id;

    var atts = n.attachments || [];
    if (atts.length) {
      var attBox = mk('div', 'atts');
      atts.forEach(function (a) {
        if (a.kind === 'image') {
          var im = mk('img'); im.src = a.dataUrl; im.alt = a.name || 'image';
          attBox.appendChild(im);
        } else {
          var f = mk('div', 'att-file');
          f.appendChild(icEl('file', 14, 'di'));
          f.appendChild(mk('span', null, a.name || 'file'));
          attBox.appendChild(f);
        }
      });
      wrap.appendChild(attBox);
    }

    var bubble = mk('div', 'bubble-text');
    if (!isUser) bubble.innerHTML = decorate(MD.render(n.content)) || typingHtml();
    else if (n.content) bubble.textContent = n.content;
    wrap.appendChild(bubble);

    var sibs = siblingsOf(c, n);
    if (sibs.length > 1) {
      var idx = sibs.indexOf(n);
      var ver = mk('div', 'msg-foot');
      var pill = mk('div', 'ver');
      var prev = mk('button'); prev.innerHTML = ICON('chevronLeft', 14); prev.disabled = idx === 0;
      var label = mk('span', null, (idx + 1) + ' / ' + sibs.length);
      var next = mk('button'); next.innerHTML = ICON('chevronRight', 14); next.disabled = idx === sibs.length - 1;
      prev.addEventListener('click', function () { switchVersion(c, n, -1); });
      next.addEventListener('click', function () { switchVersion(c, n, 1); });
      pill.appendChild(prev); pill.appendChild(label); pill.appendChild(next);
      ver.appendChild(pill);
      if (!isUser) {
        var note = mk('div', 'ver-note');
        note.innerHTML = ICON('branch', 13);
        note.appendChild(mk('span', null, sibs.length + ' ' + t('chat.versionsKept')));
        ver.appendChild(note);
      }
      wrap.appendChild(ver);
    }

    var actions = mk('div', 'msg-foot');
    if (!isUser) {
      var modelName = n.model || c.model || '';
      if (modelName) {
        var tag = mk('span', 'model-tag', modelName);
        tag.title = modelName;
        actions.appendChild(tag);
      }
    }
    var copy = actBtn('copy', t('chat.copy'));
    copy.addEventListener('click', function () {
      if (window.Android) window.Android.copyText(n.content);
      toast(t('toast.copied'));
    });
    actions.appendChild(copy);
    if (isUser) {
      var edit = actBtn('edit', t('chat.edit'));
      edit.addEventListener('click', function () { editMessage(c, n); });
      actions.appendChild(edit);
    } else {
      var regen = actBtn('refresh', t('chat.regenerate'), 'act-regen');
      regen.addEventListener('click', function () { regenerate(c, n); });
      actions.appendChild(regen);
    }
    wrap.appendChild(actions);
    return wrap;
  }

  function switchVersion(c, n, dir) {
    var leaf = T.switchTo(c, n, dir);
    if (!leaf) return;
    c.leafId = leaf;
    c.updatedAt = Date.now();
    saveConvs(); renderAll();
  }

  function scrollBottom() {
    var box = $('messages');
    box.scrollTop = box.scrollHeight;
  }

  /* ---------------- models tab ---------------- */
  function providerById(id) {
    var list = state.settings.providers || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function renderModels() {
    var list = $('providerList');
    list.innerHTML = '';
    var provs = state.settings.providers || [];
    if (!provs.length) {
      list.appendChild(mk('div', 'empty-line', t('providers.none')));
      return;
    }
    var ready = provs.filter(function (p) { return p.type === 'ollama' || !!p.apiKey; });
    var need = provs.filter(function (p) { return !(p.type === 'ollama' || !!p.apiKey); });
    if (ready.length) {
      list.appendChild(mk('div', 'group-title', t('providers.connected')));
      ready.forEach(function (p) { list.appendChild(providerRow(p, true)); });
    }
    if (need.length) {
      list.appendChild(mk('div', 'group-title', t('providers.needsKey')));
      need.forEach(function (p) { list.appendChild(providerRow(p, false)); });
    }
  }

  function providerRow(p, on) {
    var row = mk('div', 'row');
    row.appendChild(mk('span', 'dot' + (on ? ' on' : '')));
    var main = mk('div', 'r-main');
    main.appendChild(mk('div', 'r-title', p.name));
    var typeName = P.typeById(p.type).name;
    var sub = (typeName !== p.name ? typeName + ' · ' : '') + (p.models || []).length + ' ' + t('providers.models');
    main.appendChild(mk('div', 'r-sub', sub));
    row.appendChild(main);
    var ar = mk('div', 'r-arrow');
    ar.innerHTML = ICON('chevronRight', 18);
    row.appendChild(ar);
    row.addEventListener('click', function () { state.providerId = p.id; setView('provider'); });
    return row;
  }

  function maskKey(k) {
    if (!k) return '';
    if (k.length <= 10) return k.slice(0, 2) + '••••';
    return k.slice(0, 6) + '••••••••••' + k.slice(-4);
  }

  function deleteProvider(p) {
    confirmDialog(t('confirm.deleteProvider'), function () {
      state.settings.providers = state.settings.providers.filter(function (x) { return x.id !== p.id; });
      if (state.settings.activeProviderId === p.id) {
        state.settings.activeProviderId = state.settings.providers.length ? state.settings.providers[0].id : null;
      }
      saveSettings();
      state.providerId = null;
      setView('models');
      renderAll();
    });
  }

  function renderProviderPage() {
    var body = $('providerBody');
    body.innerHTML = '';
    var p = providerById(state.providerId);
    if (!p) {
      p = {
        id: uid(), type: 'openai', name: 'OpenAI', baseUrl: P.typeById('openai').baseUrl,
        apiKey: '', protocol: 'openai', models: P.typeById('openai').models.slice()
      };
      state.providerId = p.id;
    }
    var keyEditing = !p.apiKey;

    function persist() {
      var list = state.settings.providers;
      var idx = -1;
      for (var i = 0; i < list.length; i++) if (list[i].id === p.id) idx = i;
      if (idx >= 0) list[idx] = p; else list.push(p);
      if (!state.settings.activeProviderId) state.settings.activeProviderId = p.id;
      if (!state.settings.activeModel && (p.models || []).length) state.settings.activeModel = p.models[0];
      saveSettings();
    }

    body.appendChild(mk('h1', 'pref-h', t('provider.connection')));
    body.appendChild(mk('p', 'page-sub', t('provider.connectionSub')));

    // type
    var typeField = mk('div', 'field');
    typeField.appendChild(mk('label', null, t('providers.type')));
    var sel = mk('select');
    P.TYPES.forEach(function (ty) {
      var o = mk('option', null, ty.name);
      o.value = ty.id;
      if (ty.id === p.type) o.selected = true;
      sel.appendChild(o);
    });
    typeField.appendChild(sel);
    body.appendChild(typeField);
    sel.addEventListener('change', function () {
      var ty = P.typeById(sel.value);
      p.type = sel.value;
      p.protocol = ty.protocol;
      p.name = ty.name;
      if (ty.baseUrl) p.baseUrl = ty.baseUrl;
      p.models = (ty.models || []).slice();
      persist();
      renderTopbar();
      renderProviderPage();
    });

    // name
    var nameInp = field(body, t('providers.name'), 'text', p.name);
    nameInp.addEventListener('input', function () { p.name = nameInp.value; persist(); renderTopbar(); });

    // base url
    var baseInp = field(body, t('providers.baseUrl'), 'text', p.baseUrl);
    baseInp.addEventListener('input', function () { p.baseUrl = baseInp.value; persist(); });

    // api key
    var keyField = mk('div', 'field');
    keyField.appendChild(mk('label', null, t('providers.apiKey')));
    var keyRow = mk('div', 'key-row');
    if (keyEditing) {
      var keyInp = mk('input');
      keyInp.type = 'password';
      keyInp.value = p.apiKey || '';
      keyInp.setAttribute('autocomplete', 'off');
      keyInp.addEventListener('input', function () { p.apiKey = keyInp.value.trim(); persist(); });
      keyRow.appendChild(keyInp);
    } else {
      keyRow.appendChild(mk('div', 'key-mask', maskKey(p.apiKey)));
      var rep = mk('button', 'btn btn-sm', t('provider.replace'));
      rep.addEventListener('click', function () { keyEditing = true; renderProviderPage(); });
      keyRow.appendChild(rep);
    }
    keyField.appendChild(keyRow);
    if (p.apiKey) keyField.appendChild(mk('div', 'hint-line', t('provider.keyStored')));
    body.appendChild(keyField);

    // models
    body.appendChild(mk('h1', 'pref-h', t('models.title')));
    body.appendChild(mk('p', 'page-sub', t('provider.modelsSub')));
    var fetchBtn = mk('button', 'btn btn-sm');
    var fetchLabel = mk('span', 'btn-label', t('providers.fetchModels'));
    fetchBtn.appendChild(icEl('refresh', 15, 'btn-ico'));
    fetchBtn.appendChild(fetchLabel);
    body.appendChild(fetchBtn);
    var listWrap = mk('div');
    body.appendChild(listWrap);

    function renderModelsList() {
      listWrap.innerHTML = '';
      var models = p.models || [];
      if (!models.length) { listWrap.appendChild(mk('div', 'empty-line', t('providers.noModels'))); return; }
      models.forEach(function (m) {
        var row = mk('label', 'model-row');
        var cb = mk('input');
        cb.type = 'checkbox';
        cb.className = 'checkbox';
        cb.checked = state.settings.activeProviderId === p.id && state.settings.activeModel === m;
        cb.addEventListener('change', function () {
          if (!cb.checked) return;
          state.settings.activeProviderId = p.id;
          state.settings.activeModel = m;
          var c = currentConv();
          if (c) { c.providerId = p.id; c.model = m; saveConvs(); }
          saveSettings();
          renderModelsList();
          renderTopbar();
          updateAttachHint();
        });
        row.appendChild(cb);
        var main = mk('div', 'model-main');
        main.appendChild(mk('div', 'model-name', m));
        var isDefault = state.settings.activeProviderId === p.id && state.settings.activeModel === m;
        main.appendChild(mk('div', 'model-meta', (isDefault ? t('models.default') + ' · ' : '') + P.typeById(p.type).name));
        row.appendChild(main);
        listWrap.appendChild(row);
      });
    }
    renderModelsList();

    fetchBtn.addEventListener('click', function () {
      var base = (p.baseUrl || '').trim();
      if (!base) { toast(t('providers.baseUrl')); return; }
      fetchBtn.classList.add('loading');
      fetchLabel.textContent = t('providers.fetching');
      var prov = { id: p.id, type: p.type, baseUrl: base, apiKey: p.apiKey, protocol: p.protocol };
      var req = P.buildModels(prov);
      httpResult('GET', req.url, req.headers, '', function (status, rbody) {
        fetchBtn.classList.remove('loading');
        fetchLabel.textContent = t('providers.fetchModels');
        if (status >= 200 && status < 300) {
          var models = P.parseModels(prov, rbody);
          if (models.length) {
            p.models = models;
            persist();
            renderModelsList();
            toast(models.length + ' ' + t('providers.modelsFound'));
          } else toast(t('providers.noModels'));
        } else {
          toast(P.parseError(status, rbody));
        }
      });
    });

    body.appendChild(mk('div', 'hint-line', t('provider.footer')));
  }

  /* ---------------- preferences ---------------- */
  function renderPrefs() {
    var body = $('prefsBody');
    body.innerHTML = '';
    body.appendChild(mk('h1', 'pref-h', t('prefs.title')));
    body.appendChild(mk('p', 'page-sub', t('prefs.sub')));

    // theme
    var s1 = mk('div', 'pref-section');
    s1.appendChild(mk('div', 'pref-h', t('appearance.theme')));
    var seg = mk('div', 'seg');
    [['system', t('appearance.themeSystem')], ['light', t('appearance.themeLight')], ['dark', t('appearance.themeDark')]]
      .forEach(function (pair) {
        var b = mk('button', state.settings.theme === pair[0] ? 'sel' : '', pair[1]);
        b.addEventListener('click', function () {
          state.settings.theme = pair[0];
          saveSettings(); applyTheme(); renderPrefs();
        });
        seg.appendChild(b);
      });
    s1.appendChild(seg);
    body.appendChild(s1);

    // accent
    var s2 = mk('div', 'pref-section');
    s2.appendChild(mk('div', 'pref-h', t('appearance.accent')));
    var sw = mk('div', 'swatches');
    ACCENTS.forEach(function (col) {
      var b = mk('button', 'swatch' + (state.settings.accent === col ? ' sel' : ''));
      b.style.background = col;
      b.setAttribute('aria-label', col);
      b.addEventListener('click', function () {
        state.settings.accent = col;
        saveSettings(); applyTheme(); renderPrefs();
      });
      sw.appendChild(b);
    });
    s2.appendChild(sw);
    body.appendChild(s2);

    // text size
    var s3 = mk('div', 'pref-section');
    s3.appendChild(mk('div', 'pref-h', t('appearance.fontSize')));
    var sizeRow = mk('div', 'size-row');
    sizeRow.appendChild(mk('span', 'aa', 'A'));
    var rng = mk('input');
    rng.type = 'range'; rng.min = '13'; rng.max = '21'; rng.step = '1';
    rng.value = state.settings.fontSize;
    rng.className = 'range';
    var val = mk('span', 'size-val', state.settings.fontSize + ' px');
    rng.addEventListener('input', function () {
      state.settings.fontSize = parseInt(rng.value, 10);
      val.textContent = rng.value + ' px';
      applyTheme();
    });
    rng.addEventListener('change', function () { saveSettings(); });
    sizeRow.appendChild(rng);
    sizeRow.appendChild(mk('span', 'aa big', 'A'));
    sizeRow.appendChild(val);
    s3.appendChild(sizeRow);
    body.appendChild(s3);

    // language
    var s4 = mk('div', 'pref-section');
    var lh = mk('div', 'lang-head');
    var lhLeft = mk('div');
    lhLeft.appendChild(mk('div', 'pref-h', t('settings.language')));
    lhLeft.appendChild(mk('div', 'pref-sub', t('language.hint')));
    lh.appendChild(lhLeft);
    var sw2 = mk('button', 'switch' + (state.settings.language === 'system' ? ' on' : ''));
    sw2.setAttribute('aria-label', t('language.system'));
    sw2.addEventListener('click', function () {
      state.settings.language = state.settings.language === 'system' ? 'en' : 'system';
      saveSettings(); refreshLang(); renderPrefs(); renderAll();
    });
    lh.appendChild(sw2);
    s4.appendChild(lh);
    var chips = mk('div', 'chips');
    var opts = [{ code: 'en', name: 'English' }].concat(INDIAN_LANGS);
    var limit = state.langExpanded ? opts.length : 9;
    opts.slice(0, limit).forEach(function (l) {
      var b = mk('button', 'chip-lg' + (state.settings.language === l.code ? ' sel' : ''), l.name);
      b.addEventListener('click', function () {
        state.settings.language = l.code;
        saveSettings(); refreshLang(); renderPrefs(); renderAll();
      });
      chips.appendChild(b);
    });
    if (opts.length > limit) {
      var more = mk('button', 'chip-lg more', '+ ' + (opts.length - limit) + ' ' + t('prefs.more'));
      more.addEventListener('click', function () { state.langExpanded = true; renderPrefs(); });
      chips.appendChild(more);
    }
    s4.appendChild(chips);
    body.appendChild(s4);

    // system prompt
    var s5 = mk('div', 'pref-section');
    var ph = mk('div', 'lang-head');
    var phLeft = mk('div');
    phLeft.appendChild(mk('div', 'pref-h', t('settings.systemPrompt')));
    phLeft.appendChild(mk('div', 'pref-sub', t('settings.systemPromptSub')));
    ph.appendChild(phLeft);
    var editBtn = mk('button', 'btn btn-sm', t('chat.edit'));
    editBtn.addEventListener('click', openSystemPromptPage);
    ph.appendChild(editBtn);
    s5.appendChild(ph);
    var prev = mk('div', 'prompt-box', state.settings.systemPrompt || t('prefs.promptEmpty'));
    s5.appendChild(prev);
    body.appendChild(s5);

    // data
    var s6 = mk('div', 'pref-section');
    var exp = mk('button', 'pref-row');
    var expIco = mk('span', 'r-arrow'); expIco.innerHTML = ICON('download', 18);
    exp.appendChild(expIco);
    exp.appendChild(mk('span', 'r-title', t('nav.export')));
    exp.addEventListener('click', function () { setView('export'); });
    s6.appendChild(exp);
    var clr = mk('button', 'pref-row');
    var clrIco = mk('span', 'r-arrow'); clrIco.innerHTML = ICON('trash', 18);
    clr.appendChild(clrIco);
    var clrT = mk('span', 'r-title', t('settings.clearChats'));
    clrT.style.color = 'var(--danger)';
    clr.appendChild(clrT);
    clr.addEventListener('click', function () {
      confirmDialog(t('confirm.clearChats'), function () {
        state.convs = [];
        state.currentId = null;
        saveConvs(); renderAll();
        toast(t('toast.saved'));
      });
    });
    s6.appendChild(clr);
    body.appendChild(s6);

    var credit = mk('div', 'credit', t('about.madeBy'));
    body.appendChild(credit);
  }

  function openSystemPromptPage() {
    openEditorSheet(t('settings.systemPrompt'), function (body) {
      body.appendChild(mk('div', 'sheet-title', t('prompt.hint')));
      var f = field(body, null, 'textarea', state.settings.systemPrompt);
      return function () {
        state.settings.systemPrompt = f.value;
        var c = currentConv();
        if (c) { c.systemPrompt = f.value; saveConvs(); }
        saveSettings();
        renderPrefs();
      };
    });
  }

  /* ---------------- export ---------------- */
  function renderExport() {
    var body = $('exportBody');
    body.innerHTML = '';
    body.appendChild(mk('h1', 'pref-h', t('export.title')));
    body.appendChild(mk('p', 'page-sub', t('export.hint')));

    var all = state.convs.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    var selCount = Object.keys(state.exportSel).length;

    var sa = mk('div', 'select-all');
    var cbAll = mk('input');
    cbAll.type = 'checkbox';
    cbAll.className = 'checkbox';
    cbAll.checked = selCount > 0 && selCount === all.length;
    cbAll.addEventListener('change', function () {
      if (cbAll.checked) all.forEach(function (c) { state.exportSel[c.id] = true; });
      else state.exportSel = {};
      renderExport();
    });
    sa.appendChild(cbAll);
    sa.appendChild(mk('div', 'r-title', t('export.selectAll') + ' · ' + all.length));
    sa.appendChild(mk('div', 'sort', t('export.newestFirst')));
    body.appendChild(sa);

    var shown = all.slice(0, state.exportLimit);
    shown.forEach(function (c) {
      var row = mk('label', 'export-row');
      var cb = mk('input');
      cb.type = 'checkbox';
      cb.className = 'checkbox';
      cb.checked = !!state.exportSel[c.id];
      cb.addEventListener('change', function () {
        if (cb.checked) state.exportSel[c.id] = true; else delete state.exportSel[c.id];
        updateSelectBar();
      });
      row.appendChild(cb);
      var main = mk('div', 'r-main');
      main.appendChild(mk('div', 'r-title', c.title || t('nav.newChat')));
      main.appendChild(mk('div', 'r-sub', fmtDate(c.updatedAt) + ' · ' + msgLabel(c)));
      row.appendChild(main);
      body.appendChild(row);
    });

    if (all.length > shown.length) {
      body.appendChild(loadMoreRow(function () {
        state.exportLimit += 10;
        renderExport();
      }));
    }
    updateSelectBar();
  }

  function updateSelectBar() {
    var ids = Object.keys(state.exportSel);
    var n = ids.length;
    $('selectBar').classList.toggle('hidden', n === 0);
    $('selectCount').textContent = n + ' ' + t('export.selected');
    $('exportGo').textContent = t('export.button') + ' ' + n;
  }

  function doExport() {
    var ids = Object.keys(state.exportSel);
    if (!ids.length) { toast(t('export.empty')); return; }
    var picked = state.convs.filter(function (c) { return state.exportSel[c.id]; });
    picked.sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    var json = JSON.stringify(exportPayload(picked), null, 2);
    if (window.Android && window.Android.shareText) window.Android.shareText(json);
    state.exportSel = {};
    setView('chats');
  }

  /* ---------------- sheets ---------------- */
  function closeSheet() {
    $('sheet').classList.remove('open');
    $('editorSheet').classList.remove('open');
    $('sheetScrim').classList.remove('show');
  }
  function openSheet(items, title) {
    var sheet = $('sheet');
    sheet.innerHTML = '';
    if (title) sheet.appendChild(mk('div', 'sheet-title', title));
    items.forEach(function (it) {
      var b = mk('button', 'sheet-item' + (it.danger ? ' danger' : ''));
      var ic = mk('span', 'di');
      ic.innerHTML = ICON(it.icon, 18);
      b.appendChild(ic);
      b.appendChild(mk('span', null, it.label));
      b.addEventListener('click', function () { closeSheet(); if (it.action) it.action(); });
      sheet.appendChild(b);
    });
    $('sheetScrim').classList.add('show');
    raf(function () { sheet.classList.add('open'); });
  }
  function openEditorSheet(title, build, submitLabel) {
    var sheet = $('editorSheet');
    sheet.innerHTML = '';
    sheet.appendChild(mk('div', 'sheet-title', title));
    var submit = build(sheet);
    var row = mk('div', 'sheet-actions');
    var cancel = mk('button', 'btn btn-ghost', t('common.cancel'));
    cancel.addEventListener('click', closeSheet);
    var save = mk('button', 'btn btn-primary', submitLabel || t('common.save'));
    save.addEventListener('click', function () {
      var ok = submit ? submit() : true;
      if (ok !== false) closeSheet();
    });
    row.appendChild(cancel);
    row.appendChild(save);
    sheet.appendChild(row);
    $('sheetScrim').classList.add('show');
    raf(function () { sheet.classList.add('open'); });
  }
  function confirmDialog(msg, onYes) {
    openSheet([
      { icon: 'alert', label: msg, action: function () { } },
      { icon: 'check', label: t('common.confirm'), danger: true, action: onYes },
      { icon: 'close', label: t('common.cancel'), action: function () { } }
    ]);
  }

  /* ---------------- render / events ---------------- */
  function updateComposerState() {
    var hasProvider = (state.settings.providers || []).length > 0;
    var inp = $('input');
    inp.disabled = !hasProvider;
    inp.setAttribute('placeholder', hasProvider ? t('chat.placeholder') : t('welcome.composerHint'));
    $('sendBtn').disabled = !hasProvider;
  }

  function renderAll() {
    renderTopbar();
    renderTabbar();
    updateComposerState();
    refreshView(state.view || 'chat');
  }

  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 132) + 'px';
  }

  function wireEvents() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
    });
    $('moreBtn').addEventListener('click', moreMenu);
    $('backBtn').addEventListener('click', function () { setView(state.view === 'provider' ? 'models' : 'chat'); });
    $('closePageBtn').addEventListener('click', function () { setView('chats'); });
    $('modelChip').addEventListener('click', openModelPicker);
    $('sheetScrim').addEventListener('click', closeSheet);
    $('addProvider').addEventListener('click', function () {
      state.providerId = null;
      setView('provider');
    });
    $('exportGo').addEventListener('click', doExport);
    $('exportCancel').addEventListener('click', function () {
      state.exportSel = {};
      setView('chats');
    });

    $('sendBtn').addEventListener('click', function () {
      var v = $('input').value;
      $('input').value = '';
      autoGrow($('input'));
      sendMessage(v);
    });
    $('stopBtn').addEventListener('click', stopStreaming);
    $('attachBtn').addEventListener('click', function () { $('fileInput').click(); });
    $('fileInput').addEventListener('change', function (e) {
      addFiles(e.target.files);
      e.target.value = '';
    });
    var input = $('input');
    input.addEventListener('input', function () { autoGrow(input); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        var v = input.value;
        input.value = '';
        autoGrow(input);
        sendMessage(v);
      }
    });

    $('messages').addEventListener('click', function (e) {
      var cp = e.target.closest && e.target.closest('.code-copy');
      if (!cp) return;
      var code = decodeURIComponent(cp.getAttribute('data-code'));
      if (window.Android) window.Android.copyText(code);
      toast(t('toast.copied'));
    });

    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var fn = function () { if (state.settings.theme === 'system') applyTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', fn);
      else if (mq.addListener) mq.addListener(fn);
    }
  }

  /* ---------------- back handling ---------------- */
  window.Saathi = {
    onBack: function () {
      if ($('sheet').classList.contains('open') || $('editorSheet').classList.contains('open')) {
        closeSheet(); return true;
      }
      if (state.view === 'provider' || state.view === 'export') {
        setView(state.view === 'provider' ? 'models' : 'chats');
        return true;
      }
      if (state.view !== 'chat') { setView('chat'); return true; }
      return false;
    }
  };

  /* ---------------- splash ---------------- */
  function dismissSplash() {
    var el = document.getElementById('splash');
    if (!el) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var hold = reduce ? 350 : 2600;
    setTimeout(function () {
      el.classList.add('hide');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 700);
    }, hold);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    state.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), readStore('settings', {}));
    state.convs = readStore('conversations', []);
    try { state.sysLocale = window.Android ? window.Android.systemLocale() : (navigator.language || 'en'); }
    catch (e) { state.sysLocale = navigator.language || 'en'; }

    applyTheme();
    refreshLang();
    wireEvents();
    if (!state.convs.length) { newConv(); }
    else state.currentId = state.convs.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; })[0].id;

    renderAttachBar();
    state.view = null;
    setView('chat');
    renderAll();
    dismissSplash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
