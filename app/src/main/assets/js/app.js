/* Saathi — application core.
   Minimal editorial shell, tree-structured branching conversations, batched
   streaming with reasoning blocks, inline error recovery, model switcher popover,
   command palette (⌘K), full-text search, pinning, per-chat parameters,
   drag-and-drop/paste attachments, JSON/Markdown import & export, and robust
   offline/storage/runtime error control. */
(function () {
  'use strict';

  var P = window.SaathiProviders;
  var MD = window.SaathiMarkdown;
  var I = window.SaathiI18n;
  var T = window.SaathiTree;
  var IC = window.SaathiIcons;

  var nodeById = T.nodeById;
  var siblingsOf = T.siblingsOf;
  var activePath = T.activePath;

  /* ================= helpers ================= */
  function $(id) { return document.getElementById(id); }
  function t(k) { return I.t(k); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function svgInto(node, name, size) { node.innerHTML = IC.svg(name, size || 20); return node; }
  function btn(cls, name, size, label) {
    var b = mk('button', cls);
    b.type = 'button';
    if (name) svgInto(b, name, size);
    if (label) {
      b.setAttribute('aria-label', label);
      b.title = label;
    }
    return b;
  }
  function isCompact() { return window.innerWidth <= 900; }
  function isPhone() { return window.innerWidth <= 760; }
  function isMac() { return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || ''); }
  function modKey() { return isMac() ? '⌘' : 'Ctrl+'; }
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window)
    : function (fn) { fn(); };

  function fmtBytes(n) {
    n = n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }

  function parseBridgeObj(val) {
    if (typeof val === 'string') {
      try { return JSON.parse(val); } catch (e) { return null; }
    }
    return val;
  }

  function estTokens(text) {
    if (!text) return 0;
    return Math.max(1, Math.round(text.length / 4));
  }

  /* Semantic toast: kind = '' | 'ok' | 'warn' | 'error' */
  function toast(msg, kind, ms) {
    var el = $('toast');
    if (!el) return;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    var dur = ms || (kind === 'error' ? 4200 : kind === 'warn' ? 3200 : 2100);
    el._t = setTimeout(function () { el.classList.remove('show'); }, dur);
  }

  /* ================= persistence + system banner ================= */
  var storageWarningShown = false;

  function showSysBanner(text, kind, actionLabel, actionFn) {
    var el = $('sysBanner');
    if (!el) return;
    el.innerHTML = '';
    el.className = 'sys-banner' + (kind === 'error' ? ' error' : '');
    var ico = mk('span');
    svgInto(ico, kind === 'offline' ? 'wifiOff' : 'alert', 15);
    el.appendChild(ico);
    el.appendChild(mk('span', 'sys-banner-text', text));
    if (actionLabel && actionFn) {
      var ab = mk('button', null, actionLabel);
      ab.type = 'button';
      ab.addEventListener('click', actionFn);
      el.appendChild(ab);
    }
    if (kind !== 'offline') {
      var dis = mk('button', null, t('common.dismiss'));
      dis.type = 'button';
      dis.addEventListener('click', hideSysBanner);
      el.appendChild(dis);
    }
  }

  function hideSysBanner() {
    var el = $('sysBanner');
    if (!el) return;
    if (state.offline) {
      showSysBanner(t('chat.offline'), 'offline');
      return;
    }
    el.className = 'sys-banner hidden';
    el.innerHTML = '';
  }

  function readStore(key, def) {
    try {
      var s = window.Android ? window.Android.readStore(key) : (localStorage.getItem(key) || '');
      if (!s) return def;
      return JSON.parse(s);
    } catch (e) {
      state.bootWarnings.push('Could not parse saved ' + key + ' data.');
      return def;
    }
  }

  function writeStore(key, val) {
    var s;
    try {
      s = JSON.stringify(val);
    } catch (e) {
      toast(t('error.unexpected'), 'error');
      return false;
    }
    var res;
    try {
      if (window.Android && window.Android.writeStore) {
        res = parseBridgeObj(window.Android.writeStore(key, s));
      } else {
        localStorage.setItem(key, s);
        res = { ok: true };
      }
    } catch (e) {
      res = { ok: false, error: 'Storage error: ' + ((e && e.message) || String(e)), quota: /quota/i.test(String(e)) };
    }
    if (res && res.ok === false) {
      if (!storageWarningShown) {
        storageWarningShown = true;
        showSysBanner(
          res.error || t('data.storageFull'),
          'error',
          t('prefs.data'),
          function () { openSettingsPage('data'); }
        );
      }
      toast(res.error || t('data.storageFull'), 'error');
      return false;
    }
    storageWarningShown = false;
    return true;
  }

  /* ================= state ================= */
  var DEFAULT_SETTINGS = {
    theme: 'system',
    accent: '#006A5B',
    fontSize: 15,
    language: 'system',
    displayName: '',
    panelCollapsed: false,
    providers: [],
    activeProviderId: null,
    activeModel: null,
    systemPrompt: ''
  };

  var state = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    convs: [],
    currentId: null,
    section: 'chat',
    providerId: null,
    settingsPage: null,
    streaming: false,
    activeCall: null,
    attachments: [],
    drafts: {},
    sysLocale: 'en',
    convLimit: 10,
    exportLimit: 10,
    exportSel: {},
    search: '',
    modelFilter: '',
    providerStatus: {}, // providerId -> { kind: 'ok'|'error'|'warn', text, detail }
    offline: false,
    bootWarnings: [],
    stickBottom: true,
    lastFocused: null,
    autoFetchTimers: {},
    lastAutoFetch: {}
  };

  var BUILD = 'build 2026.12.24.08';
  var ACCENTS = ['#006A5B', '#1A73E8', '#7C4DFF', '#D81B60', '#E8710A', '#00897B', '#5D4037', '#455A64'];
  var LANGS = [
    { code: 'en', name: 'English' },
    { code: 'hi', name: 'हिन्दी' },
    { code: 'bn', name: 'বাংলা' },
    { code: 'mr', name: 'मराठी' },
    { code: 'ta', name: 'தமிழ்' },
    { code: 'te', name: 'తెలుగు' },
    { code: 'kn', name: 'ಕನ್ನಡ' },
    { code: 'ml', name: 'മലയാളം' },
    { code: 'gu', name: 'ગુજરાતી' },
    { code: 'pa', name: 'ਪੰਜਾਬੀ' },
    { code: 'or', name: 'ଓଡ଼ିଆ' },
    { code: 'as', name: 'অসমীয়া' },
    { code: 'ne', name: 'नेपाली' },
    { code: 'sa', name: 'संस्कृतम्' }
  ];
  var NAV = [
    { key: 'chat', icon: 'chat', label: 'nav.chat' },
    { key: 'chats', icon: 'chats', label: 'nav.chats' },
    { key: 'models', icon: 'models', label: 'settings.models' },
    { key: 'settings', icon: 'settings', label: 'nav.settings' }
  ];

  /* ================= theming / i18n ================= */
  function resolvedTheme() {
    if (state.settings.theme === 'light') return 'light';
    if (state.settings.theme === 'dark') return 'dark';
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  function hexToRgb(hex) {
    var h = (hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n) || h.length !== 6) return { r: 13, g: 107, b: 88 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function shiftColor(c, factor) {
    function clamp(v) { return Math.max(0, Math.min(255, Math.round(v))); }
    if (factor >= 0) {
      return {
        r: clamp(c.r + (255 - c.r) * factor),
        g: clamp(c.g + (255 - c.g) * factor),
        b: clamp(c.b + (255 - c.b) * factor)
      };
    }
    var k = 1 + factor;
    return { r: clamp(c.r * k), g: clamp(c.g * k), b: clamp(c.b * k) };
  }
  function rgbToHex(c) {
    function h(v) { return v.toString(16).padStart(2, '0'); }
    return '#' + h(c.r) + h(c.g) + h(c.b);
  }
  function luminance(c) {
    return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  }

  function mixRgb(a, b, t) {
    return {
      r: Math.round(a.r + (b.r - a.r) * t),
      g: Math.round(a.g + (b.g - a.g) * t),
      b: Math.round(a.b + (b.b - a.b) * t)
    };
  }

  function applyTheme() {
    var root = document.documentElement;
    var theme = resolvedTheme();
    root.setAttribute('data-theme', theme);
    var rawHex = state.settings.accent || '#006A5B';
    var base = hexToRgb(rawHex);
    var lum = luminance(base);
    var white = { r: 255, g: 255, b: 255 };
    var darkInk = { r: 16, g: 24, b: 22 };
    var darkBase = { r: 24, g: 28, b: 27 };

    var primary, primaryHex, onPrimary, primaryHover, pContainer, onPContainer, sContainer, onSContainer;
    if (theme === 'dark') {
      primary = lum < 0.50 ? shiftColor(base, 0.44) : base;
      primaryHex = rgbToHex(primary);
      onPrimary = luminance(primary) > 0.45 ? '#002721' : '#FFFFFF';
      primaryHover = shiftColor(primary, 0.14);
      pContainer = mixRgb(darkBase, base, 0.42);
      onPContainer = shiftColor(base, 0.72);
      sContainer = mixRgb(darkBase, base, 0.24);
      onSContainer = shiftColor(base, 0.76);
    } else {
      primary = base;
      primaryHex = rawHex;
      onPrimary = lum > 0.62 ? '#0B1715' : '#FFFFFF';
      primaryHover = shiftColor(base, -0.14);
      pContainer = mixRgb(white, base, 0.20);
      onPContainer = shiftColor(base, -0.62);
      sContainer = mixRgb(white, base, 0.13);
      onSContainer = mixRgb(darkInk, base, 0.35);
    }

    root.style.setProperty('--accent', primaryHex);
    root.style.setProperty('--md-primary', primaryHex);
    root.style.setProperty('--md-on-primary', onPrimary);
    root.style.setProperty('--md-primary-hover', rgbToHex(primaryHover));
    root.style.setProperty('--md-primary-container', rgbToHex(pContainer));
    root.style.setProperty('--md-on-primary-container', typeof onPContainer === 'string' ? onPContainer : rgbToHex(onPContainer));
    root.style.setProperty('--md-secondary-container', rgbToHex(sContainer));
    root.style.setProperty('--md-on-secondary-container', typeof onSContainer === 'string' ? onSContainer : rgbToHex(onSContainer));
    root.style.setProperty('--accent-soft', 'rgba(' + primary.r + ',' + primary.g + ',' + primary.b + ',' + (theme === 'dark' ? '0.16' : '0.10') + ')');
    root.style.setProperty('--accent-line', 'rgba(' + primary.r + ',' + primary.g + ',' + primary.b + ',' + (theme === 'dark' ? '0.44' : '0.32') + ')');
    root.style.setProperty('--fs', (state.settings.fontSize || 15) + 'px');

    var appEl = $('app');
    if (appEl) appEl.classList.toggle('panel-collapsed', !!state.settings.panelCollapsed && !isCompact());

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', primaryHex);

    if (window.Android && typeof window.Android.setSystemBars === 'function') {
      try {
        var surfaceHex = theme === 'dark' ? '#111413' : '#F4F7F5';
        var navHex = isPhone()
          ? (theme === 'dark' ? '#1E2322' : '#E8EDE9')
          : surfaceHex;
        window.Android.setSystemBars(surfaceHex, navHex, theme !== 'dark');
      } catch (e) { }
    }
  }

  function currentLang() {
    if (state.settings.language && state.settings.language !== 'system') return state.settings.language;
    return (state.sysLocale || 'en').split(/[-_]/)[0].toLowerCase();
  }
  function updateDragCard() {
    var dragCard = $('dragCard');
    if (!dragCard) return;
    dragCard.innerHTML = '';
    var di = mk('span'); svgInto(di, 'clip', 24);
    dragCard.appendChild(di);
    dragCard.appendChild(mk('span', null, t('chat.dropHint')));
  }
  function applyLang() {
    var code = currentLang();
    I.setLanguage(code);
    document.documentElement.lang = code || 'en';
    var rail = $('rail'), panel = $('panel'), tabs = $('tabs');
    if (rail) rail.setAttribute('aria-label', t('nav.sections'));
    if (panel) panel.setAttribute('aria-label', t('nav.sidebar'));
    if (tabs) tabs.setAttribute('aria-label', t('nav.sections'));
    updateDragCard();
    if (state.offline) showSysBanner(t('chat.offline'), 'offline');
  }

  /* ================= conversation model ================= */
  function newConv() {
    var c = {
      id: uid(), title: '', createdAt: Date.now(), updatedAt: Date.now(),
      systemPrompt: '', temperature: null, maxTokens: null,
      providerId: null, model: null, pinned: false, nodes: [], leafId: null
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
  function saveConvs() { return writeStore('conversations', state.convs); }
  function saveSettings() { return writeStore('settings', state.settings); }

  function sortedConvs() {
    return state.convs.slice().sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }
  function versionsOf(c) {
    var max = 1;
    for (var i = 0; i < c.nodes.length; i++) {
      var s = siblingsOf(c, c.nodes[i]).length;
      if (s > max) max = s;
    }
    return max;
  }
  function searchSnippet(c, q) {
    if (!q) return '';
    if ((c.title || '').toLowerCase().indexOf(q) >= 0) return '';
    var nodes = c.nodes || [];
    for (var i = nodes.length - 1; i >= 0; i--) {
      var txt = nodes[i].content || '';
      var idx = txt.toLowerCase().indexOf(q);
      if (idx >= 0) {
        var start = Math.max(0, idx - 22);
        var end = Math.min(txt.length, idx + q.length + 46);
        var s = txt.slice(start, end).replace(/\s+/g, ' ').trim();
        return (start > 0 ? '…' : '') + s + (end < txt.length ? '…' : '');
      }
    }
    return '';
  }
  function convMatches(c, q) {
    if (!q) return true;
    if ((c.title || '').toLowerCase().indexOf(q) >= 0) return true;
    var nodes = c.nodes || [];
    for (var i = 0; i < nodes.length; i++) {
      if ((nodes[i].content || '').toLowerCase().indexOf(q) >= 0) return true;
    }
    return false;
  }

  /* ================= time ================= */
  function relTime(ts) {
    if (!ts) return '';
    var now = Date.now(), d = new Date(ts), diff = now - ts;
    var min = Math.floor(diff / 60000);
    if (min < 1) return t('time.now');
    if (min < 60) return min + 'm';
    var nowD = new Date(now);
    if (d.toDateString() === nowD.toDateString()) return Math.floor(min / 60) + 'h';
    var y = new Date(now); y.setDate(y.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return t('time.yesterday');
    if (diff < 7 * 864e5) return d.toLocaleDateString(undefined, { weekday: 'short' });
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  function dayGroup(ts) {
    var now = new Date(), d = new Date(ts);
    if (d.toDateString() === now.toDateString()) return 0;
    var y = new Date(now); y.setDate(y.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 1;
    return 2;
  }
  function fmtDate(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }
  function timeGreeting() {
    var hr = new Date().getHours();
    var base = hr < 12 ? t('welcome.morning') : (hr < 17 ? t('welcome.afternoon') : t('welcome.evening'));
    var name = (state.settings.displayName || '').trim();
    return { base: base, name: name };
  }

  /* ================= providers / models ================= */
  function providerList() { return state.settings.providers || []; }
  function providerById(id) {
    var list = providerList();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function isProviderReady(p) {
    if (!p) return false;
    return p.type === 'ollama' || !!(p.apiKey && p.apiKey.trim());
  }
  function effectiveProvider(c) {
    var pid = (c && c.providerId) || state.settings.activeProviderId;
    var p = pid ? providerById(pid) : null;
    if (p) return p;
    var list = providerList();
    for (var i = 0; i < list.length; i++) if (isProviderReady(list[i])) return list[i];
    return list[0] || null;
  }
  function effectiveModel(c) {
    var p = effectiveProvider(c);
    if (c && c.model) return c.model;
    if (state.settings.activeModel && p && (!c || !c.providerId || c.providerId === state.settings.activeProviderId)) {
      return state.settings.activeModel;
    }
    if (state.settings.activeModel) return state.settings.activeModel;
    return p ? ((p.models || [])[0] || null) : null;
  }
  function effectiveProviderId() {
    var list = providerList();
    if (state.providerId && providerById(state.providerId)) return state.providerId;
    if (!isCompact() && list.length) {
      var act = state.settings.activeProviderId;
      if (act && providerById(act)) return act;
      return list[0].id;
    }
    return null;
  }
  function effectiveSettingsPage() {
    if (state.settingsPage) return state.settingsPage;
    return isCompact() ? null : 'preferences';
  }

  /* ================= routing ================= */
  function closeOverlays() {
    closePopover();
    closePalette();
    closeLightbox();
    closeModal();
  }
  function go(section) {
    saveCurrentDraft();
    state.section = section;
    if (section === 'models') state.providerId = null;
    if (section === 'settings') state.settingsPage = null;
    closeOverlays();
    render();
  }
  function openProvider(id) {
    state.providerId = id;
    state.modelFilter = '';
    state.section = 'models';
    closeOverlays();
    render();
  }
  function openSettingsPage(page) {
    state.settingsPage = page;
    state.section = 'settings';
    closeOverlays();
    render();
  }
  function goBack() {
    if (state.section === 'models' && state.providerId) { state.providerId = null; render(); return true; }
    if (state.section === 'settings' && state.settingsPage) { state.settingsPage = null; render(); return true; }
    if (state.section === 'chats') { go('chat'); return true; }
    return false;
  }
  function togglePanel() {
    state.settings.panelCollapsed = !state.settings.panelCollapsed;
    saveSettings();
    applyTheme();
    renderTopbar();
  }

  /* ================= drafts ================= */
  function saveCurrentDraft() {
    var inp = $('input');
    if (inp && state.currentId) state.drafts[state.currentId] = inp.value;
  }
  function restoreDraft(inp) {
    if (!inp) return;
    inp.value = (state.currentId && state.drafts[state.currentId]) || '';
    autoGrow(inp);
  }

  /* ================= rail / tabs ================= */
  function themeIcon() { return resolvedTheme() === 'dark' ? 'sun' : 'moon'; }

  function renderRail() {
    var rail = $('rail');
    rail.innerHTML = '';

    var mark = mk('button', 'rail-mark');
    mark.type = 'button';
    svgInto(mark, 'sparkle', 22);
    mark.setAttribute('aria-label', t('app.name'));
    mark.title = t('app.name');
    mark.addEventListener('click', function () { go('chat'); });
    rail.appendChild(mark);

    var nav = mk('nav', 'rail-nav');
    nav.setAttribute('aria-label', t('nav.primary'));
    NAV.forEach(function (item) {
      var on = state.section === item.key;
      var b = mk('button', 'rail-btn' + (on ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('data-section', item.key);
      b.setAttribute('aria-label', t(item.label));
      b.title = t(item.label);
      if (on) b.setAttribute('aria-current', 'page');
      var pill = mk('span', 'rail-pill');
      svgInto(pill, item.icon, 20);
      b.appendChild(pill);
      b.appendChild(mk('span', 'rail-label', t(item.label)));
      b.addEventListener('click', function () { go(item.key); });
      nav.appendChild(b);
    });
    rail.appendChild(nav);

    var foot = mk('div', 'rail-foot');
    var cmdBtn = btn('rail-foot-btn', 'command', 19, t('nav.command') + ' (' + modKey() + 'K)');
    cmdBtn.addEventListener('click', openPalette);
    foot.appendChild(cmdBtn);

    var tb = btn('rail-foot-btn', themeIcon(), 19, t('appearance.theme'));
    tb.addEventListener('click', cycleTheme);
    foot.appendChild(tb);
    rail.appendChild(foot);
  }

  function renderTabs() {
    var tabs = $('tabs');
    tabs.innerHTML = '';
    NAV.forEach(function (item) {
      var on = state.section === item.key;
      var b = mk('button', 'tab' + (on ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('aria-label', t(item.label));
      if (on) b.setAttribute('aria-current', 'page');
      var pill = mk('span', 'tab-pill');
      svgInto(pill, item.icon, 20);
      b.appendChild(pill);
      b.appendChild(mk('span', null, t(item.label)));
      b.addEventListener('click', function () { go(item.key); });
      tabs.appendChild(b);
    });
  }
  function iconEl(name, size) {
    var s = mk('span');
    svgInto(s, name, size);
    s.style.display = 'grid';
    return s;
  }

  function cycleTheme() {
    var order = ['system', 'light', 'dark'];
    var i = order.indexOf(state.settings.theme);
    state.settings.theme = order[(i + 1) % 3];
    saveSettings();
    applyTheme();
    renderRail();
    var k = 'appearance.theme' + state.settings.theme.charAt(0).toUpperCase() + state.settings.theme.slice(1);
    toast(t('appearance.theme') + ': ' + t(k));
  }

  /* ================= top bar ================= */
  function renderTopbar() {
    var bar = $('topbar');
    bar.innerHTML = '';
    var compact = isCompact();
    var back = false;
    var title = '';
    var sub = '';

    if (state.section === 'chat' || state.section === 'chats') {
      var c = currentConv();
      if (state.section === 'chats' && compact) title = t('nav.chats');
      else title = c && c.title ? c.title : t('app.name');
      if (!compact && c && c.nodes.length) sub = c.nodes.length + ' ' + t('chat.messages');
    } else if (state.section === 'models') {
      var pid = effectiveProviderId();
      var p = pid ? providerById(pid) : null;
      if (p && (!compact || state.providerId)) {
        title = p.name;
        back = compact;
        sub = (p.models || []).length + ' ' + t('providers.models');
      } else {
        title = t('settings.models');
      }
    } else if (state.section === 'settings') {
      var page = effectiveSettingsPage();
      if (page && compact) {
        title = settingsPageTitle(page);
        back = true;
      } else {
        title = t('nav.settings');
      }
    }

    if (!compact) {
      var pToggle = btn('icon-btn plain only-desktop-panel', 'panelL', 17, t('nav.togglePanel'));
      pToggle.title = t('nav.togglePanel') + ' (' + modKey() + '\\)';
      pToggle.addEventListener('click', togglePanel);
      bar.appendChild(pToggle);
    }

    if (back) {
      var bb = btn('icon-btn plain', 'arrowL', 19, t('common.back'));
      bb.addEventListener('click', goBack);
      bar.appendChild(bb);
    }

    var h = mk('div', 'topbar-title', title);
    bar.appendChild(h);
    if (sub) bar.appendChild(mk('span', 'topbar-sub', sub));

    var actions = mk('div', 'topbar-actions');

    if (state.section === 'chat' || state.section === 'chats') {
      if (state.section === 'chats' && compact) {
        var nb = btn('icon-btn', 'plus', 17, t('nav.newChat'));
        nb.addEventListener('click', startNewChat);
        actions.appendChild(nb);
      } else {
        var kb = mk('button', 'kbd-btn');
        kb.type = 'button';
        var ksi = mk('span'); svgInto(ksi, 'search', 13);
        kb.appendChild(ksi);
        kb.appendChild(mk('span', 'kbd', modKey() + 'K'));
        kb.setAttribute('aria-label', t('nav.command'));
        kb.addEventListener('click', openPalette);
        actions.appendChild(kb);

        var curC = currentConv();
        var curP = effectiveProvider(curC);
        var model = effectiveModel(curC);
        var ready = isProviderReady(curP);
        var chip = mk('button', 'chip');
        chip.type = 'button';
        chip.id = 'modelChip';
        chip.setAttribute('aria-haspopup', 'listbox');
        chip.setAttribute('aria-expanded', $('modelPopover') ? 'true' : 'false');
        var dot = mk('span', 'dot' + (ready ? '' : (curP ? ' warn' : ' off')));
        chip.appendChild(dot);
        chip.appendChild(mk('span', 'chip-text', model || t('models.choose')));
        var chev = mk('span', 'chev'); svgInto(chev, 'chevD', 13);
        chip.appendChild(chev);
        chip.addEventListener('click', function (e) {
          e.stopPropagation();
          toggleModelPopover();
        });
        actions.appendChild(chip);

        if (curC) {
          var cs = btn('icon-btn plain' + (curC.systemPrompt || curC.temperature != null || curC.maxTokens != null ? ' active' : ''), 'sliders', 16, t('chat.settings'));
          cs.addEventListener('click', function () { chatSettingsDialog(curC); });
          actions.appendChild(cs);

          var mb = btn('icon-btn plain', 'more', 18, t('nav.options'));
          mb.addEventListener('click', function () { convMenu(curC); });
          actions.appendChild(mb);
        }
      }
    } else if (state.section === 'models') {
      var list = providerList();
      if (list.length) {
        var add = btn('icon-btn', 'plus', 17, t('providers.add'));
        add.addEventListener('click', addProvider);
        actions.appendChild(add);
      }
      var pid2 = effectiveProviderId();
      if (pid2 && (!compact || state.providerId)) {
        var more = btn('icon-btn plain', 'more', 18, t('nav.options'));
        more.addEventListener('click', function () { providerMenu(providerById(pid2)); });
        actions.appendChild(more);
      }
    }

    bar.appendChild(actions);
  }

  function settingsPageTitle(page) {
    if (page === 'export') return t('export.title');
    if (page === 'data') return t('prefs.data');
    return t('appearance.title');
  }

  /* ================= contextual sidebar panel ================= */
  function renderPanel() {
    var panel = $('panel');
    if (isCompact()) { panel.innerHTML = ''; return; }

    // Preserve active search input focus when re-rendering panel.
    var hadSearchFocus = panel.contains(document.activeElement) &&
      document.activeElement && document.activeElement.type === 'search';
    var selStart = hadSearchFocus ? document.activeElement.selectionStart : null;

    panel.innerHTML = '';
    var sheet = mk('div', 'panel-inner-sheet');
    panel.appendChild(sheet);
    if (state.section === 'chat' || state.section === 'chats') renderChatsPanel(sheet);
    else if (state.section === 'models') renderProvidersPanel(sheet);
    else renderSettingsPanel(sheet);

    if (hadSearchFocus) {
      var si = panel.querySelector('input[type="search"]');
      if (si) {
        si.focus();
        if (selStart !== null && si.setSelectionRange) {
          try { si.setSelectionRange(selStart, selStart); } catch (e) { }
        }
      }
    }
  }

  function renderChatsPanel(panel) {
    var head = mk('div', 'panel-head');
    var title = mk('div', 'panel-title');
    title.appendChild(document.createTextNode(t('nav.chats')));
    title.appendChild(mk('span', 'count', String(state.convs.length)));
    head.appendChild(title);
    // Keep New Chat as the first .icon-btn inside #panel
    var add = btn('icon-btn tonal-primary', 'plus', 18, t('nav.newChat'));
    add.addEventListener('click', startNewChat);
    head.appendChild(add);
    panel.appendChild(head);

    var searchWrap = mk('div', 'panel-search');
    var box = mk('div', 'search');
    var si = mk('span'); svgInto(si, 'search', 14);
    box.appendChild(si);
    var input = mk('input');
    input.type = 'search';
    input.placeholder = t('chat.search');
    input.value = state.search;
    input.setAttribute('aria-label', t('chat.search'));
    input.addEventListener('input', function () {
      state.search = input.value;
      renderPanelBodyOnly();
    });
    box.appendChild(input);
    searchWrap.appendChild(box);
    panel.appendChild(searchWrap);

    var body = mk('div', 'panel-body');
    body.id = 'panelBody';
    panel.appendChild(body);
    fillChatsBody(body);
  }

  function renderPanelBodyOnly() {
    var body = $('panelBody');
    if (body) fillChatsBody(body);
    var listBody = $('convListBody');
    if (listBody) fillChatsBody(listBody);
  }

  function fillChatsBody(body) {
    body.innerHTML = '';
    var q = state.search.trim().toLowerCase();
    var list = sortedConvs().filter(function (c) { return convMatches(c, q); });
    if (!list.length) {
      var empty = mk('div', 'panel-empty');
      empty.appendChild(mk('div', 'pe-inner', q ? t('chat.noResults') : t('chat.noChats')));
      body.appendChild(empty);
      return;
    }
    var shown = list.slice(0, state.convLimit);
    var lastSection = '';
    var labels = [t('time.today'), t('time.yesterday'), t('time.earlier')];
    shown.forEach(function (c) {
      var sectionKey = c.pinned ? 'pinned' : ('d' + dayGroup(c.updatedAt));
      if (sectionKey !== lastSection) {
        var gl = mk('div', 'group-label');
        if (c.pinned) {
          var pi = mk('span'); svgInto(pi, 'pin', 11);
          gl.appendChild(pi);
          gl.appendChild(document.createTextNode(t('time.pinned')));
        } else {
          gl.textContent = labels[dayGroup(c.updatedAt)];
        }
        body.appendChild(gl);
        lastSection = sectionKey;
      }
      body.appendChild(convRow(c, q));
    });
    if (list.length > shown.length) {
      var more = mk('button', 'load-more');
      more.type = 'button';
      var mi = mk('span'); svgInto(mi, 'chevD', 14);
      more.appendChild(mi);
      more.appendChild(mk('span', null, t('nav.loadMore') + ' (' + (list.length - shown.length) + ')'));
      more.addEventListener('click', function () { state.convLimit += 10; fillChatsBody(body); });
      body.appendChild(more);
    }
  }

  function convRow(c, q) {
    var on = c.id === state.currentId;
    var wrap = mk('div', 'item-row' + (on ? ' on' : ''));
    var row = mk('button', 'conv' + (on ? ' on' : ''));
    row.type = 'button';

    var top = mk('div', 'conv-top');
    if (c.pinned) {
      var ps = mk('span', 'conv-pin'); svgInto(ps, 'pin', 11);
      top.appendChild(ps);
    }
    top.appendChild(mk('span', 'conv-title', c.title || t('nav.newChat')));
    var v = versionsOf(c);
    if (v > 1) top.appendChild(mk('span', 'conv-badge', v + ' ' + t('chat.versions')));
    top.appendChild(mk('span', 'conv-meta', relTime(c.updatedAt)));
    row.appendChild(top);

    var snip = q ? searchSnippet(c, q) : '';
    if (snip) row.appendChild(mk('div', 'conv-snip', snip));

    row.addEventListener('click', function () {
      saveCurrentDraft();
      state.currentId = c.id;
      state.attachments = [];
      if (isCompact()) state.section = 'chat';
      render();
    });
    wrap.appendChild(row);
    wrap.appendChild(itemMore(function () { convMenu(c); }));
    return wrap;
  }

  function itemMore(onClick) {
    var b = mk('button', 'item-more');
    b.type = 'button';
    svgInto(b, 'more', 15);
    b.setAttribute('aria-label', t('nav.options'));
    b.title = t('nav.options');
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function renderProvidersPanel(panel) {
    var list = providerList();
    var head = mk('div', 'panel-head');
    var title = mk('div', 'panel-title');
    title.appendChild(document.createTextNode(t('settings.providers')));
    title.appendChild(mk('span', 'count', String(list.length)));
    head.appendChild(title);
    if (list.length) {
      var add = btn('icon-btn', 'plus', 16, t('providers.add'));
      add.addEventListener('click', addProvider);
      head.appendChild(add);
    }
    panel.appendChild(head);

    var body = mk('div', 'panel-body');
    panel.appendChild(body);

    if (!list.length) {
      var empty = mk('div', 'panel-empty');
      empty.appendChild(mk('div', 'pe-inner', t('providers.none')));
      body.appendChild(empty);
      return;
    }
    var ready = list.filter(isProviderReady);
    var without = list.filter(function (p) { return !isProviderReady(p); });
    if (ready.length) {
      body.appendChild(mk('div', 'group-label', t('providers.connected')));
      ready.forEach(function (p) { body.appendChild(provRow(p, true)); });
    }
    if (without.length) {
      body.appendChild(mk('div', 'group-label', t('providers.needsKey')));
      without.forEach(function (p) { body.appendChild(provRow(p, false)); });
    }
  }

  function provRow(p, hasKey) {
    var on = p.id === effectiveProviderId();
    var wrap = mk('div', 'item-row' + (on ? ' on' : ''));
    var row = mk('button', 'prov' + (on ? ' on' : ''));
    row.type = 'button';
    row.appendChild(mk('span', 'dot' + (hasKey ? '' : ' off')));
    row.appendChild(mk('span', 'prov-name', p.name));
    row.appendChild(mk('span', 'prov-sub', String((p.models || []).length)));
    row.addEventListener('click', function () { openProvider(p.id); });
    wrap.appendChild(row);
    wrap.appendChild(itemMore(function () { providerMenu(p); }));
    return wrap;
  }

  function renderSettingsPanel(panel) {
    var head = mk('div', 'panel-head');
    head.appendChild(mk('div', 'panel-title', t('nav.settings')));
    panel.appendChild(head);

    var body = mk('div', 'panel-body');
    panel.appendChild(body);

    var page = effectiveSettingsPage();
    var items = [
      { key: 'preferences', icon: 'palette', label: t('appearance.title') },
      { key: 'export', icon: 'download', label: t('export.title') },
      { key: 'data', icon: 'database', label: t('prefs.data') }
    ];
    items.forEach(function (it) {
      var row = mk('button', 'sect-row' + (page === it.key ? ' on' : ''));
      row.type = 'button';
      var ic = mk('span'); svgInto(ic, it.icon, 16);
      row.appendChild(ic);
      row.appendChild(mk('span', null, it.label));
      row.addEventListener('click', function () { openSettingsPage(it.key); });
      body.appendChild(row);
    });

    var foot = mk('div', 'panel-foot');
    var note = mk('div', 'made');
    note.style.padding = '2px 0 0';
    note.style.textAlign = 'left';
    note.appendChild(document.createTextNode(t('about.madeByPrefix') + ' '));
    note.appendChild(mk('b', null, 'Suryanarayan Panda'));
    foot.appendChild(note);
    panel.appendChild(foot);
  }

  /* ================= view dispatcher ================= */
  function renderView() {
    var view = $('view');
    view.innerHTML = '';

    if (state.section === 'chat') { renderChatView(view); return; }
    if (state.section === 'chats') { view.appendChild(convListPage()); return; }
    if (state.section === 'models') {
      var pid = effectiveProviderId();
      if (pid) view.appendChild(providerPage(providerById(pid)));
      else view.appendChild(providersListPage());
      return;
    }
    var page = effectiveSettingsPage();
    if (!page) { view.appendChild(settingsListPage()); return; }
    if (page === 'export') view.appendChild(exportPage());
    else if (page === 'data') view.appendChild(dataPage());
    else view.appendChild(preferencesPage());
  }

  /* ---------- chat view ---------- */
  function renderChatView(view) {
    var c = currentConv();
    var path = c ? activePath(c) : [];
    if (!path.length) view.appendChild(emptyState());
    else view.appendChild(buildThread(c, path));

    var jump = mk('button', 'jump-btn hidden');
    jump.id = 'jumpBtn';
    jump.type = 'button';
    var ji = mk('span'); svgInto(ji, 'arrowD', 13);
    jump.appendChild(ji);
    jump.appendChild(mk('span', null, t('chat.jumpLatest')));
    jump.addEventListener('click', function () {
      state.stickBottom = true;
      scrollBottom(true);
    });
    view.appendChild(jump);

    view.appendChild(buildComposer());
    state.stickBottom = true;
    scrollBottom(true);
  }

  function buildThread(c, path) {
    var thread = mk('div', 'thread');
    thread.id = 'thread';
    thread.addEventListener('scroll', function () {
      var dist = thread.scrollHeight - thread.scrollTop - thread.clientHeight;
      state.stickBottom = dist < 80;
      var jb = $('jumpBtn');
      if (jb) jb.classList.toggle('hidden', state.stickBottom || thread.scrollHeight <= thread.clientHeight + 40);
    });
    var inner = mk('div', 'thread-inner');
    inner.id = 'threadInner';
    path.forEach(function (n) { inner.appendChild(renderMessage(c, n)); });
    thread.appendChild(inner);
    MD.highlightElement(inner);
    return thread;
  }

  function emptyState() {
    if (!providerList().length) return welcomeState();
    var box = mk('div', 'thread-empty');
    var inner = mk('div', 'te-inner');
    var mkEl = mk('div', 'te-mark'); svgInto(mkEl, 'sparkle', 20);
    inner.appendChild(mkEl);
    inner.appendChild(mk('h1', 'te-title', t('chat.startTitle')));
    inner.appendChild(mk('p', 'te-sub', t('chat.startHint')));

    var pills = mk('div', 'te-sugg');
    [1, 2, 3, 4].forEach(function (i) {
      var p = mk('button', 'te-pill', t('welcome.sugg' + i));
      p.type = 'button';
      p.addEventListener('click', function () {
        var inp = $('input');
        if (inp) { inp.value = t('welcome.sugg' + i); inp.focus(); autoGrow(inp); updateSendBtn(); }
      });
      pills.appendChild(p);
    });
    inner.appendChild(pills);

    box.appendChild(inner);
    return box;
  }

  function welcomeState() {
    var wrap = mk('div', 'welcome');
    var inner = mk('div', 'welcome-inner');

    var gr = timeGreeting();
    var greet = mk('h1', 'greeting');
    if (gr.name) {
      greet.appendChild(document.createTextNode(gr.base + ', '));
      greet.appendChild(mk('em', null, gr.name));
      greet.appendChild(document.createTextNode('.'));
    } else {
      greet.appendChild(document.createTextNode(gr.base + '.'));
    }
    inner.appendChild(greet);
    inner.appendChild(mk('p', 'welcome-sub', t('welcome.sub')));

    var banner = mk('div', 'banner');
    var bi = mk('span', 'b-ico'); svgInto(bi, 'key', 16);
    banner.appendChild(bi);
    var bm = mk('div', 'banner-main');
    bm.appendChild(mk('div', 'banner-title', t('welcome.noProvider')));
    bm.appendChild(mk('div', 'banner-sub', t('welcome.noProviderSub')));
    banner.appendChild(bm);
    var bbtn = mk('button', 'btn btn-primary btn-sm', t('welcome.addProvider'));
    bbtn.type = 'button';
    bbtn.addEventListener('click', addProvider);
    banner.appendChild(bbtn);
    inner.appendChild(banner);

    var grid = mk('div', 'sugg');
    [1, 2, 3, 4].forEach(function (i) {
      var item = mk('button', 'sugg-item');
      item.type = 'button';
      item.appendChild(mk('div', 'sugg-t', t('welcome.sugg' + i)));
      item.appendChild(mk('div', 'sugg-s', t('welcome.sugg' + i + 'Sub')));
      item.addEventListener('click', function () {
        var inp = $('input');
        if (inp) { inp.value = t('welcome.sugg' + i); inp.focus(); autoGrow(inp); updateSendBtn(); }
      });
      grid.appendChild(item);
    });
    inner.appendChild(grid);

    wrap.appendChild(inner);
    return wrap;
  }

  function renderErrorCard(c, n) {
    var err = n.error;
    var card = mk('div', 'err-card');
    card.setAttribute('role', 'alert');

    var head = mk('div', 'err-card-head');
    var ico = mk('span'); svgInto(ico, 'alert', 15);
    head.appendChild(ico);
    head.appendChild(mk('span', null, err.title || t('error.title')));
    card.appendChild(head);

    if (err.message) card.appendChild(mk('p', 'err-card-msg', err.message));
    if (err.hint) card.appendChild(mk('p', 'err-card-hint', err.hint));

    var acts = mk('div', 'err-card-actions');
    if (err.retryable !== false) {
      var rb = mk('button', 'btn btn-sm');
      rb.type = 'button';
      var ri = mk('span'); svgInto(ri, 'refresh', 12);
      rb.appendChild(ri);
      rb.appendChild(mk('span', null, t('chat.retry')));
      rb.addEventListener('click', function () { regenerate(c, n); });
      acts.appendChild(rb);
    }
    if (err.needsSettings) {
      var sb = mk('button', 'btn btn-sm btn-ghost', t('chat.openSettings'));
      sb.type = 'button';
      sb.addEventListener('click', function () {
        var pid = c.providerId || state.settings.activeProviderId;
        if (pid && providerById(pid)) openProvider(pid);
        else go('models');
      });
      acts.appendChild(sb);
    }
    if (acts.childNodes.length) card.appendChild(acts);

    if (err.detail && err.detail !== err.message) {
      var det = mk('details', 'err-details');
      det.appendChild(mk('summary', null, t('chat.technicalDetails')));
      det.appendChild(mk('pre', null, (err.status ? 'HTTP ' + err.status + '\n' : '') + err.detail));
      card.appendChild(det);
    }
    return card;
  }

  function renderReasoningBox(text, open) {
    var det = mk('details', 'think-box');
    if (open) det.setAttribute('open', '');
    var sum = mk('summary');
    var ico = mk('span'); svgInto(ico, 'sparkles', 13);
    sum.appendChild(ico);
    sum.appendChild(mk('span', null, t('chat.thinking')));
    var ch = mk('span', 'think-chev'); svgInto(ch, 'chevD', 13);
    sum.appendChild(ch);
    det.appendChild(sum);
    det.appendChild(mk('div', 'think-content', text));
    return det;
  }

  function renderMessage(c, n) {
    var wrap = mk('div', 'msg ' + (n.role === 'user' ? 'msg-user' : 'msg-ai'));
    wrap.dataset.id = n.id;

    if (n.role === 'user') {
      var col = mk('div', 'user-col');
      var atts = n.attachments || [];
      if (atts.length) {
        var ab = mk('div', 'atts');
        atts.forEach(function (a) {
          if (a.kind === 'image') {
            var im = mk('img');
            im.src = a.dataUrl;
            im.alt = a.name || 'image';
            im.addEventListener('click', function () { openLightbox(a.dataUrl, a.name); });
            ab.appendChild(im);
          } else {
            var f = mk('div', 'att-file');
            var fi = mk('span'); svgInto(fi, 'file', 14);
            f.appendChild(fi);
            f.appendChild(mk('span', null, a.name || 'file'));
            ab.appendChild(f);
          }
        });
        col.appendChild(ab);
      }
      if (n.content) col.appendChild(mk('div', 'bubble-user', n.content));

      var sibs = siblingsOf(c, n);
      if (sibs.length > 1 || n.content) {
        var actions = mk('div', 'actions right');
        if (sibs.length > 1) actions.appendChild(verControl(c, n, sibs));
        if (n.content) {
          var copy = actBtn('copy', t('chat.copy'));
          copy.addEventListener('click', function () { copyText(n.content); });
          actions.appendChild(copy);
        }
        var edit = actBtn('edit', t('chat.edit'));
        edit.addEventListener('click', function () { editMessage(c, n); });
        actions.appendChild(edit);
        col.appendChild(actions);
      }
      wrap.appendChild(col);
      return wrap;
    }

    var mark = mk('div', 'ai-mark');
    svgInto(mark, 'sparkle', 15);
    wrap.appendChild(mark);

    var body = mk('div', 'body');
    var isActive = window.__saathiStream && window.__saathiStream.node.id === n.id;

    if (n.reasoning) {
      body.appendChild(renderReasoningBox(n.reasoning, !!isActive && !n.content));
    }

    var prose = mk('div', 'prose');
    if (n.content) {
      prose.innerHTML = MD.render(n.content);
    } else if (isActive) {
      prose.innerHTML = typingHtml();
    } else if (!n.error && n.stopped) {
      prose.innerHTML = '';
    }
    body.appendChild(prose);

    if (n.error) body.appendChild(renderErrorCard(c, n));
    if (!isActive && n.stopped) {
      body.appendChild(mk('div', 'notice-inline', t('chat.stopped')));
    }
    if (!isActive && n.finishReason === 'length') {
      body.appendChild(mk('div', 'notice-inline warn', t('chat.truncated')));
    }

    var sibsA = siblingsOf(c, n);
    if (sibsA.length > 1) {
      body.appendChild(verControl(c, n, sibsA));
      var note = mk('div', 'branch-note');
      var ni = mk('span'); svgInto(ni, 'branch', 13);
      note.appendChild(ni);
      note.appendChild(mk('span', null, t('chat.versionsKept').replace('{n}', sibsA.length)));
      body.appendChild(note);
    }

    var acts = mk('div', 'actions');
    var model = n.model || c.model || '';
    if (model) {
      var tag = mk('span', 'tag', model);
      tag.title = model;
      acts.appendChild(tag);
    }
    if (n.content) {
      var cp = actBtn('copy', t('chat.copy'));
      cp.addEventListener('click', function () { copyText(n.content); });
      acts.appendChild(cp);
    }
    var rg = actBtn('refresh', t('chat.regenerate'));
    rg.addEventListener('click', function () { regenerate(c, n); });
    acts.appendChild(rg);
    body.appendChild(acts);

    wrap.appendChild(body);
    return wrap;
  }

  function typingHtml() { return '<span class="typing" aria-label="' + t('chat.generating').replace(/"/g, '&quot;') + '"><i></i><i></i><i></i></span>'; }

  function actBtn(name, label) {
    var b = mk('button', 'act');
    b.type = 'button';
    var s = mk('span'); svgInto(s, name, 13);
    b.appendChild(s);
    b.appendChild(mk('span', null, label));
    return b;
  }

  function verControl(c, n, sibs) {
    var idx = sibs.indexOf(n);
    var ver = mk('div', 'ver');
    var prev = mk('button');
    prev.type = 'button';
    svgInto(prev, 'chevL', 13);
    prev.disabled = idx === 0;
    prev.setAttribute('aria-label', t('chat.prevVersion'));
    prev.addEventListener('click', function () { switchVersion(c, n, -1); });
    var next = mk('button');
    next.type = 'button';
    svgInto(next, 'chevR', 13);
    next.disabled = idx === sibs.length - 1;
    next.setAttribute('aria-label', t('chat.nextVersion'));
    next.addEventListener('click', function () { switchVersion(c, n, 1); });
    ver.appendChild(prev);
    ver.appendChild(mk('span', null, (idx + 1) + ' / ' + sibs.length));
    ver.appendChild(next);
    return ver;
  }

  function switchVersion(c, n, dir) {
    var leaf = T.switchTo(c, n, dir);
    if (!leaf) return;
    c.leafId = leaf;
    c.updatedAt = Date.now();
    saveConvs();
    render();
  }

  function scrollBottom(force) {
    var th = $('thread');
    if (!th) return;
    if (force || state.stickBottom) {
      th.scrollTop = th.scrollHeight;
      var jb = $('jumpBtn');
      if (jb) jb.classList.add('hidden');
    }
  }

  function renderThreadOnly() {
    var view = $('view');
    if (!view) return;
    var c = currentConv();
    var path = c ? activePath(c) : [];
    var fresh = path.length ? buildThread(c, path) : emptyState();
    var old = view.querySelector('.thread') || view.querySelector('.thread-empty') || view.querySelector('.welcome');
    if (old) view.replaceChild(fresh, old);
    else view.insertBefore(fresh, view.firstChild);
    scrollBottom(false);
  }

  /* ---------- composer ---------- */
  function buildComposer() {
    var wrap = mk('div', 'composer');
    var inner = mk('div', 'composer-inner');

    var bar = mk('div', 'attach-bar');
    bar.id = 'attachBar';
    inner.appendChild(bar);

    var hint = mk('div', 'attach-hint hidden');
    hint.id = 'attachHint';
    inner.appendChild(hint);

    var box = mk('div', 'composer-box');
    var attach = btn('attach', 'clip', 18, t('chat.attach'));
    attach.addEventListener('click', function () { $('fileInput').click(); });
    box.appendChild(attach);

    var input = mk('textarea', 'composer-input');
    input.id = 'input';
    input.rows = 1;
    input.placeholder = providerList().length ? t('chat.placeholder') : t('chat.placeholderNoProvider');
    input.addEventListener('input', function () {
      autoGrow(input);
      if (state.currentId) state.drafts[state.currentId] = input.value;
      updateSendBtn();
    });
    input.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      var pasted = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var f = items[i].getAsFile();
          if (f) pasted.push(f);
        }
      }
      if (pasted.length) {
        e.preventDefault();
        addFiles(pasted);
      }
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        triggerSend();
      }
    });
    box.appendChild(input);

    var send = btn('send empty', 'send', 16, t('chat.send'));
    send.id = 'sendBtn';
    send.addEventListener('click', triggerSend);
    box.appendChild(send);

    var stop = btn('send stop hidden', 'stop', 14, t('chat.stop'));
    stop.id = 'stopBtn';
    stop.addEventListener('click', stopStreaming);
    box.appendChild(stop);

    inner.appendChild(box);

    var meta = mk('div', 'composer-meta');
    meta.appendChild(mk('span', 'composer-hint', t('chat.composerHint')));
    var cnt = mk('span', 'composer-count hidden');
    cnt.id = 'composerCount';
    meta.appendChild(cnt);
    inner.appendChild(meta);

    wrap.appendChild(inner);

    restoreDraft(input);
    renderAttachBar();
    updateSendBtn();
    setComposerState(state.streaming);
    return wrap;
  }

  function triggerSend() {
    var inp = $('input');
    if (!inp) return;
    var val = inp.value;
    if (sendMessage(val)) {
      inp.value = '';
      if (state.currentId) delete state.drafts[state.currentId];
      autoGrow(inp);
      updateSendBtn();
    }
  }

  function updateSendBtn() {
    var inp = $('input');
    var sb = $('sendBtn');
    var cnt = $('composerCount');
    var text = inp ? inp.value : '';
    var has = !!(text.trim() || state.attachments.length);
    if (sb) sb.classList.toggle('empty', !has);
    if (cnt) {
      if (text.length >= 240) {
        cnt.textContent = '~' + estTokens(text) + ' tok';
        cnt.classList.remove('hidden');
      } else {
        cnt.classList.add('hidden');
      }
    }
  }

  function autoGrow(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    if (ta.scrollHeight > 0) ta.style.height = Math.min(Math.max(ta.scrollHeight, 40), 200) + 'px';
  }
  function setComposerState(streaming) {
    var s = $('sendBtn'), p = $('stopBtn');
    if (s) s.classList.toggle('hidden', streaming);
    if (p) p.classList.toggle('hidden', !streaming);
  }

  /* ---------- conversation list page (compact/history) ---------- */
  function convListPage() {
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');

    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('nav.chats')));
    head.appendChild(mk('p', 'page-sub', t('chat.listHint')));
    wrap.appendChild(head);

    var search = mk('div', 'search');
    search.style.marginBottom = '12px';
    var si = mk('span'); svgInto(si, 'search', 15);
    search.appendChild(si);
    var inp = mk('input');
    inp.type = 'search';
    inp.placeholder = t('chat.search');
    inp.value = state.search;
    inp.addEventListener('input', function () {
      state.search = inp.value;
      renderPanelBodyOnly();
    });
    search.appendChild(inp);
    wrap.appendChild(search);

    var body = mk('div');
    body.id = 'convListBody';
    wrap.appendChild(body);
    fillChatsBody(body);

    var foot = mk('div');
    foot.style.padding = '18px 0 0';
    var nb = mk('button', 'btn btn-primary btn-block');
    nb.type = 'button';
    var nbi = mk('span'); svgInto(nbi, 'plus', 15);
    nb.appendChild(nbi);
    nb.appendChild(mk('span', null, t('nav.newChat')));
    nb.addEventListener('click', startNewChat);
    foot.appendChild(nb);
    wrap.appendChild(foot);

    page.appendChild(wrap);
    return page;
  }

  /* ---------- providers ---------- */
  function providersListPage() {
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');
    var list = providerList();

    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('providers.title')));
    head.appendChild(mk('p', 'page-sub', t('providers.pageHint')));
    wrap.appendChild(head);

    if (!list.length) {
      var hero = mk('div', 'empty-hero');
      var ico = mk('div', 'eh-ico'); svgInto(ico, 'key', 22);
      hero.appendChild(ico);
      hero.appendChild(mk('h2', null, t('welcome.noProvider')));
      hero.appendChild(mk('p', null, t('welcome.noProviderSub')));
      var add = mk('button', 'btn btn-primary');
      add.type = 'button';
      var ai = mk('span'); svgInto(ai, 'plus', 15);
      add.appendChild(ai);
      add.appendChild(mk('span', null, t('providers.add')));
      add.addEventListener('click', addProvider);
      hero.appendChild(add);
      wrap.appendChild(hero);
    } else {
      list.forEach(function (p) {
        var ready = isProviderReady(p);
        var row = mk('button', 'row click');
        row.type = 'button';
        row.appendChild(mk('span', 'dot' + (ready ? '' : ' off')));
        var main = mk('div', 'row-main');
        main.appendChild(mk('div', 'row-title', p.name));
        main.appendChild(mk('div', 'row-sub', ready ? t('providers.connected') : t('providers.needsKey')));
        row.appendChild(main);
        row.appendChild(mk('span', 'row-val', (p.models || []).length + ' ' + t('providers.models')));
        row.addEventListener('click', function () { openProvider(p.id); });
        wrap.appendChild(row);
      });
    }

    page.appendChild(wrap);
    return page;
  }

  function renderValidationHint(p, container) {
    container.innerHTML = '';
    var v = P.validateProvider(p, { requireKey: false });
    v.errors.forEach(function (e) {
      container.appendChild(mk('p', 'help error', e));
    });
    v.warnings.forEach(function (w) {
      container.appendChild(mk('p', 'help warn', w));
    });
  }

  function providerPage(p) {
    if (!p) return providersListPage();
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');

    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('providers.connection')));
    head.appendChild(mk('p', 'page-sub', t('providers.connectionSub')));
    wrap.appendChild(head);

    var fetchBtn = mk('button', 'btn btn-sm');
    fetchBtn.id = 'fetchModelsBtn';
    fetchBtn.type = 'button';
    var fi = mk('span', 'btn-ico'); svgInto(fi, 'refresh', 13);
    fetchBtn.appendChild(fi);
    var flabel = mk('span', null, t('providers.fetchModels'));
    flabel.id = 'fetchModelsLabel';
    fetchBtn.appendChild(flabel);
    var statusHost = mk('div');
    statusHost.id = 'providerStatusHost';

    function clearProviderModels(prov) {
      prov.models = [];
      if (state.settings.activeProviderId === prov.id) state.settings.activeModel = null;
      var convChanged = false;
      state.convs.forEach(function (c) {
        if (c.providerId === prov.id && c.model) { c.model = null; convChanged = true; }
      });
      if (convChanged) saveConvs();
      delete state.providerStatus[prov.id];
      delete state.lastAutoFetch[prov.id];
    }

    function switchPreset(ty) {
      if (p.type === ty.id) return;
      var label = ty.id === 'custom' ? t('providers.custom') : ty.name;
      p.type = ty.id;
      p.protocol = ty.protocol;
      p.name = label;
      p.baseUrl = ty.baseUrl || '';
      clearProviderModels(p);
      saveSettings();
      render();
      if (ty.id === 'ollama' && P.validateProvider(p, { requireKey: false }).ok) {
        setTimeout(function () {
          autoFetchModels(p, $('fetchModelsBtn'), $('fetchModelsLabel'), $('providerStatusHost'), true);
        }, 0);
      }
    }

    /* Quick preset selector pills */
    var presets = mk('div', 'preset-row');
    P.TYPES.forEach(function (ty) {
      var label = ty.id === 'custom' ? t('providers.custom') : ty.name;
      var pb = mk('button', 'preset-pill' + (p.type === ty.id ? ' on' : ''), label);
      pb.type = 'button';
      pb.addEventListener('click', function () { switchPreset(ty); });
      presets.appendChild(pb);
    });
    wrap.appendChild(presets);

    /* Connection fields */
    var s1 = mk('div', 'sect');

    var fieldRow = mk('div', 'field-row');
    var typeField = mk('div', 'field');
    typeField.appendChild(mk('label', 'label', t('providers.type')));
    var sel = mk('select', 'input');
    P.TYPES.forEach(function (ty) {
      var label = ty.id === 'custom' ? t('providers.custom') : ty.name;
      var o = mk('option', null, label);
      o.value = ty.id;
      if (ty.id === p.type) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      switchPreset(P.typeById(sel.value));
    });
    typeField.appendChild(sel);
    fieldRow.appendChild(typeField);

    fieldRow.appendChild(textField(t('providers.name'), p.name, function (v) {
      p.name = v || P.typeById(p.type).name;
      saveSettings(); renderPanel(); renderTopbar();
    }, false));
    s1.appendChild(fieldRow);

    var valBox = mk('div');
    var urlField = textField(t('providers.baseUrl'), p.baseUrl, function (v) {
      var prevUrl = (p.baseUrl || '').trim();
      p.baseUrl = v;
      if (v !== prevUrl) {
        clearProviderModels(p);
      } else {
        delete state.providerStatus[p.id];
        delete state.lastAutoFetch[p.id];
      }
      saveSettings();
      renderValidationHint(p, valBox);
      if (v !== prevUrl) render();
      if (isProviderReady(p) && P.validateProvider(p, { requireKey: true }).ok) {
        autoFetchModels(p, $('fetchModelsBtn') || fetchBtn, $('fetchModelsLabel') || flabel, $('providerStatusHost') || statusHost, true);
      }
    }, true, 'https://api.openai.com/v1');
    s1.appendChild(urlField);
    renderValidationHint(p, valBox);
    s1.appendChild(valBox);

    s1.appendChild(secretField(p, function (force) {
      autoFetchModels(p, $('fetchModelsBtn') || fetchBtn, $('fetchModelsLabel') || flabel, $('providerStatusHost') || statusHost, force);
    }, clearProviderModels));

    /* Test connection & status feedback */
    var actionRow = mk('div', 'sect-actions');
    actionRow.style.marginTop = '12px';
    var testBtn = mk('button', 'btn btn-sm');
    testBtn.type = 'button';
    var ti = mk('span', 'btn-ico'); svgInto(ti, 'zap', 13);
    testBtn.appendChild(ti);
    var tLabel = mk('span', null, t('providers.testConnection'));
    testBtn.appendChild(tLabel);
    testBtn.addEventListener('click', function () { testConnection(p, testBtn, tLabel, statusHost); });
    actionRow.appendChild(testBtn);
    s1.appendChild(actionRow);
    renderProviderStatus(p.id, statusHost);
    s1.appendChild(statusHost);
    wrap.appendChild(s1);

    /* Models section */
    var s2 = mk('div', 'sect');
    var h2 = mk('div', 'sect-head');
    var h2l = mk('div');
    h2l.appendChild(mk('h2', 'sect-title', t('providers.modelsTitle')));
    h2l.appendChild(mk('p', 'sect-note', t('providers.modelsSub')));
    h2.appendChild(h2l);
    fetchBtn.addEventListener('click', function () { fetchModels(p, fetchBtn, flabel, statusHost); });
    h2.appendChild(fetchBtn);
    s2.appendChild(h2);

    var mToolbar = mk('div', 'model-toolbar');
    var fBox = mk('div', 'search');
    var fsi = mk('span'); svgInto(fsi, 'search', 13);
    fBox.appendChild(fsi);
    var fInp = mk('input');
    fInp.type = 'search';
    fInp.placeholder = t('providers.filterModels');
    fInp.value = state.modelFilter;
    var listHost = mk('div', 'model-list-wrap');
    listHost.id = 'providerModelsHost';
    fInp.addEventListener('input', function () {
      state.modelFilter = fInp.value;
      fillProviderModels(p, listHost);
    });
    fBox.appendChild(fInp);
    mToolbar.appendChild(fBox);

    var addRow = mk('div', 'model-add-row');
    var customInp = mk('input', 'input mono');
    customInp.type = 'text';
    customInp.placeholder = t('providers.addModelPlaceholder');
    var addMBtn = mk('button', 'btn btn-sm', t('providers.addModelBtn'));
    addMBtn.type = 'button';
    function addCustomModel() {
      var id = customInp.value.trim();
      if (!id) return;
      p.models = p.models || [];
      if (p.models.indexOf(id) >= 0) { toast(t('providers.modelExists'), 'warn'); return; }
      p.models.unshift(id);
      if (!state.settings.activeModel) {
        state.settings.activeProviderId = p.id;
        state.settings.activeModel = id;
      }
      saveSettings();
      customInp.value = '';
      fillProviderModels(p, listHost);
      renderPanel();
      renderTopbar();
      toast(t('toast.saved'), 'ok');
    }
    addMBtn.addEventListener('click', addCustomModel);
    customInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addCustomModel(); }
    });
    addRow.appendChild(customInp);
    addRow.appendChild(addMBtn);
    mToolbar.appendChild(addRow);
    s2.appendChild(mToolbar);

    fillProviderModels(p, listHost);
    s2.appendChild(listHost);
    wrap.appendChild(s2);

    /* Protocol section */
    var s3 = mk('div', 'sect');
    var h3 = mk('div', 'sect-head');
    var h3l = mk('div');
    h3l.appendChild(mk('h2', 'sect-title', t('providers.protocol')));
    h3l.appendChild(mk('p', 'sect-note', t('providers.protocolSub')));
    h3.appendChild(h3l);
    s3.appendChild(h3);
    var seg = mk('div', 'seg');
    [['openai', t('providers.protoOpenai')], ['anthropic', t('providers.protoAnthropic')], ['google', t('providers.protoGoogle')]]
      .forEach(function (pair) {
        var b = mk('button', (p.protocol || 'openai') === pair[0] ? 'on' : '', pair[1]);
        b.type = 'button';
        b.addEventListener('click', function () {
          if ((p.protocol || 'openai') === pair[0]) return;
          p.protocol = pair[0];
          clearProviderModels(p);
          saveSettings();
          render();
        });
        seg.appendChild(b);
      });
    s3.appendChild(seg);
    wrap.appendChild(s3);

    var note = mk('div', 'made', t('providers.autosave'));
    wrap.appendChild(note);

    page.appendChild(wrap);
    return page;
  }

  function renderProviderStatus(pid, host) {
    host.innerHTML = '';
    var st = state.providerStatus[pid];
    if (!st) return;
    var box = mk('div', 'status-box ' + st.kind);
    var ico = mk('span');
    svgInto(ico, st.kind === 'ok' ? 'checkCircle' : 'alert', 15);
    box.appendChild(ico);
    var main = mk('div');
    main.appendChild(mk('div', null, st.text));
    if (st.detail) main.appendChild(mk('div', 'help', st.detail));
    box.appendChild(main);
    host.appendChild(box);
  }

  function fillProviderModels(p, host) {
    host.innerHTML = '';
    var all = p.models || [];
    var q = state.modelFilter.trim().toLowerCase();
    var models = q ? all.filter(function (m) { return m.toLowerCase().indexOf(q) >= 0; }) : all;
    if (!models.length) {
      host.style.borderTop = '0';
      host.appendChild(mk('p', 'sect-note', q ? t('chat.noResults') : t('providers.noModels')));
      return;
    }
    host.style.borderTop = '';
    models.forEach(function (m) {
      var active = state.settings.activeProviderId === p.id && state.settings.activeModel === m;
      var row = mk('div', 'row click');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      var chk = mk('span', 'check' + (active ? ' on' : ''));
      if (active) svgInto(chk, 'check', 11);
      row.appendChild(chk);

      var main = mk('div', 'row-main');
      main.appendChild(mk('div', 'row-title mono', m));
      if (active) main.appendChild(mk('div', 'row-sub', t('providers.default')));
      row.appendChild(main);

      if (P.isVisionModel(m)) row.appendChild(mk('span', 'pop-badge', t('providers.vision')));

      var rm = mk('button', 'row-rm');
      rm.type = 'button';
      svgInto(rm, 'x', 13);
      rm.setAttribute('aria-label', t('providers.removeModel'));
      rm.title = t('providers.removeModel');
      rm.addEventListener('click', function (e) {
        e.stopPropagation();
        p.models = (p.models || []).filter(function (x) { return x !== m; });
        if (state.settings.activeProviderId === p.id && state.settings.activeModel === m) {
          state.settings.activeModel = p.models[0] || null;
        }
        var convChanged = false;
        state.convs.forEach(function (c) {
          if (c.providerId === p.id && c.model === m) { c.model = p.models[0] || null; convChanged = true; }
        });
        if (convChanged) saveConvs();
        saveSettings();
        fillProviderModels(p, host);
        renderPanel();
        renderTopbar();
      });
      row.appendChild(rm);

      function selectModel() {
        state.settings.activeProviderId = p.id;
        state.settings.activeModel = m;
        var c = currentConv();
        if (c) { c.providerId = p.id; c.model = m; saveConvs(); }
        saveSettings();
        render();
        toast(t('toast.modelSet') + ' ' + m, 'ok');
      }
      row.addEventListener('click', selectModel);
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectModel(); }
      });
      host.appendChild(row);
    });
  }

  function textField(label, value, onChange, mono, placeholder) {
    var f = mk('div', 'field');
    f.appendChild(mk('label', 'label', label));
    var inp = mk('input', 'input' + (mono ? ' mono' : ''));
    inp.value = value || '';
    if (placeholder) inp.placeholder = placeholder;
    inp.addEventListener('change', function () { onChange(inp.value.trim()); });
    f.appendChild(inp);
    return f;
  }

  function secretField(p, onKeyReady, onKeyChanged) {
    var f = mk('div', 'field');
    f.appendChild(mk('label', 'label', t('providers.apiKey')));
    var row = mk('div', 'input-row');
    var inp = mk('input', 'input mono');
    inp.type = 'password';
    inp.value = p.apiKey || '';
    inp.placeholder = t('providers.apiKeyPlaceholder');
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    var prevKey = (p.apiKey || '').trim();
    var help = mk('p', 'help', p.apiKey ? t('providers.keyStored') : (p.type === 'ollama' ? t('providers.keyStored') : t('providers.keyMissing')));
    if (!p.apiKey && p.type !== 'ollama') help.classList.add('warn');

    function syncKey(triggerFetch, forceFetch) {
      var nextKey = inp.value.trim();
      var changed = nextKey !== prevKey;
      prevKey = nextKey;
      p.apiKey = nextKey;
      if (changed && onKeyChanged && p.type !== 'ollama') {
        onKeyChanged(p);
        var ml = $('providerModelsHost');
        if (ml) fillProviderModels(p, ml);
        var sh = $('providerStatusHost');
        if (sh) renderProviderStatus(p.id, sh);
      } else {
        delete state.providerStatus[p.id];
      }
      saveSettings();
      help.textContent = (p.apiKey || p.type === 'ollama') ? t('providers.keyStored') : t('providers.keyMissing');
      help.className = 'help' + ((p.apiKey || p.type === 'ollama') ? '' : ' warn');
      renderPanel();
      renderTopbar();
      if (triggerFetch && onKeyReady && (p.apiKey || p.type === 'ollama')) {
        onKeyReady(!!forceFetch);
      }
    }

    inp.addEventListener('change', function () {
      clearTimeout(state.autoFetchTimers[p.id]);
      syncKey(true, true);
    });
    inp.addEventListener('input', function () {
      clearTimeout(state.autoFetchTimers[p.id]);
      var val = inp.value.trim();
      p.apiKey = val;
      if (val.length >= 8 && onKeyReady) {
        state.autoFetchTimers[p.id] = setTimeout(function () {
          syncKey(true, false);
        }, 650);
      }
    });

    row.appendChild(inp);
    var show = mk('button', 'btn btn-ghost btn-sm', t('providers.reveal'));
    show.type = 'button';
    show.addEventListener('click', function () {
      var hidden = inp.type === 'password';
      inp.type = hidden ? 'text' : 'password';
      show.textContent = hidden ? t('providers.hide') : t('providers.reveal');
    });
    row.appendChild(show);
    f.appendChild(row);
    f.appendChild(help);
    return f;
  }

  function fetchSig(p) {
    return (p.baseUrl || '').trim() + '|' + (p.apiKey || '').trim() + '|' + (p.protocol || 'openai');
  }

  function autoFetchModels(p, button, label, statusHost, force) {
    if (!p) return;
    var v = P.validateProvider(p, { requireKey: p.type !== 'ollama' });
    if (!v.ok) return;
    var sig = fetchSig(p);
    if (!force && state.lastAutoFetch[p.id] === sig) return;
    fetchModels(p, button, label, statusHost);
  }

  function testConnection(p, button, label, statusHost) {
    var v = P.validateProvider(p, { requireKey: true });
    if (!v.ok) {
      state.providerStatus[p.id] = { kind: 'error', text: v.errors[0] };
      renderProviderStatus(p.id, statusHost);
      toast(v.errors[0], 'error');
      return;
    }
    button.disabled = true;
    button.classList.add('loading');
    label.textContent = t('providers.testing');
    var started = Date.now();
    var req = P.buildModels(p);
    httpResult('GET', req.url, req.headers, '', function (status, body) {
      button.disabled = false;
      button.classList.remove('loading');
      label.textContent = t('providers.testConnection');
      var ms = Date.now() - started;
      if (status >= 200 && status < 300) {
        var models = P.parseModels(p, body);
        if (models.length) {
          p.models = models;
          if (!state.settings.activeModel || (state.settings.activeProviderId === p.id && models.indexOf(state.settings.activeModel) < 0)) {
            state.settings.activeProviderId = p.id;
            state.settings.activeModel = models[0];
          }
          state.lastAutoFetch[p.id] = fetchSig(p);
          saveSettings();
        } else {
          p.models = [];
          if (state.settings.activeProviderId === p.id) state.settings.activeModel = null;
          state.lastAutoFetch[p.id] = fetchSig(p);
          saveSettings();
        }
        state.providerStatus[p.id] = {
          kind: 'ok',
          text: t('providers.testOk') + ' · ' + ms + ' ms' + (models.length ? ' · ' + models.length + ' ' + t('providers.modelsFound') : ''),
          detail: P.friendlyUrlHost(req.url)
        };
        render();
        toast(t('providers.testOk') + ' (' + ms + ' ms)', 'ok');
      } else {
        var parsed = P.parseError(status, body);
        var cls = P.classifyError(status, parsed, p);
        state.providerStatus[p.id] = {
          kind: 'error',
          text: cls.title + (status ? ' (' + P.formatHttpStatus(status) + ')' : ''),
          detail: cls.hint + (parsed && parsed !== cls.title ? ' — ' + parsed : '')
        };
        renderProviderStatus(p.id, statusHost);
        toast(cls.title, 'error');
      }
    });
  }

  function fetchModels(p, button, label, statusHost) {
    var v = P.validateProvider(p, { requireKey: false });
    if (!v.ok) {
      if (statusHost) {
        state.providerStatus[p.id] = { kind: 'error', text: v.errors[0] };
        renderProviderStatus(p.id, statusHost);
      }
      toast(v.errors[0], 'error');
      return;
    }
    state.lastAutoFetch[p.id] = fetchSig(p);
    if (button) { button.disabled = true; button.classList.add('loading'); }
    if (label) label.textContent = t('providers.fetching');
    var req = P.buildModels(p);
    httpResult('GET', req.url, req.headers, '', function (status, body) {
      if (button) { button.disabled = false; button.classList.remove('loading'); }
      if (label) label.textContent = t('providers.fetchModels');
      if (status >= 200 && status < 300) {
        var models = P.parseModels(p, body);
        if (models.length) {
          p.models = models;
          if (!state.settings.activeModel || (state.settings.activeProviderId === p.id && models.indexOf(state.settings.activeModel) < 0)) {
            state.settings.activeProviderId = p.id;
            state.settings.activeModel = models[0];
          }
          state.providerStatus[p.id] = { kind: 'ok', text: models.length + ' ' + t('providers.modelsFound') };
          saveSettings();
          render();
          toast(models.length + ' ' + t('providers.modelsFound'), 'ok');
        } else {
          p.models = [];
          if (state.settings.activeProviderId === p.id) state.settings.activeModel = null;
          state.providerStatus[p.id] = { kind: 'warn', text: t('providers.noModels') };
          saveSettings();
          render();
          toast(t('providers.noModels'), 'warn');
        }
      } else {
        var parsed = P.parseError(status, body);
        var cls = P.classifyError(status, parsed, p);
        state.providerStatus[p.id] = {
          kind: 'error',
          text: cls.title,
          detail: cls.hint
        };
        if (statusHost) renderProviderStatus(p.id, statusHost);
        toast(parsed, 'error');
      }
    });
  }

  function addProvider() {
    var ty = P.typeById('openai');
    var p = {
      id: uid(), type: 'openai', name: ty.name, baseUrl: ty.baseUrl,
      apiKey: '', protocol: ty.protocol, models: []
    };
    state.settings.providers.push(p);
    if (!state.settings.activeProviderId) state.settings.activeProviderId = p.id;
    if (!state.settings.activeModel && p.models.length) state.settings.activeModel = p.models[0];
    saveSettings();
    state.providerId = p.id;
    state.modelFilter = '';
    state.section = 'models';
    closeOverlays();
    render();
    toast(t('providers.added'), 'ok');
  }

  function deleteProvider(p) {
    if (!p) return;
    confirmDialog(t('confirm.deleteProvider'), function () {
      state.settings.providers = providerList().filter(function (x) { return x.id !== p.id; });
      delete state.providerStatus[p.id];
      if (state.settings.activeProviderId === p.id) {
        var next = state.settings.providers[0] || null;
        state.settings.activeProviderId = next ? next.id : null;
        state.settings.activeModel = next ? ((next.models || [])[0] || null) : null;
      }
      state.providerId = null;
      saveSettings();
      render();
      toast(t('toast.saved'));
    });
  }

  /* ---------- settings pages ---------- */
  function settingsListPage() {
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');
    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('nav.settings')));
    wrap.appendChild(head);

    [['preferences', 'palette', t('appearance.title'), t('settings.appearanceSub')],
     ['export', 'download', t('export.title'), t('export.hintShort')],
     ['data', 'database', t('prefs.data'), t('data.hint')]].forEach(function (it) {
      var row = mk('button', 'row click');
      row.type = 'button';
      var ic = mk('span');
      ic.style.width = '28px'; ic.style.display = 'grid'; ic.style.color = 'var(--md-on-surface-muted)';
      svgInto(ic, it[1], 18);
      row.appendChild(ic);
      var main = mk('div', 'row-main');
      main.appendChild(mk('div', 'row-title', it[2]));
      main.appendChild(mk('div', 'row-sub', it[3]));
      row.appendChild(main);
      var ch = mk('span'); svgInto(ch, 'chevR', 16); ch.style.color = 'var(--md-on-surface-muted)';
      row.appendChild(ch);
      row.addEventListener('click', function () { openSettingsPage(it[0]); });
      wrap.appendChild(row);
    });

    var note = mk('div', 'made');
    note.appendChild(document.createTextNode(t('about.madeByPrefix') + ' '));
    note.appendChild(mk('b', null, 'Suryanarayan Panda'));
    wrap.appendChild(note);

    page.appendChild(wrap);
    return page;
  }

  function preferencesPage() {
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');

    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('appearance.title')));
    head.appendChild(mk('p', 'page-sub', t('appearance.sub')));
    wrap.appendChild(head);

    /* Theme */
    var s1 = mk('div', 'sect');
    s1.style.paddingTop = '0';
    var h1 = mk('div', 'sect-head');
    h1.appendChild(mk('h2', 'sect-title', t('appearance.theme')));
    s1.appendChild(h1);
    var seg = mk('div', 'seg');
    [['system', t('appearance.themeSystem')], ['light', t('appearance.themeLight')], ['dark', t('appearance.themeDark')]]
      .forEach(function (pair) {
        var b = mk('button', state.settings.theme === pair[0] ? 'on' : '', pair[1]);
        b.type = 'button';
        b.addEventListener('click', function () {
          state.settings.theme = pair[0];
          saveSettings(); applyTheme(); render();
        });
        seg.appendChild(b);
      });
    s1.appendChild(seg);
    wrap.appendChild(s1);

    /* Accent */
    var s2 = mk('div', 'sect');
    var h2 = mk('div', 'sect-head');
    h2.appendChild(mk('h2', 'sect-title', t('appearance.accent')));
    s2.appendChild(h2);
    var sw = mk('div', 'swatches');
    ACCENTS.forEach(function (col) {
      var b = mk('button', 'swatch' + (state.settings.accent === col ? ' on' : ''));
      b.type = 'button';
      b.style.background = col;
      b.setAttribute('aria-label', col);
      b.addEventListener('click', function () {
        state.settings.accent = col;
        saveSettings(); applyTheme(); render();
      });
      sw.appendChild(b);
    });
    s2.appendChild(sw);
    wrap.appendChild(s2);

    /* Text size */
    var s3 = mk('div', 'sect');
    var h3 = mk('div', 'sect-head');
    h3.appendChild(mk('h2', 'sect-title', t('appearance.fontSize')));
    s3.appendChild(h3);
    var rr = mk('div', 'range-row');
    var a1 = mk('span', null, 'A'); a1.style.fontSize = '12px'; a1.style.color = 'var(--md-on-surface-muted)';
    rr.appendChild(a1);
    var range = mk('input', 'range');
    range.type = 'range'; range.min = '13'; range.max = '21'; range.step = '1';
    range.value = String(state.settings.fontSize);
    range.setAttribute('aria-label', t('appearance.fontSize'));
    var val = mk('span', 'range-val', state.settings.fontSize + ' px');
    range.addEventListener('input', function () {
      state.settings.fontSize = parseInt(range.value, 10);
      val.textContent = range.value + ' px';
      applyTheme();
    });
    range.addEventListener('change', function () { saveSettings(); });
    rr.appendChild(range);
    var a2 = mk('span', null, 'A'); a2.style.fontSize = '17px'; a2.style.color = 'var(--md-on-surface-muted)';
    rr.appendChild(a2);
    rr.appendChild(val);
    s3.appendChild(rr);
    wrap.appendChild(s3);

    /* Language */
    var s4 = mk('div', 'sect');
    var h4 = mk('div', 'sect-head');
    var h4l = mk('div');
    h4l.appendChild(mk('h2', 'sect-title', t('settings.language')));
    h4l.appendChild(mk('p', 'sect-note', t('language.hint')));
    h4.appendChild(h4l);
    var follow = mk('div');
    follow.style.cssText = 'display:flex;align-items:center;gap:9px;white-space:nowrap;flex:none';
    var flTxt = mk('span', null, t('language.followSystem'));
    flTxt.style.cssText = 'font-size:12.5px;color:var(--md-on-surface-variant)';
    follow.appendChild(flTxt);
    var tg = mk('button', 'toggle' + ((state.settings.language || 'system') === 'system' ? ' on' : ''));
    tg.type = 'button';
    tg.setAttribute('aria-label', t('language.followSystem'));
    tg.setAttribute('aria-pressed', (state.settings.language || 'system') === 'system' ? 'true' : 'false');
    tg.addEventListener('click', function () {
      state.settings.language = (state.settings.language === 'system') ? 'en' : 'system';
      saveSettings(); applyLang(); render();
    });
    follow.appendChild(tg);
    h4.appendChild(follow);
    s4.appendChild(h4);

    var lr = mk('div', 'lang-row');
    LANGS.forEach(function (l) {
      var on = (state.settings.language || 'system') === l.code;
      var b = mk('button', 'lang' + (on ? ' on' : ''), l.name);
      b.type = 'button';
      b.addEventListener('click', function () {
        state.settings.language = l.code;
        saveSettings(); applyLang(); render();
      });
      lr.appendChild(b);
    });
    s4.appendChild(lr);
    wrap.appendChild(s4);

    /* Display name + global system prompt */
    var s5 = mk('div', 'sect');
    var nameField = textField(t('settings.displayName'), state.settings.displayName || '', function (v) {
      state.settings.displayName = v;
      saveSettings();
      toast(t('toast.saved'), 'ok');
    }, false, t('settings.displayNamePlaceholder'));
    nameField.appendChild(mk('p', 'help', t('settings.displayNameSub')));
    s5.appendChild(nameField);

    var pField = mk('div', 'field');
    pField.style.marginTop = '16px';
    pField.appendChild(mk('label', 'label', t('settings.systemPrompt')));
    var ta = mk('textarea', 'input');
    ta.style.cssText = 'height:auto;min-height:90px;padding:10px 12px;line-height:1.55;resize:vertical';
    ta.value = state.settings.systemPrompt || '';
    ta.placeholder = t('prompt.placeholder');
    ta.addEventListener('change', function () {
      state.settings.systemPrompt = ta.value;
      saveSettings();
      toast(t('toast.saved'), 'ok');
    });
    pField.appendChild(ta);
    pField.appendChild(mk('p', 'help', t('prompt.hint')));
    s5.appendChild(pField);
    wrap.appendChild(s5);

    page.appendChild(wrap);
    return page;
  }

  function exportPage() {
    var page = mk('div', 'page');
    page.style.paddingBottom = '8px';
    var wrap = mk('div', 'wrap');

    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('export.title')));
    head.appendChild(mk('p', 'page-sub', t('export.hint')));
    wrap.appendChild(head);

    var all = sortedConvs();
    var selectedCount = Object.keys(state.exportSel).filter(function (k) { return state.exportSel[k]; }).length;

    var toolbar = mk('div');
    toolbar.style.cssText = 'display:flex;align-items:center;gap:11px;padding-bottom:6px';
    var allOn = all.length > 0 && selectedCount === all.length;
    var allBox = mk('button', 'check' + (allOn ? ' on' : ''));
    allBox.type = 'button';
    allBox.setAttribute('aria-label', t('export.selectAll'));
    if (allOn) svgInto(allBox, 'check', 11);
    allBox.addEventListener('click', function () {
      var on = !(selectedCount === all.length && all.length > 0);
      state.exportSel = {};
      if (on) all.forEach(function (c) { state.exportSel[c.id] = true; });
      render();
    });
    toolbar.appendChild(allBox);
    var tl = mk('span');
    tl.style.cssText = 'font-size:13px;color:var(--md-on-surface-variant);flex:1';
    tl.appendChild(document.createTextNode(t('export.selectAll') + ' '));
    var cnt = mk('span', null, '· ' + all.length + ' ' + t('export.chats'));
    cnt.style.color = 'var(--md-on-surface-muted)';
    tl.appendChild(cnt);
    toolbar.appendChild(tl);
    var newest = mk('span', null, t('export.newest'));
    newest.style.cssText = 'font-size:12px;color:var(--md-on-surface-muted)';
    toolbar.appendChild(newest);
    wrap.appendChild(toolbar);

    if (!all.length) {
      wrap.appendChild(mk('p', 'sect-note', t('chat.noChats')));
    } else {
      all.slice(0, state.exportLimit).forEach(function (c) {
        var row = mk('button', 'row click');
        row.type = 'button';
        var on = !!state.exportSel[c.id];
        var box = mk('span', 'check' + (on ? ' on' : ''));
        if (on) svgInto(box, 'check', 11);
        row.appendChild(box);
        var main = mk('div', 'row-main');
        main.appendChild(mk('div', 'row-title', c.title || t('nav.newChat')));
        main.appendChild(mk('div', 'row-sub', fmtDate(c.updatedAt) + ' · ' + c.nodes.length + ' ' + t('chat.messages')));
        row.appendChild(main);
        row.addEventListener('click', function () {
          if (state.exportSel[c.id]) delete state.exportSel[c.id];
          else state.exportSel[c.id] = true;
          render();
        });
        wrap.appendChild(row);
      });
      if (all.length > state.exportLimit) {
        var more = mk('button', 'load-more');
        more.type = 'button';
        var mi = mk('span'); svgInto(mi, 'chevD', 14);
        more.appendChild(mi);
        more.appendChild(mk('span', null, t('nav.loadMore')));
        more.addEventListener('click', function () { state.exportLimit += 10; render(); });
        wrap.appendChild(more);
      }
    }

    page.appendChild(wrap);

    var selbar = mk('div', 'selbar');
    var sc = mk('div', 'selbar-count');
    sc.appendChild(mk('b', null, selectedCount + ' ' + t('export.selected')));
    var selMsgs = state.convs.filter(function (c) { return state.exportSel[c.id]; })
      .reduce(function (a, c) { return a + c.nodes.length; }, 0);
    sc.appendChild(mk('span', 'only-wide', ' · ' + selMsgs + ' ' + t('chat.messages')));
    selbar.appendChild(sc);

    var cancel = mk('button', 'btn btn-ghost btn-sm', t('common.cancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', function () { state.exportSel = {}; go('chat'); });
    selbar.appendChild(cancel);

    var mdBtn = mk('button', 'btn btn-sm');
    mdBtn.type = 'button';
    var mdi = mk('span'); svgInto(mdi, 'markdown', 14);
    mdBtn.appendChild(mdi);
    mdBtn.appendChild(mk('span', null, t('export.actionMd')));
    mdBtn.disabled = selectedCount === 0;
    mdBtn.addEventListener('click', function () { doExport('md'); });
    selbar.appendChild(mdBtn);

    var go2 = mk('button', 'btn btn-primary btn-sm');
    go2.type = 'button';
    var di = mk('span'); svgInto(di, 'download', 14);
    go2.appendChild(di);
    go2.appendChild(mk('span', null, t('export.action')));
    go2.disabled = selectedCount === 0;
    go2.addEventListener('click', function () { doExport('json'); });
    selbar.appendChild(go2);

    var box = mk('div');
    box.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0';
    box.appendChild(page);
    box.appendChild(selbar);
    return box;
  }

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
            if (n.reasoning) m.reasoning = n.reasoning;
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

  function chatsToMarkdown(chats) {
    return chats.map(function (c) {
      var lines = ['# ' + (c.title || t('nav.newChat'))];
      if (c.updatedAt) lines.push('', '_Updated: ' + fmtDate(c.updatedAt) + '_');
      lines.push('');
      activePath(c).forEach(function (n) {
        var role = n.role === 'user' ? '## You' : ('## Saathi' + (n.model ? ' (' + n.model + ')' : ''));
        lines.push(role, '');
        if (n.reasoning) lines.push('> **Reasoning:** ' + n.reasoning.replace(/\n/g, '\n> '), '');
        lines.push(n.content || '', '');
      });
      return lines.join('\n');
    }).join('\n---\n\n');
  }

  function doExport(format) {
    var ids = Object.keys(state.exportSel).filter(function (k) { return state.exportSel[k]; });
    if (!ids.length) { toast(t('export.empty'), 'warn'); return; }
    var picked = state.convs.filter(function (c) { return state.exportSel[c.id]; });
    picked.sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    if (format === 'md') {
      var md = chatsToMarkdown(picked);
      var stamp = new Date().toISOString().slice(0, 10);
      if (window.Android && window.Android.downloadFile) {
        window.Android.downloadFile(md, 'saathi-chats-' + stamp + '.md', 'text/markdown;charset=utf-8');
      } else if (window.Android && window.Android.shareText) {
        window.Android.shareText(md);
      }
    } else {
      var json = JSON.stringify(exportPayload(picked), null, 2);
      if (window.Android && window.Android.shareText) window.Android.shareText(json);
    }
    toast(t('export.done'), 'ok');
    state.exportSel = {};
    go('chat');
  }

  function importJsonText(text) {
    var parsed;
    try { parsed = JSON.parse(text); } catch (e) { return { ok: false, error: t('data.importError') }; }
    if (!parsed || parsed.app !== 'Saathi' || !Array.isArray(parsed.chats)) {
      return { ok: false, error: t('data.importError') };
    }
    var existingIds = {};
    state.convs.forEach(function (c) { existingIds[c.id] = true; });
    var count = 0;
    parsed.chats.forEach(function (raw) {
      if (!raw || !Array.isArray(raw.messages)) return;
      var cid = (raw.id && !existingIds[raw.id]) ? raw.id : uid();
      existingIds[cid] = true;
      var c = {
        id: cid,
        title: typeof raw.title === 'string' ? raw.title : '',
        createdAt: Number(raw.createdAt) || Date.now(),
        updatedAt: Number(raw.updatedAt) || Date.now(),
        providerId: raw.providerId || null,
        model: raw.model || null,
        systemPrompt: typeof raw.systemPrompt === 'string' ? raw.systemPrompt : '',
        pinned: false,
        nodes: [],
        leafId: null
      };
      var prevId = null;
      raw.messages.forEach(function (m) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
        var node = {
          id: uid(),
          parentId: prevId,
          role: m.role,
          content: typeof m.content === 'string' ? m.content : '',
          ts: Number(m.ts) || Date.now()
        };
        if (m.model) node.model = String(m.model);
        if (m.reasoning) node.reasoning = String(m.reasoning);
        if (Array.isArray(m.attachments)) {
          node.attachments = m.attachments.filter(function (a) { return a && a.kind === 'text'; });
        }
        c.nodes.push(node);
        prevId = node.id;
      });
      c.leafId = prevId;
      state.convs.push(c);
      count++;
    });
    if (!count) return { ok: false, error: t('data.importError') };
    saveConvs();
    return { ok: true, count: count };
  }

  function dataPage() {
    var page = mk('div', 'page');
    var wrap = mk('div', 'wrap');
    var head = mk('div', 'page-head');
    head.appendChild(mk('h1', 'page-title', t('prefs.data')));
    head.appendChild(mk('p', 'page-sub', t('data.hint')));
    wrap.appendChild(head);

    var s1 = mk('div', 'sect');
    s1.style.paddingTop = '0';
    var h1 = mk('div', 'sect-head');
    h1.appendChild(mk('h2', 'sect-title', t('data.storage')));
    s1.appendChild(h1);

    var stats = (window.Android && window.Android.storageStats)
      ? (parseBridgeObj(window.Android.storageStats()) || { ok: false, totalBytes: 0, limitBytes: 5 * 1024 * 1024 })
      : { ok: false, totalBytes: 0, limitBytes: 5 * 1024 * 1024 };
    if (stats.ok) {
      var pct = Math.min(100, Math.round((stats.totalBytes / stats.limitBytes) * 100));
      var topRow = mk('div', 'row');
      topRow.style.borderBottom = '0';
      topRow.style.paddingBottom = '2px';
      var rm = mk('div', 'row-main');
      rm.appendChild(mk('div', 'row-title', t('data.usageLabel')));
      topRow.appendChild(rm);
      topRow.appendChild(mk('span', 'row-val', fmtBytes(stats.totalBytes) + ' / ~' + fmtBytes(stats.limitBytes) + ' (' + pct + '%)'));
      s1.appendChild(topRow);
      var meter = mk('div', 'meter');
      var fill = mk('div', 'meter-fill' + (pct > 85 ? ' danger' : (pct > 65 ? ' warn' : '')));
      fill.style.width = Math.max(pct, stats.totalBytes > 0 ? 2 : 0) + '%';
      meter.appendChild(fill);
      s1.appendChild(meter);
    }

    var nodes = state.convs.reduce(function (a, c) { return a + c.nodes.length; }, 0);
    [['data.chatsStored', String(state.convs.length)],
     ['data.messagesStored', String(nodes)],
     ['data.providersStored', String(providerList().length)]].forEach(function (pair) {
      var row = mk('div', 'row');
      var m = mk('div', 'row-main');
      m.appendChild(mk('div', 'row-title', t(pair[0])));
      row.appendChild(m);
      row.appendChild(mk('span', 'row-val', pair[1]));
      s1.appendChild(row);
    });
    s1.appendChild(mk('p', 'help', t('data.localNote')));
    wrap.appendChild(s1);

    /* Import backup */
    var sImp = mk('div', 'sect');
    var hImp = mk('div', 'sect-head');
    var hImpL = mk('div');
    hImpL.appendChild(mk('h2', 'sect-title', t('data.importTitle')));
    hImpL.appendChild(mk('p', 'sect-note', t('data.importSub')));
    hImp.appendChild(hImpL);
    var impBtn = mk('button', 'btn btn-sm');
    impBtn.type = 'button';
    var ii = mk('span'); svgInto(ii, 'upload', 14);
    impBtn.appendChild(ii);
    impBtn.appendChild(mk('span', null, t('data.importBtn')));
    impBtn.addEventListener('click', function () {
      var inp = $('importInput');
      if (inp) inp.click();
    });
    hImp.appendChild(impBtn);
    sImp.appendChild(hImp);
    wrap.appendChild(sImp);

    /* Danger zone */
    var s2 = mk('div', 'sect');
    var h2 = mk('div', 'sect-head');
    h2.appendChild(mk('h2', 'sect-title', t('data.dangerZone')));
    s2.appendChild(h2);
    var clear = mk('button', 'btn btn-danger', t('settings.clearChats'));
    clear.type = 'button';
    clear.addEventListener('click', function () {
      confirmDialog(t('confirm.clearChats'), function () {
        state.convs = [];
        state.currentId = null;
        state.exportSel = {};
        state.drafts = {};
        saveConvs();
        newConv();
        state.section = 'chat';
        render();
        toast(t('toast.saved'), 'ok');
      });
    });
    s2.appendChild(clear);
    wrap.appendChild(s2);

    wrap.appendChild(mk('div', 'made', 'Saathi · ' + BUILD));
    page.appendChild(wrap);
    return page;
  }

  /* ================= sending / streaming ================= */
  function contextMessages(c) {
    var path = activePath(c);
    var out = [];
    var budget = 24000;
    for (var i = path.length - 1; i >= 0; i--) {
      var n = path[i];
      if (n.role === 'system' || n.error) continue;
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
  function systemPromptFor(c) { return (c && c.systemPrompt) || state.settings.systemPrompt || ''; }

  function sendMessage(text) {
    text = (text || '').trim();
    if (state.streaming) return false;
    var atts = state.attachments.slice();
    if (!text && !atts.length) return false;

    if (state.offline) {
      toast(t('chat.offline'), 'error');
      return false;
    }

    var c = currentConv() || newConv();
    var provider = effectiveProvider(c);
    var model = effectiveModel(c);
    if (!provider) { toast(t('error.noProvider'), 'error'); return false; }
    if (!model) { toast(t('error.noModel'), 'error'); return false; }
    var v = P.validateProvider(provider, { requireKey: true });
    if (!v.ok) {
      toast(v.errors[0], 'error');
      return false;
    }

    var node = addNode(c, c.leafId, 'user', text);
    if (atts.length) node.attachments = atts;
    state.attachments = [];
    if (!c.title) {
      var seed = text || (atts.length ? (atts[0].name || '') : '');
      c.title = seed.length > 44 ? seed.slice(0, 44) + '…' : seed;
    }
    state.stickBottom = true;
    saveConvs();
    renderThreadOnly();
    renderAttachBar();
    renderPanel();
    renderTopbar();
    runAssistant(c);
    return true;
  }

  function runAssistant(c) {
    var provider = effectiveProvider(c);
    var model = effectiveModel(c);
    if (!provider) { toast(t('error.noProvider'), 'error'); return; }
    if (!model) { toast(t('error.noModel'), 'error'); return; }
    var v = P.validateProvider(provider, { requireKey: true });
    if (!v.ok) { toast(v.errors[0], 'error'); return; }

    var node = addNode(c, c.leafId, 'assistant', '');
    node.model = model;
    c.providerId = provider.id;
    c.model = model;
    state.stickBottom = true;

    var msgs = contextMessages(c);
    var opts = {};
    if (typeof c.temperature === 'number' && !isNaN(c.temperature)) opts.temperature = c.temperature;
    if (typeof c.maxTokens === 'number' && c.maxTokens > 0) opts.maxTokens = c.maxTokens;
    var req = P.buildChat(provider, model, msgs, systemPromptFor(c), true, opts);
    var parser = P.createStreamParser(provider);
    var callId = 'c' + uid();
    state.streaming = true;
    state.activeCall = callId;
    window.__saathiStream = {
      node: node,
      c: c,
      provider: provider,
      callId: callId,
      parser: parser,
      rafId: null,
      dirty: false
    };
    setComposerState(true);
    renderThreadOnly();

    if (window.Android && window.Android.httpStart) {
      window.Android.httpStart(callId, 'POST', req.url, JSON.stringify(req.headers), req.body, true);
    } else {
      node.error = P.classifyError(0, 'Network bridge unavailable', provider);
      finishStreaming();
    }
  }

  function paintStreamingNow(s) {
    if (!s) return;
    s.dirty = false;
    s.rafId = null;
    var wrap = document.querySelector('.msg[data-id="' + s.node.id + '"]');
    if (!wrap) return;
    var body = wrap.querySelector('.body');
    if (!body) return;

    if (s.node.reasoning) {
      var tb = body.querySelector('.think-box');
      if (!tb) {
        tb = renderReasoningBox(s.node.reasoning, !s.node.content);
        body.insertBefore(tb, body.firstChild);
      } else {
        var tc = tb.querySelector('.think-content');
        if (tc) tc.textContent = s.node.reasoning;
      }
    }

    var target = body.querySelector('.prose');
    if (target) {
      target.innerHTML = s.node.content ? MD.render(s.node.content) : typingHtml();
      scrollBottom(false);
    }
  }

  function appendToStreaming(text, reasoning) {
    var s = window.__saathiStream;
    if (!s) return;
    if (text) s.node.content += text;
    if (reasoning) s.node.reasoning = (s.node.reasoning || '') + reasoning;
    // Fast immediate paint for small/first chunks (low TTFB + sync tests);
    // rAF-batch once message grows large so fast streams never thrash layout.
    if (s.node.content.length < 2500) {
      paintStreamingNow(s);
      return;
    }
    s.dirty = true;
    if (!s.rafId) {
      s.rafId = raf(function () { paintStreamingNow(s); });
    }
  }

  function finishStreaming() {
    var s = window.__saathiStream;
    if (s) {
      if (s.rafId && window.cancelAnimationFrame) window.cancelAnimationFrame(s.rafId);
      if (s.parser && s.parser.flush) {
        var rem = s.parser.flush();
        for (var i = 0; i < rem.length; i++) {
          if (rem[i].text) s.node.content += rem[i].text;
          if (rem[i].reasoning) s.node.reasoning = (s.node.reasoning || '') + rem[i].reasoning;
          if (rem[i].finishReason) s.node.finishReason = rem[i].finishReason;
          if (rem[i].error && !s.node.error) {
            s.node.error = P.classifyError(0, rem[i].error, s.provider);
          }
        }
      }
      s.c.updatedAt = Date.now();
      saveConvs();
    }
    state.streaming = false;
    state.activeCall = null;
    window.__saathiStream = null;
    setComposerState(false);
    renderThreadOnly();
    renderPanel();
    renderTopbar();
  }

  function stopStreaming() {
    if (state.activeCall && window.Android) window.Android.httpCancel(state.activeCall);
    var s = window.__saathiStream;
    if (s) {
      s.node.stopped = true;
      s.c.updatedAt = Date.now();
      saveConvs();
    }
    state.streaming = false;
    state.activeCall = null;
    window.__saathiStream = null;
    setComposerState(false);
    renderThreadOnly();
    renderPanel();
  }

  function regenerate(c, node) {
    if (state.streaming) return;
    var parentId = node.parentId;
    if (!nodeById(c, parentId)) return;
    c.leafId = parentId;
    runAssistant(c);
  }

  function editMessage(c, node) {
    promptDialog(t('edit.title'), t('msg.you'), node.content, function (val) {
      val = (val || '').trim();
      if (!val) return;
      addNode(c, node.parentId, 'user', val);
      saveConvs();
      render();
      runAssistant(c);
    }, true);
  }

  /* ---------- bridge callbacks ---------- */
  window.__saathiHttpStatus = function () { };
  window.__saathiHttpChunk = function (callId, chunk) {
    var s = window.__saathiStream;
    if (!s || s.callId !== callId) return;
    var events = s.parser.push(chunk);
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.error) {
        s.node.error = P.classifyError(0, ev.error, s.provider);
        continue;
      }
      if (ev.finishReason) s.node.finishReason = ev.finishReason;
      if (ev.text || ev.reasoning) appendToStreaming(ev.text || '', ev.reasoning || '');
    }
  };
  window.__saathiHttpDone = function (callId) {
    var s = window.__saathiStream;
    if (!s || s.callId !== callId) return;
    finishStreaming();
  };
  window.__saathiHttpError = function (callId, msg, status) {
    var s = window.__saathiStream;
    if (s && s.callId === callId) {
      s.node.error = P.classifyError(status || 0, msg, s.provider);
      toast(s.node.error.title, 'error');
      finishStreaming();
      return;
    }
    if (window.__saathiPending && window.__saathiPending[callId]) {
      window.__saathiPending[callId](status || 0, msg || 'Network error');
      delete window.__saathiPending[callId];
    }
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
    if (window.Android && window.Android.httpStart) {
      window.Android.httpStart(callId, method, url, JSON.stringify(headers || {}), body || '', false);
    } else {
      delete window.__saathiPending[callId];
      cb(0, 'Network bridge unavailable');
    }
  }

  /* ================= attachments ================= */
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
      r.onerror = function () { rej(new Error('read error')); };
      r.readAsDataURL(file);
    });
  }
  function readAsText(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = function () { rej(new Error('read error')); };
      r.readAsText(file);
    });
  }
  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var jobs = [];
    var errors = [];
    files.forEach(function (f) {
      if (f.type && f.type.indexOf('image/') === 0) {
        if (f.size > MAX_IMAGE_BYTES) {
          errors.push(t('chat.attachTooLarge') + ' (' + (f.name || 'image') + ')');
          return;
        }
        jobs.push(readAsDataUrl(f).then(function (url) {
          state.attachments.push({ kind: 'image', name: f.name || 'image.png', mime: f.type || 'image/png', dataUrl: url, size: f.size });
        }).catch(function () {
          errors.push(t('chat.attachReadError') + ' (' + (f.name || 'image') + ')');
        }));
      } else if (isTextFile(f)) {
        jobs.push(readAsText(f).then(function (txt) {
          if (txt.length > MAX_TEXT_CHARS) txt = txt.slice(0, MAX_TEXT_CHARS) + '\n…(truncated)';
          state.attachments.push({ kind: 'text', name: f.name || 'file.txt', mime: f.type || 'text/plain', text: txt, size: f.size });
        }).catch(function () {
          errors.push(t('chat.attachReadError') + ' (' + (f.name || 'file') + ')');
        }));
      } else {
        errors.push(t('chat.attachUnsupported'));
      }
    });
    Promise.all(jobs).then(function () {
      renderAttachBar();
      updateSendBtn();
      if (errors.length) toast(errors[0], 'warn');
    });
  }

  function renderAttachBar() {
    var bar = $('attachBar');
    if (!bar) return;
    bar.innerHTML = '';
    if (!state.attachments.length) { updateAttachHint(); return; }
    state.attachments.forEach(function (a, i) {
      var chip = mk('div', 'attach-chip');
      if (a.kind === 'image') {
        var im = mk('img');
        im.src = a.dataUrl;
        im.alt = a.name;
        im.addEventListener('click', function () { openLightbox(a.dataUrl, a.name); });
        chip.appendChild(im);
      } else {
        var fi = mk('span'); svgInto(fi, 'file', 17);
        chip.appendChild(fi);
      }
      var acm = mk('div', 'ac-meta');
      acm.appendChild(mk('span', 'ac-name', a.name));
      if (a.size != null) acm.appendChild(mk('span', 'ac-size', fmtBytes(a.size)));
      chip.appendChild(acm);
      var rm = mk('button', 'ac-rm');
      rm.type = 'button';
      svgInto(rm, 'x', 12);
      rm.setAttribute('aria-label', t('common.remove'));
      rm.addEventListener('click', function () {
        state.attachments.splice(i, 1);
        renderAttachBar();
        updateSendBtn();
      });
      chip.appendChild(rm);
      bar.appendChild(chip);
    });
    updateAttachHint();
  }

  function updateAttachHint() {
    var hint = $('attachHint');
    if (!hint) return;
    var hasImg = state.attachments.some(function (a) { return a.kind === 'image'; });
    if (!state.attachments.length) { hint.classList.add('hidden'); hint.innerHTML = ''; return; }
    var model = effectiveModel(currentConv()) || '';
    if (hasImg && !P.isVisionModel(model)) {
      hint.innerHTML = '';
      var ic = mk('span'); svgInto(ic, 'alert', 13);
      hint.appendChild(ic);
      hint.appendChild(mk('span', null, t('chat.visionHint')));
      hint.classList.add('warn');
      hint.classList.remove('hidden');
    } else {
      hint.classList.add('hidden');
      hint.innerHTML = '';
    }
  }

  /* ================= inline model switcher popover ================= */
  function closePopover() {
    var pop = $('modelPopover');
    if (pop) pop.remove();
    var chip = $('modelChip');
    if (chip) chip.setAttribute('aria-expanded', 'false');
  }
  function toggleModelPopover() {
    if ($('modelPopover')) { closePopover(); return; }
    closeModal();
    closePalette();
    var chip = $('modelChip');
    if (chip) chip.setAttribute('aria-expanded', 'true');

    var pop = mk('div', 'popover');
    pop.id = 'modelPopover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', t('models.choose'));

    var head = mk('div', 'pop-head');
    var sbox = mk('div', 'search');
    var si = mk('span'); svgInto(si, 'search', 14);
    sbox.appendChild(si);
    var sinp = mk('input');
    sinp.type = 'search';
    sinp.placeholder = t('models.search');
    sbox.appendChild(sinp);
    head.appendChild(sbox);
    pop.appendChild(head);

    var body = mk('div', 'pop-body');
    pop.appendChild(body);

    function fill(filter) {
      body.innerHTML = '';
      var q = (filter || '').trim().toLowerCase();
      var list = providerList();
      var curC = currentConv();
      var curPid = (effectiveProvider(curC) || {}).id;
      var curModel = effectiveModel(curC);
      var any = false;

      list.forEach(function (p) {
        if (!isProviderReady(p)) return;
        var models = (p.models || []).filter(function (m) {
          return !q || m.toLowerCase().indexOf(q) >= 0 || p.name.toLowerCase().indexOf(q) >= 0;
        });
        if (!models.length) return;
        any = true;
        body.appendChild(mk('div', 'pop-group', p.name));
        models.slice(0, 40).forEach(function (m) {
          var on = curPid === p.id && curModel === m;
          var item = mk('button', 'pop-item' + (on ? ' on' : ''));
          item.type = 'button';
          item.appendChild(mk('span', 'pop-item-main', m));
          if (P.isVisionModel(m)) item.appendChild(mk('span', 'pop-badge', t('providers.vision')));
          if (on) {
            var ck = mk('span'); svgInto(ck, 'check', 13);
            item.appendChild(ck);
          }
          item.addEventListener('click', function () {
            state.settings.activeProviderId = p.id;
            state.settings.activeModel = m;
            var c = currentConv();
            if (c) { c.providerId = p.id; c.model = m; saveConvs(); }
            saveSettings();
            closePopover();
            renderTopbar();
            updateAttachHint();
            toast(t('toast.modelSet') + ' ' + m, 'ok');
          });
          body.appendChild(item);
        });
      });

      if (!any) {
        body.appendChild(mk('p', 'sect-note', t('models.noneConnected')));
        body.lastChild.style.padding = '12px 10px';
      }
    }
    sinp.addEventListener('input', function () { fill(sinp.value); });
    fill('');

    var foot = mk('div', 'pop-foot');
    var mg = mk('button', 'btn btn-ghost btn-sm btn-block', t('models.manage'));
    mg.type = 'button';
    mg.addEventListener('click', function () { closePopover(); go('models'); });
    foot.appendChild(mg);
    pop.appendChild(foot);

    document.body.appendChild(pop);
    setTimeout(function () { sinp.focus(); }, 20);
  }

  /* ================= command palette (⌘K) ================= */
  function closePalette() {
    var el = $('cmdPalette');
    if (el) {
      el.remove();
      if (state.lastFocused && state.lastFocused.focus) {
        try { state.lastFocused.focus(); } catch (e) { }
      }
    }
  }
  function openPalette() {
    if ($('cmdPalette')) { closePalette(); return; }
    closePopover();
    closeModal();
    state.lastFocused = document.activeElement;

    var scrim = mk('div', 'cmd-scrim');
    scrim.id = 'cmdPalette';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', t('nav.command'));
    scrim.addEventListener('click', function (e) { if (e.target === scrim) closePalette(); });

    var box = mk('div', 'cmd-box');
    var iw = mk('div', 'cmd-input-wrap');
    var si = mk('span'); svgInto(si, 'search', 17);
    iw.appendChild(si);
    var inp = mk('input', 'cmd-input');
    inp.type = 'text';
    inp.placeholder = t('cmd.placeholder');
    iw.appendChild(inp);
    iw.appendChild(mk('span', 'kbd', 'Esc'));
    box.appendChild(iw);

    var listEl = mk('div', 'cmd-list');
    box.appendChild(listEl);
    scrim.appendChild(box);
    document.body.appendChild(scrim);

    var items = [];
    var activeIdx = 0;

    function buildItems(q) {
      q = (q || '').trim().toLowerCase();
      var res = [];
      var actions = [
        { group: t('cmd.actions'), icon: 'plus', label: t('nav.newChat'), sub: '', run: startNewChat },
        { group: t('cmd.actions'), icon: themeIcon(), label: t('cmd.toggleTheme'), sub: state.settings.theme, run: cycleTheme },
        { group: t('cmd.actions'), icon: 'models', label: t('cmd.openProviders'), sub: '', run: function () { go('models'); } },
        { group: t('cmd.actions'), icon: 'settings', label: t('cmd.openSettings'), sub: '', run: function () { openSettingsPage('preferences'); } },
        { group: t('cmd.actions'), icon: 'download', label: t('cmd.openExport'), sub: '', run: function () { openSettingsPage('export'); } }
      ];
      actions.forEach(function (a) {
        if (!q || a.label.toLowerCase().indexOf(q) >= 0) res.push(a);
      });

      sortedConvs().forEach(function (c) {
        if (convMatches(c, q)) {
          res.push({
            group: t('cmd.chats'),
            icon: c.pinned ? 'pin' : 'chat',
            label: c.title || t('nav.newChat'),
            sub: relTime(c.updatedAt),
            run: function () {
              saveCurrentDraft();
              state.currentId = c.id;
              state.attachments = [];
              state.section = 'chat';
              render();
            }
          });
        }
      });

      providerList().forEach(function (p) {
        if (!isProviderReady(p)) return;
        (p.models || []).forEach(function (m) {
          if (q && m.toLowerCase().indexOf(q) < 0 && p.name.toLowerCase().indexOf(q) < 0) return;
          if (!q && res.filter(function (x) { return x.group === t('cmd.models'); }).length >= 6) return;
          res.push({
            group: t('cmd.models'),
            icon: 'sparkles',
            label: m,
            sub: p.name,
            run: function () {
              state.settings.activeProviderId = p.id;
              state.settings.activeModel = m;
              var cur = currentConv();
              if (cur) { cur.providerId = p.id; cur.model = m; saveConvs(); }
              saveSettings();
              renderTopbar();
              toast(t('toast.modelSet') + ' ' + m, 'ok');
            }
          });
        });
      });

      return res.slice(0, 30);
    }

    function paint() {
      listEl.innerHTML = '';
      if (!items.length) {
        listEl.appendChild(mk('p', 'sect-note', t('cmd.empty')));
        listEl.lastChild.style.padding = '16px 12px';
        return;
      }
      var lastG = '';
      items.forEach(function (it, idx) {
        if (it.group !== lastG) {
          listEl.appendChild(mk('div', 'pop-group', it.group));
          lastG = it.group;
        }
        var b = mk('button', 'cmd-item' + (idx === activeIdx ? ' active' : ''));
        b.type = 'button';
        var ic = mk('span'); svgInto(ic, it.icon, 15);
        b.appendChild(ic);
        b.appendChild(mk('span', null, it.label));
        if (it.sub) b.appendChild(mk('span', 'cmd-item-sub', it.sub));
        b.addEventListener('mouseenter', function () { activeIdx = idx; updateActive(); });
        b.addEventListener('click', function () { closePalette(); it.run(); });
        listEl.appendChild(b);
      });
    }
    function updateActive() {
      var els = listEl.querySelectorAll('.cmd-item');
      for (var i = 0; i < els.length; i++) els[i].classList.toggle('active', i === activeIdx);
    }

    inp.addEventListener('input', function () {
      items = buildItems(inp.value);
      activeIdx = 0;
      paint();
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (items.length) { activeIdx = (activeIdx + 1) % items.length; updateActive(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (items.length) { activeIdx = (activeIdx - 1 + items.length) % items.length; updateActive(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[activeIdx]) { var fn = items[activeIdx].run; closePalette(); fn(); }
      }
    });

    items = buildItems('');
    paint();
    setTimeout(function () { inp.focus(); }, 15);
  }

  /* ================= image lightbox ================= */
  function closeLightbox() {
    var lb = $('lightbox');
    if (lb) lb.remove();
  }
  function openLightbox(src, alt) {
    closeLightbox();
    var lb = mk('div', 'lightbox');
    lb.id = 'lightbox';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.addEventListener('click', closeLightbox);
    var im = mk('img');
    im.src = src;
    im.alt = alt || t('chat.imagePreview');
    lb.appendChild(im);
    var cls = mk('button', 'lightbox-close');
    cls.type = 'button';
    svgInto(cls, 'x', 18);
    cls.setAttribute('aria-label', t('common.cancel'));
    cls.addEventListener('click', closeLightbox);
    lb.appendChild(cls);
    document.body.appendChild(lb);
  }

  /* ================= dialogs ================= */
  function closeModal() {
    var m = $('modalScrim');
    if (m) {
      m.remove();
      if (state.lastFocused && state.lastFocused.focus) {
        try { state.lastFocused.focus(); } catch (e) { }
      }
    }
  }
  function openModal(build) {
    closePopover();
    closePalette();
    closeModal();
    state.lastFocused = document.activeElement;
    var scrim = mk('div', 'modal-scrim');
    scrim.id = 'modalScrim';
    scrim.addEventListener('click', function (e) { if (e.target === scrim) closeModal(); });
    var card = mk('div', 'modal');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    build(card);
    scrim.appendChild(card);
    document.body.appendChild(scrim);
    raf(function () { scrim.classList.add('show'); });
    return card;
  }
  function confirmDialog(msg, onYes) {
    openModal(function (card) {
      var head = mk('div', 'modal-head');
      head.appendChild(mk('div', 'modal-title', t('common.confirm')));
      card.appendChild(head);
      var body = mk('div', 'modal-body');
      body.appendChild(mk('p', 'modal-text', msg));
      card.appendChild(body);
      var foot = mk('div', 'modal-foot');
      var cancel = mk('button', 'btn btn-ghost btn-sm', t('common.cancel'));
      cancel.type = 'button';
      cancel.addEventListener('click', closeModal);
      foot.appendChild(cancel);
      var yes = mk('button', 'btn btn-primary btn-sm', t('common.confirm'));
      yes.type = 'button';
      yes.addEventListener('click', function () { closeModal(); onYes(); });
      foot.appendChild(yes);
      card.appendChild(foot);
      setTimeout(function () { yes.focus(); }, 20);
    });
  }
  function promptDialog(title, label, value, onSave, multiline) {
    openModal(function (card) {
      var head = mk('div', 'modal-head');
      head.appendChild(mk('div', 'modal-title', title));
      card.appendChild(head);
      var body = mk('div', 'modal-body');
      body.appendChild(mk('label', 'label', label));
      var inp;
      if (multiline) {
        inp = mk('textarea', 'input');
        inp.style.cssText = 'min-height:110px;height:auto;padding:10px 12px;resize:vertical';
      } else {
        inp = mk('input', 'input');
        inp.type = 'text';
        inp.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); closeModal(); onSave(inp.value); }
        });
      }
      inp.value = value || '';
      body.appendChild(inp);
      card.appendChild(body);
      var foot = mk('div', 'modal-foot');
      var cancel = mk('button', 'btn btn-ghost btn-sm', t('common.cancel'));
      cancel.type = 'button';
      cancel.addEventListener('click', closeModal);
      foot.appendChild(cancel);
      var save = mk('button', 'btn btn-primary btn-sm', t('common.save'));
      save.type = 'button';
      save.addEventListener('click', function () { closeModal(); onSave(inp.value); });
      foot.appendChild(save);
      card.appendChild(foot);
      setTimeout(function () { inp.focus(); }, 20);
    });
  }
  function chatSettingsDialog(c) {
    if (!c) return;
    openModal(function (card) {
      var head = mk('div', 'modal-head');
      head.appendChild(mk('div', 'modal-title', t('chat.settings')));
      card.appendChild(head);

      var body = mk('div', 'modal-body');
      body.appendChild(mk('p', 'modal-text', t('chat.settingsSub')));

      var pf = mk('div', 'field');
      pf.style.marginTop = '12px';
      pf.appendChild(mk('label', 'label', t('chat.systemOverride')));
      var ta = mk('textarea', 'input');
      ta.style.cssText = 'min-height:84px;height:auto;padding:9px 11px;resize:vertical';
      ta.value = c.systemPrompt || '';
      ta.placeholder = state.settings.systemPrompt || t('prompt.placeholder');
      pf.appendChild(ta);
      body.appendChild(pf);

      var tf = mk('div', 'field');
      var tValNum = typeof c.temperature === 'number' ? c.temperature : 0.7;
      var tActive = typeof c.temperature === 'number';
      var tHead = mk('div', 'sect-head');
      tHead.style.marginBottom = '6px';
      tHead.appendChild(mk('label', 'label', t('chat.temperature')));
      var tRead = mk('span', 'range-val', tActive ? tValNum.toFixed(1) : t('chat.temperatureDefault'));
      tHead.appendChild(tRead);
      tf.appendChild(tHead);
      var tr = mk('input', 'range');
      tr.type = 'range'; tr.min = '0'; tr.max = '2'; tr.step = '0.1';
      tr.value = String(tValNum);
      tr.addEventListener('input', function () {
        tActive = true;
        tValNum = parseFloat(tr.value);
        tRead.textContent = tValNum.toFixed(1);
      });
      tf.appendChild(tr);
      body.appendChild(tf);

      var mf = mk('div', 'field');
      mf.appendChild(mk('label', 'label', t('chat.maxTokens')));
      var mi = mk('input', 'input mono');
      mi.type = 'number'; mi.min = '1'; mi.max = '128000';
      mi.placeholder = t('chat.maxTokensPlaceholder');
      mi.value = c.maxTokens ? String(c.maxTokens) : '';
      mf.appendChild(mi);
      body.appendChild(mf);

      card.appendChild(body);
      var foot = mk('div', 'modal-foot');
      var reset = mk('button', 'btn btn-ghost btn-sm', t('common.reset'));
      reset.type = 'button';
      reset.addEventListener('click', function () {
        c.systemPrompt = ''; c.temperature = null; c.maxTokens = null;
        saveConvs(); closeModal(); renderTopbar(); toast(t('toast.saved'), 'ok');
      });
      foot.appendChild(reset);
      var cancel = mk('button', 'btn btn-ghost btn-sm', t('common.cancel'));
      cancel.type = 'button';
      cancel.addEventListener('click', closeModal);
      foot.appendChild(cancel);
      var save = mk('button', 'btn btn-primary btn-sm', t('common.save'));
      save.type = 'button';
      save.addEventListener('click', function () {
        c.systemPrompt = ta.value;
        c.temperature = tActive ? tValNum : null;
        var mv = parseInt(mi.value, 10);
        c.maxTokens = (mv && mv > 0) ? mv : null;
        saveConvs(); closeModal(); renderTopbar(); toast(t('toast.saved'), 'ok');
      });
      foot.appendChild(save);
      card.appendChild(foot);
    });
  }

  function menuDialog(title, items) {
    openModal(function (card) {
      var head = mk('div', 'modal-head');
      head.appendChild(mk('div', 'modal-title', title));
      card.appendChild(head);
      var body = mk('div', 'modal-body');
      body.style.padding = '6px';
      items.forEach(function (it) {
        if (it.sep) { body.appendChild(mk('div', 'menu-sep')); return; }
        var b = mk('button', 'menu-item' + (it.danger ? ' danger' : ''));
        b.type = 'button';
        var ic = mk('span'); svgInto(ic, it.icon, 16);
        b.appendChild(ic);
        b.appendChild(mk('span', null, it.label));
        b.addEventListener('click', function () { closeModal(); it.action(); });
        body.appendChild(b);
      });
      card.appendChild(body);
    });
  }

  function convMenu(c) {
    menuDialog(c.title || t('nav.newChat'), [
      { icon: 'pin', label: c.pinned ? t('nav.unpin') : t('nav.pin'), action: function () { togglePin(c); } },
      { icon: 'edit', label: t('nav.rename'), action: function () { renameConv(c); } },
      { icon: 'copyDoc', label: t('nav.duplicate'), action: function () { duplicateConv(c); } },
      { sep: true },
      { icon: 'markdown', label: t('nav.exportMd'), action: function () { exportSingleMd(c); } },
      { icon: 'share', label: t('nav.share'), action: function () { shareConv(c); } },
      { sep: true },
      { icon: 'trash', label: t('nav.delete'), danger: true, action: function () { deleteConv(c); } }
    ]);
  }
  function providerMenu(p) {
    if (!p) return;
    menuDialog(p.name, [
      { icon: 'trash', label: t('providers.deleteProvider'), danger: true, action: function () { deleteProvider(p); } }
    ]);
  }
  function togglePin(c) {
    c.pinned = !c.pinned;
    saveConvs();
    renderPanel();
    toast(c.pinned ? t('toast.pinned') : t('toast.unpinned'));
  }
  function duplicateConv(c) {
    var copy = JSON.parse(JSON.stringify(c));
    copy.id = uid();
    copy.pinned = false;
    copy.title = (c.title || t('nav.newChat')) + ' (copy)';
    copy.createdAt = Date.now();
    copy.updatedAt = Date.now();
    state.convs.unshift(copy);
    state.currentId = copy.id;
    saveConvs();
    state.section = 'chat';
    render();
    toast(t('toast.duplicated'), 'ok');
  }
  function exportSingleMd(c) {
    var md = chatsToMarkdown([c]);
    var slug = (c.title || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'chat';
    if (window.Android && window.Android.downloadFile) {
      window.Android.downloadFile(md, slug + '.md', 'text/markdown;charset=utf-8');
    } else if (window.Android && window.Android.shareText) {
      window.Android.shareText(md);
    }
    toast(t('export.done'), 'ok');
  }
  function renameConv(c) {
    promptDialog(t('nav.rename'), t('nav.rename'), c.title, function (v) {
      v = (v || '').trim();
      if (!v) return;
      c.title = v;
      c.updatedAt = Date.now();
      saveConvs();
      render();
    });
  }
  function shareConv(c) {
    var path = activePath(c);
    var txt = path.map(function (n) {
      return (n.role === 'user' ? t('msg.you') : t('msg.assistant')) + ':\n' + n.content;
    }).join('\n\n');
    if (window.Android && window.Android.shareText) window.Android.shareText(txt);
  }
  function deleteConv(c) {
    confirmDialog(t('confirm.deleteChat'), function () {
      state.convs = state.convs.filter(function (x) { return x.id !== c.id; });
      delete state.drafts[c.id];
      if (state.currentId === c.id) state.currentId = state.convs.length ? sortedConvs()[0].id : null;
      saveConvs();
      render();
    });
  }
  function startNewChat() {
    saveCurrentDraft();
    newConv();
    saveConvs();
    state.attachments = [];
    state.section = 'chat';
    closeOverlays();
    render();
    var inp = $('input');
    if (inp) inp.focus();
  }
  function copyText(text) {
    if (window.Android && window.Android.copyText) window.Android.copyText(text);
    toast(t('toast.copied'));
  }

  /* ================= render ================= */
  function render() {
    var c = currentConv();
    document.title = (state.section === 'chat' && c && c.title) ? c.title + ' · Saathi' : 'Saathi';
    renderRail();
    renderTabs();
    renderPanel();
    renderTopbar();
    renderView();
  }

  /* ================= global wiring ================= */
  function wire() {
    /* M3 ink ripple feedback */
    document.addEventListener('pointerdown', function (e) {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      var target = e.target.closest && e.target.closest('.btn, .rail-pill, .tab-pill, .rail-mark, .conv, .prov, .sect-row, .sugg-item, .lang, .preset-pill, .seg button, .te-pill, .chip, .menu-item, .cmd-item, .pop-item');
      if (!target || target.disabled) return;
      target.classList.add('ripple-host');
      var rect = target.getBoundingClientRect();
      var size = Math.max(rect.width, rect.height);
      var r = document.createElement('span');
      r.className = 'm3-ripple';
      r.style.width = r.style.height = size + 'px';
      r.style.left = (e.clientX - rect.left - size / 2) + 'px';
      r.style.top = (e.clientY - rect.top - size / 2) + 'px';
      target.appendChild(r);
      setTimeout(function () { if (r.parentNode) r.remove(); }, 560);
    });

    $('fileInput').addEventListener('change', function (e) {
      addFiles(e.target.files);
      e.target.value = '';
    });

    var imp = $('importInput');
    if (imp) {
      imp.addEventListener('change', function (e) {
        var f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        readAsText(f).then(function (txt) {
          var res = importJsonText(txt);
          if (res.ok) {
            render();
            toast(t('data.importSuccess').replace('{n}', String(res.count)), 'ok');
          } else {
            toast(res.error, 'error');
          }
        }).catch(function () {
          toast(t('chat.attachReadError'), 'error');
        });
      });
    }

    /* Raw unescaped copy button inside code blocks */
    document.addEventListener('click', function (e) {
      var cp = e.target.closest && e.target.closest('.code-copy');
      if (cp) {
        var codeText = '';
        var block = cp.closest('.code');
        var codeEl = block ? block.querySelector('pre code') : null;
        if (codeEl) {
          codeText = codeEl.textContent || '';
        } else {
          try { codeText = decodeURIComponent(cp.getAttribute('data-code') || ''); }
          catch (err) { codeText = ''; }
        }
        copyText(codeText);
        cp.classList.add('done');
        var sp = cp.querySelector('span');
        if (sp) sp.textContent = t('chat.copied');
        clearTimeout(cp._t);
        cp._t = setTimeout(function () {
          cp.classList.remove('done');
          if (sp) sp.textContent = t('chat.copy');
        }, 1600);
        return;
      }

      // Click outside model popover closes it
      var pop = $('modelPopover');
      if (pop && !pop.contains(e.target) && !(e.target.closest && e.target.closest('#modelChip'))) {
        closePopover();
      }
    });

    /* Keyboard shortcuts */
    document.addEventListener('keydown', function (e) {
      var mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') {
        if ($('lightbox')) { closeLightbox(); return; }
        if ($('cmdPalette')) { closePalette(); return; }
        if ($('modalScrim')) { closeModal(); return; }
        if ($('modelPopover')) { closePopover(); return; }
        return;
      }
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openPalette();
        return;
      }
      if (mod && e.key === '\\') {
        e.preventDefault();
        togglePanel();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        startNewChat();
      }
    });

    /* Drag & drop files into chat */
    var dragDepth = 0;
    var overlay = $('dragOverlay');
    updateDragCard();
    document.addEventListener('dragenter', function (e) {
      if (!e.dataTransfer || !e.dataTransfer.types || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return;
      e.preventDefault();
      dragDepth++;
      if (overlay) overlay.classList.remove('hidden');
    });
    document.addEventListener('dragover', function (e) {
      if (!e.dataTransfer || !e.dataTransfer.types || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return;
      e.preventDefault();
    });
    document.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && overlay) overlay.classList.add('hidden');
    });
    document.addEventListener('drop', function (e) {
      dragDepth = 0;
      if (overlay) overlay.classList.add('hidden');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault();
        if (state.section !== 'chat') go('chat');
        addFiles(e.dataTransfer.files);
      }
    });

    /* Network status */
    function syncOnline() {
      if (window.Android && typeof window.Android.isOnline === 'function') {
        try { state.offline = !window.Android.isOnline(); }
        catch (e) { state.offline = typeof navigator !== 'undefined' && navigator.onLine === false; }
      } else {
        state.offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      }
      if (state.offline) showSysBanner(t('chat.offline'), 'offline');
      else hideSysBanner();
    }
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    syncOnline();

    /* Global error boundary */
    window.addEventListener('error', function (e) {
      if (!e || !e.message || /ResizeObserver/i.test(e.message)) return;
      showSysBanner(t('error.unexpected') + ': ' + e.message, 'error');
    });
    window.addEventListener('unhandledrejection', function (e) {
      var reason = e && e.reason ? (e.reason.message || String(e.reason)) : '';
      if (/AbortError/i.test(reason)) return;
      showSysBanner(t('error.unexpected') + (reason ? ': ' + reason : ''), 'error');
    });

    /* System theme changes */
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var fn = function () { if (state.settings.theme === 'system') { applyTheme(); renderRail(); } };
      if (mq.addEventListener) mq.addEventListener('change', fn);
      else if (mq.addListener) mq.addListener(fn);
    }

    var lastCompact = isCompact();
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        var now = isCompact();
        if (now !== lastCompact) { lastCompact = now; applyTheme(); render(); }
      }, 120);
    });
  }

  window.Saathi = {
    onBack: function () {
      if ($('lightbox')) { closeLightbox(); return true; }
      if ($('cmdPalette')) { closePalette(); return true; }
      if ($('modalScrim')) { closeModal(); return true; }
      if ($('modelPopover')) { closePopover(); return true; }
      return goBack();
    }
  };

  /* ================= splash ================= */
  function dismissSplash() {
    var el = $('splash');
    if (!el) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      el.classList.add('hide');
      return;
    }
    setTimeout(function () { el.classList.add('hide'); }, 950);
  }

  /* Remove exact hardcoded demo model lists saved by older Saathi-Android builds (<= 44d17a7). */
  var LEGACY_DEMO_MODELS = {
    openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3-mini'],
    anthropic: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022'],
    gemini: ['gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-pro', 'gemini-1.5-flash'],
    deepseek: ['deepseek-chat', 'deepseek-reasoner'],
    groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
    openrouter: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'google/gemini-flash-1.5'],
    qwen: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen2.5-72b-instruct'],
    ollama: ['llama3.1', 'qwen2.5', 'mistral']
  };
  function stripLegacyDemoModels() {
    var changed = false;
    state.settings.providers.forEach(function (p) {
      if (!p || !Array.isArray(p.models) || !p.models.length) return;
      var legacy = LEGACY_DEMO_MODELS[p.type];
      if (!legacy || p.models.length !== legacy.length) return;
      var a = p.models.slice().sort().join('\0');
      var b = legacy.slice().sort().join('\0');
      if (a !== b) return;
      p.models = [];
      if (state.settings.activeProviderId === p.id && legacy.indexOf(state.settings.activeModel) >= 0) {
        state.settings.activeModel = null;
      }
      changed = true;
    });
    if (changed) saveSettings();
  }

  /* ================= boot ================= */
  var booted = false;
  function boot() {
    if (booted) return;
    booted = true;
    var stored = readStore('settings', {});
    state.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), stored || {});
    if (/^#0[de]6b5[8b]$/i.test(state.settings.accent || '')) state.settings.accent = '#006A5B';
    if (!Array.isArray(state.settings.providers)) state.settings.providers = [];
    stripLegacyDemoModels();
    state.convs = readStore('conversations', []) || [];
    if (!Array.isArray(state.convs)) state.convs = [];

    try {
      state.sysLocale = window.Android ? window.Android.systemLocale() : (navigator.language || 'en');
    } catch (e) { state.sysLocale = navigator.language || 'en'; }

    applyTheme();
    applyLang();

    if (!state.convs.length) newConv();
    else state.currentId = sortedConvs()[0].id;

    wire();
    render();

    if (state.bootWarnings.length) {
      showSysBanner(state.bootWarnings[0], 'error');
    }
    dismissSplash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
