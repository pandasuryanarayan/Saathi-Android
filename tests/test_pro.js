/* Saathi — error control, security, markdown fixes, and rich features suite. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { ok++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  -> ' + JSON.stringify(extra))); }
}
function eq(name, a, b) { check(name, a === b, { got: a, want: b }); }

const stored = {
  settings: JSON.stringify({
    theme: 'light', accent: '#0D6B58', fontSize: 15, language: 'en',
    displayName: 'Alex',
    providers: [{
      id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o', 'gpt-4o-mini']
    }],
    activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: 'Be concise.'
  }),
  conversations: JSON.stringify([
    {
      id: 'c1', title: 'Alpha thread', createdAt: 1000, updatedAt: Date.now() - 1000,
      providerId: 'p1', model: 'gpt-4o', pinned: false, systemPrompt: '',
      nodes: [
        { id: 'u1', parentId: null, role: 'user', content: 'Explain quantum tunneling clearly', ts: 1000 },
        { id: 'a1', parentId: 'u1', role: 'assistant', content: 'Particles can cross barriers.', ts: 1001, model: 'gpt-4o' }
      ],
      leafId: 'a1'
    }
  ])
};

const calls = [];
let writeShouldFail = false;
let downloaded = [];

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const { window } = dom;
const doc = window.document;

window.Android = {
  systemLocale: () => 'en-US',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => {
    if (writeShouldFail) return { ok: false, quota: true, error: 'Browser storage is full.' };
    stored[k] = v;
    return { ok: true };
  },
  deleteStore: (k) => { delete stored[k]; return { ok: true }; },
  storageStats: () => ({ ok: true, totalBytes: 24576, limitBytes: 5 * 1024 * 1024, keys: {} }),
  httpStart: (id, method, url, headers, body, stream) => { calls.push({ id, method, url, headers, body, stream }); },
  httpCancel: () => { },
  copyText: () => { },
  shareText: () => { },
  downloadFile: (text, filename, mime) => { downloaded.push({ text, filename, mime }); return true; },
  toast: () => { }
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() { }, addListener() { } });

for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js',
                 'js/providers.js', 'js/tree.js', 'js/app.js']) {
  window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const $ = (s) => doc.querySelector(s);
const $$ = (s) => Array.from(doc.querySelectorAll(s));
const byText = (sel, text) => $$(sel).find((e) => (e.textContent || '').trim().toLowerCase().includes(text.toLowerCase()));
const P = window.SaathiProviders;
const MD = window.SaathiMarkdown;

console.log('--- provider validation & error classification ---');
check('no provider preset has predefined models', P.TYPES.every((ty) => Array.isArray(ty.models) && ty.models.length === 0));
check('valid provider passes', P.validateProvider({ type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1' }).ok);
check('missing url rejected', !P.validateProvider({ type: 'openai', baseUrl: '', apiKey: 'sk-1' }).ok);
check('bad protocol rejected', !P.validateProvider({ type: 'openai', baseUrl: 'ftp://example.com', apiKey: 'sk-1' }).ok);
check('missing key rejected for openai', !P.validateProvider({ type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '' }).ok);
check('ollama works without key', P.validateProvider({ type: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '' }).ok);
check('ollama emits CORS warning', P.validateProvider({ type: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '' }).warnings.some((w) => w.includes('OLLAMA_ORIGINS')));

eq('401 classified as auth', P.classifyError(401, 'bad key', { name: 'OpenAI' }).kind, 'auth');
eq('429 classified as rate_limit', P.classifyError(429, 'slow down', { name: 'OpenAI' }).kind, 'rate_limit');
eq('404 classified as not_found', P.classifyError(404, 'missing model', { name: 'OpenAI' }).kind, 'not_found');
eq('408 classified as timeout', P.classifyError(408, 'request timed out', { name: 'OpenAI' }).kind, 'timeout');
eq('503 classified as server', P.classifyError(503, 'down', { name: 'OpenAI' }).kind, 'server');
check('ollama network hint mentions OLLAMA_ORIGINS', P.classifyError(0, 'Could not reach', { name: 'Ollama', type: 'ollama' }).hint.includes('OLLAMA_ORIGINS'));
check('HTML 502 error stripped cleanly', !P.parseError(502, '<html><body><h1>502 Bad Gateway</h1></body></html>').includes('<html>'));
check('Google array error parsed', P.parseError(400, '[{"error":{"message":"Invalid key"}}]') === 'Invalid key');

console.log('--- streaming parser flush, reasoning & safety ---');
const sp1 = P.createStreamParser({ protocol: 'openai' });
const ev1 = sp1.push('data: {"choices":[{"delta":{"reasoning_content":"Think..."}}]}\n');
eq('openai reasoning parsed', ev1[0] && ev1[0].reasoning, 'Think...');
sp1.push('data: {"choices":[{"delta":{"content":"End"}}]}');
const fl1 = sp1.flush();
eq('stream flush drains trailing line', fl1[0] && fl1[0].text, 'End');

const sp2 = P.createStreamParser({ protocol: 'google' });
const ev2 = sp2.push('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n');
check('google safety block surfaced', ev2[0] && ev2[0].error.includes('SAFETY'));

const sp3 = P.createStreamParser({ protocol: 'anthropic' });
const ev3 = sp3.push('event: error\ndata: {"type":"error","error":{"message":"overloaded"}}\n');
check('anthropic stream error surfaced', ev3[0] && ev3[0].error === 'overloaded');

console.log('--- markdown bug fixes & highlighting ---');
const mdInline = MD.render('Use `foo_bar_baz` and `*ptr` carefully.');
check('inline code not mangled by italics', mdInline.includes('<code>foo_bar_baz</code>') && !mdInline.includes('<em>bar</em>'), mdInline);
const mdQuote = MD.render('> Quoted text here');
check('blockquote actually renders', mdQuote.includes('<blockquote>Quoted text here</blockquote>'), mdQuote);
const mdCode = MD.render('```html\n<div class="a">x && y</div>\n```');
const tmp = doc.createElement('div');
tmp.innerHTML = mdCode;
const rawDecoded = decodeURIComponent(tmp.querySelector('.code-copy').getAttribute('data-code'));
check('data-code holds unescaped raw code', rawDecoded.includes('<div class="a">x && y</div>'), rawDecoded);
const mdUrl = MD.render('See https://example.com.');
check('bare url excludes trailing period', mdUrl.includes('href="https://example.com"') && mdUrl.includes('</a>.'), mdUrl);
const mdPipe = MD.render('Check a || b in prose.');
check('pipes in prose do not break into table', mdPipe.includes('<p>Check a || b in prose.</p>'), mdPipe);
const mdTask = MD.render('- [x] Done\n- [ ] Todo');
check('task list renders checkboxes', mdTask.includes('task-box on') && mdTask.includes('task-li'), mdTask);
const mdTbl = MD.render('| A | B |\n|---|---|\n| 1 | 2 |');
check('table wrapped for horizontal scroll', mdTbl.includes('class="table-wrap"'), mdTbl);
const hl = MD.highlightCode('const x = 42; // hi', 'js');
check('syntax highlighter marks kw/num/cm', hl.includes('class="kw"') && hl.includes('class="num"') && hl.includes('class="cm"'), hl);

console.log('--- buildChat optional parameters ---');
const reqOpts = P.buildChat(
  { id: 'openai', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k' },
  'gpt-4o', [{ role: 'user', content: 'hi' }], 'sys', true, { temperature: 0.3, maxTokens: 512 }
);
const rb = JSON.parse(reqOpts.body);
eq('temperature included when specified', rb.temperature, 0.3);
eq('max_tokens included when specified', rb.max_tokens, 512);

console.log('--- UI: streaming error recovery & stopped state ---');
calls.length = 0;
$('#input').value = 'Trigger 401';
$('#sendBtn').click();
eq('request started', calls.length, 1);
window.__saathiHttpError(calls[0].id, 'Incorrect API key', 401);
check('error card rendered instead of endless typing', !!$('.err-card') && !$('.msg-ai .typing'));
check('error card offers provider settings button', !!byText('.err-card .btn', 'Open provider settings'));
check('error card shows technical details toggle', !!$('.err-details summary'));

calls.length = 0;
$('#input').value = 'Trigger stop';
$('#sendBtn').click();
$('#stopBtn').click();
check('stopped notice shown instead of endless typing', !$('.msg-ai .typing') && !!byText('.notice-inline', 'stopped'));

console.log('--- UI: reasoning accordion ---');
calls.length = 0;
$('#input').value = 'Think hard';
$('#sendBtn').click();
window.__saathiHttpChunk(calls[0].id, 'data: {"choices":[{"delta":{"reasoning_content":"Step 1: check."}}]}\n\n');
window.__saathiHttpChunk(calls[0].id, 'data: {"choices":[{"delta":{"content":"Answer."}}]}\n\n');
window.__saathiHttpDone(calls[0].id);
check('reasoning accordion rendered', !!$('.think-box') && $('.think-content').textContent.includes('Step 1'));

console.log('--- UI: full-text search & pinning ---');
const searchInp = $('#panel input[type="search"]');
searchInp.value = 'quantum';
searchInp.dispatchEvent(new window.Event('input'));
eq('full-text search finds message content', $$('#panel .conv').length, 1);
check('search shows match snippet', ($('#panel .conv-snip') || {}).textContent.toLowerCase().includes('quantum'));
searchInp.value = '';
searchInp.dispatchEvent(new window.Event('input'));

$('#panel .item-more').click();
byText('.menu-item', 'Pin chat').click();
check('pinned section appears in panel', !!byText('#panel .group-label', 'Pinned'));

console.log('--- UI: single Markdown export ---');
downloaded.length = 0;
$('#panel .item-more').click();
byText('.menu-item', 'Export Markdown').click();
check('markdown file downloaded', downloaded.length === 1 && downloaded[0].filename.endsWith('.md') && downloaded[0].text.includes('Alpha thread'));

console.log('--- UI: model switcher popover ---');
$('#modelChip').click();
check('model popover opens inline', !!$('#modelPopover'));
byText('#modelPopover .pop-item', 'gpt-4o-mini').click();
check('model switched inline and popover closed', !$('#modelPopover') && $('#modelChip').textContent.includes('gpt-4o-mini'));

console.log('--- UI: command palette (Ctrl+K) ---');
doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
check('command palette opens on Ctrl+K', !!$('#cmdPalette'));
doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
check('command palette closes on Escape', !$('#cmdPalette'));

console.log('--- UI: sidebar collapse ---');
doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: '\\', ctrlKey: true }));
check('panel collapses on Ctrl+\\', $('#app').classList.contains('panel-collapsed'));
doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: '\\', ctrlKey: true }));
check('panel expands on Ctrl+\\', !$('#app').classList.contains('panel-collapsed'));

console.log('--- UI: storage quota error banner ---');
writeShouldFail = true;
$('#input').value = 'Save fail test';
$('#sendBtn').click();
check('storage quota failure shows persistent banner', !$('#sysBanner').classList.contains('hidden') && $('#sysBanner').textContent.includes('full'));
writeShouldFail = false;

console.log('--- UI: data page storage meter & import ---');
$$('#rail .rail-btn')[3].click();
byText('#panel .sect-row', 'Data').click();
check('storage usage meter rendered', !!$('.meter-fill'));
check('import backup control present', !!byText('.btn', 'Import JSON'));

console.log('--- UI: models page test connection & custom model ---');
$$('#rail .rail-btn')[2].click();
check('preset pills rendered', $$('.preset-pill').length === P.TYPES.length);
check('test connection button present', !!byText('.btn', 'Test connection'));
const addModelInp = $('.model-add-row input');
addModelInp.value = 'my-custom-model';
byText('.model-add-row .btn', 'Add').click();
check('custom model added to list', !!byText('.model-list-wrap .row-title', 'my-custom-model'));

console.log('--- UI & data: complete 14-language localization ---');
const enKeys = Object.keys(window.SaathiI18n.STR.en);
const extraTables = window.SAATHI_I18N_EXTRA;
const targetLangs = ['as', 'bn', 'gu', 'hi', 'kn', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'ta', 'te'];
let rawMissing = 0;
let placeholderMismatch = 0;
for (const code of targetLangs) {
  const dict = extraTables[code] || {};
  for (const k of enKeys) {
    if (dict[k] == null || dict[k] === '') rawMissing++;
    else if (window.SaathiI18n.STR.en[k].includes('{n}') && !dict[k].includes('{n}')) placeholderMismatch++;
  }
}
eq('all 13 Indic tables define every key directly (no missing keys)', rawMissing, 0);
eq('all {n} placeholders preserved across 13 languages', placeholderMismatch, 0);

// Switch to Hindi and confirm nav, sidebar, headings, subtitle, drag hint & html lang all switch
$$('#rail .rail-btn')[3].click();
byText('.lang', 'हिन्दी').click();
eq('html lang updates to hi', doc.documentElement.lang, 'hi');
check('rail labels translated to Hindi', $$('#rail .rail-label')[0].textContent === 'चैट' && $$('#rail .rail-label')[3].textContent === 'सेटिंग्स', $$('#rail .rail-label').map((e) => e.textContent));
check('settings sidebar rows translated to Hindi', ($('#panel .sect-row') || {}).textContent.includes('दिखावट'));
check('appearance subtitle translated to Hindi', ($('.page-sub') || {}).textContent.includes('थीम'));
check('drag overlay hint translated to Hindi', ($('#dragCard') || {}).textContent.includes('संलग्न'));
check('data & storage row translated to Hindi', !!byText('#panel .sect-row', 'डेटा'));

// Check Chat view in Hindi
$$('#rail .rail-btn')[0].click();
check('panel search placeholder translated to Hindi', $('#panel input[type="search"]').placeholder.includes('खोजें'));
check('composer hint translated to Hindi', ($('.composer-hint') || {}).textContent.includes('Enter'));
check('pinned section header translated to Hindi', !!byText('#panel .group-label', 'पिन'));

// Check Providers view in Hindi
$$('#rail .rail-btn')[2].click();
check('provider Connection heading translated to Hindi', ($('.page-title') || {}).textContent === 'कनेक्शन');
check('Test connection button translated to Hindi', !!byText('.btn', 'कनेक्शन जाँचें'));

// Switch to Tamil and verify full page update
$$('#rail .rail-btn')[3].click();
byText('.lang', 'தமிழ்').click();
eq('html lang updates to ta', doc.documentElement.lang, 'ta');
check('rail labels translated to Tamil', $$('#rail .rail-label')[0].textContent === 'அரட்டை');
byText('.lang', 'English').click();
eq('html lang restores to en', doc.documentElement.lang, 'en');

console.log('--- stale model clearing & legacy demo migration ---');
// Switch to Models page and verify changing API key, baseUrl, protocol, preset & custom clears stale models
$$('#rail .rail-btn')[2].click();
check('custom model present before edits', $$('.model-list-wrap .row-title').length > 0);
const keyInput = $('input[type="password"]');
keyInput.value = 'sk-different-key-999';
keyInput.dispatchEvent(new window.Event('change', { bubbles: true }));
eq('changing api key clears stale models', JSON.parse(stored.settings).providers[0].models.length, 0);
eq('changing api key clears activeModel', JSON.parse(stored.settings).activeModel, null);

// Re-add a model, then change baseUrl -> clears stale models
$('.model-add-row input').value = 'temp-url-model';
byText('.model-add-row .btn', 'Add').click();
check('temp model added before baseUrl change', JSON.parse(stored.settings).providers[0].models.includes('temp-url-model'));
const urlInput = $('input[placeholder="https://api.openai.com/v1"]');
urlInput.value = 'https://example.com/v1';
urlInput.dispatchEvent(new window.Event('change', { bubbles: true }));
eq('changing baseUrl clears stale models', JSON.parse(stored.settings).providers[0].models.length, 0);

// Re-add a model, then switch protocol -> clears stale models
$('.model-add-row input').value = 'temp-proto-model';
byText('.model-add-row .btn', 'Add').click();
byText('.seg button', 'Anthropic').click();
eq('changing protocol clears stale models', JSON.parse(stored.settings).providers[0].models.length, 0);

// Re-add a model, then switch preset to Custom -> clears models AND baseUrl
$('.model-add-row input').value = 'temp-preset-model';
byText('.model-add-row .btn', 'Add').click();
byText('.preset-pill', 'Custom').click();
eq('switching to Custom preset clears stale models', JSON.parse(stored.settings).providers[0].models.length, 0);
eq('switching to Custom preset clears stale baseUrl', JSON.parse(stored.settings).providers[0].baseUrl, '');

// Switch preset to OpenAI, add a model, then simulate testConnection returning empty list
byText('.preset-pill', 'OpenAI').click();
$('.model-add-row input').value = 'stale-test-model';
byText('.model-add-row .btn', 'Add').click();
const beforeCalls = calls.length;
byText('.btn', 'Test connection').click();
const testCall = calls[beforeCalls];
check('testConnection issued request', !!testCall);
if (testCall) window.__saathiHttpResult(testCall.id, 200, JSON.stringify({ data: [] }));
eq('empty testConnection clears stale models', JSON.parse(stored.settings).providers[0].models.length, 0);

// Boot migration: exact legacy demo list from 44d17a7 is stripped while custom list is kept
{
  const migStore = {
    settings: JSON.stringify({
      theme: 'light', accent: '#006A5B', fontSize: 15, language: 'en',
      providers: [
        { id: 'leg1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: '', protocol: 'openai',
          models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3-mini'] },
        { id: 'real1', type: 'openai', name: 'Real', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-real', protocol: 'openai',
          models: ['gpt-5-live'] }
      ],
      activeProviderId: 'leg1', activeModel: 'gpt-4o'
    }),
    conversations: '[]'
  };
  const migDom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
  const mw = migDom.window;
  mw.Android = {
    systemLocale: () => 'en-IN',
    readStore: (k) => migStore[k] || '',
    writeStore: (k, v) => { migStore[k] = v; return JSON.stringify({ ok: true }); },
    deleteStore: (k) => { delete migStore[k]; return JSON.stringify({ ok: true }); },
    httpStart: () => { }, httpCancel: () => { },
    copyText: () => { }, shareText: () => { }, toast: () => { }
  };
  if (!mw.matchMedia) mw.matchMedia = () => ({ matches: false, addEventListener() { }, addListener() { } });
  for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js',
                   'js/providers.js', 'js/tree.js', 'js/app.js']) {
    mw.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  }
  mw.document.dispatchEvent(new mw.Event('DOMContentLoaded'));
  const migrated = JSON.parse(migStore.settings);
  eq('legacy demo models stripped on boot', migrated.providers[0].models.length, 0);
  eq('legacy activeModel cleared on boot', migrated.activeModel, null);
  eq('real fetched models preserved on boot', migrated.providers[1].models[0], 'gpt-5-live');
}

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
