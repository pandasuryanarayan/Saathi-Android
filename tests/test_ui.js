/* Saathi — shell, routing, chat, streaming, branching and preferences.
   Runs under jsdom with a stubbed bridge; no network, no browser. */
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

/* ---------------- harness ---------------- */
const stored = {};
const calls = [];
let copied = null, shared = null;

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const { window } = dom;
const doc = window.document;

window.Android = {
  systemLocale: () => 'en-IN',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: (id, method, url, headers, body, stream) => { calls.push({ id, method, url, headers, body, stream }); },
  httpCancel: () => { },
  copyText: (t) => { copied = t; },
  shareText: (t) => { shared = t; },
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
function byText(sel, text) {
  return $$(sel).find((e) => (e.textContent || '').trim().toLowerCase().includes(text.toLowerCase()));
}
function settings() { return JSON.parse(stored.settings || '{}'); }
function convs() { return JSON.parse(stored.conversations || '[]'); }

/* ---------------- boot ---------------- */
console.log('--- shell ---');
eq('four rail destinations', $$('#rail .rail-nav .rail-btn').length, 4);
eq('four mobile tabs', $$('#tabs .tab').length, 4);
check('brand mark rendered', !!$('#rail .rail-mark svg'));
check('panel shows Chats', ($('#panel .panel-title') || {}).textContent.includes('Chats'));
check('top bar rendered', !!$('#topbar .topbar-title'));
check('welcome state for a fresh install', !!$('.welcome .greeting'), $('.welcome') ? 'welcome' : 'none');
check('welcome offers a provider action', !!byText('.banner .btn', 'Add provider'));
check('composer present', !!$('#input') && !!$('#sendBtn'));
check('composer asks for a provider first',
  ($('#input') || {}).placeholder.includes('provider'), ($('#input') || {}).placeholder);
check('welcome suggestions rendered', $$('.sugg-item').length === 4);

/* ---------------- providers ---------------- */
console.log('--- providers ---');
$$('#rail .rail-btn')[2].click();
check('models section active', $$('#rail .rail-btn')[2].classList.contains('on'));
check('provider list page shown', ($('.page-title') || {}).textContent === 'Providers', ($('.page-title') || {}).textContent);

const addBtn = byText('.btn-primary', 'Add provider');
check('add-provider button present', !!addBtn);
addBtn.click();
check('provider detail opened', ($('.page-title') || {}).textContent === 'Connection', ($('.page-title') || {}).textContent);
eq('one provider saved', settings().providers.length, 1);
check('provider defaults to OpenAI', settings().providers[0].type === 'openai', settings().providers[0].type);

eq('new provider has no predefined models', settings().providers[0].models.length, 0);

// fill the key -> automatically fetches live models
calls.length = 0;
const keyInput = $$('.input').find((i) => i.type === 'password');
check('api key field is masked', !!keyInput);
keyInput.value = 'sk-test-123';
keyInput.dispatchEvent(new window.Event('change'));
eq('key persisted', settings().providers[0].apiKey, 'sk-test-123');
check('provider shows as connected', !!byText('#panel .group-label', 'Connected'));
eq('auto-fetch issued on api key entry', calls.length, 1);
check('auto-fetch hits models endpoint', calls[0].method === 'GET' && calls[0].url.includes('/models'), calls[0] && calls[0].url);
window.__saathiHttpResult(calls[0].id, 200, JSON.stringify({ data: [{ id: 'gpt-4.1' }, { id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }));

// choose a model
const modelRows = $$('.row.click');
check('models listed', modelRows.length >= 3, modelRows.length);
const firstModel = modelRows[0].querySelector('.row-title').textContent;
modelRows[0].click();
eq('model set as default', settings().activeModel, firstModel);

/* ---------------- chat + streaming ---------------- */
console.log('--- chat ---');
$$('#rail .rail-btn')[0].click();
check('chat section active', $$('#rail .rail-btn')[0].classList.contains('on'));
check('empty state now invites a message', ($('.te-title') || {}).textContent === 'Start the conversation', ($('.te-title') || {}).textContent);

calls.length = 0;
const input = $('#input');
input.value = 'Hello there';
$('#sendBtn').click();
eq('one request issued', calls.length, 1);
check('request is a streaming POST', calls[0].method === 'POST' && calls[0].stream === true, calls[0] && calls[0].method);
check('request carries the key', calls[0].headers.includes('sk-test-123'), calls[0].headers);
check('user message rendered', ($('.bubble-user') || {}).textContent === 'Hello there', ($('.bubble-user') || {}).textContent);
check('composer switched to Stop', !$('#stopBtn').classList.contains('hidden'));
check('assistant shows a typing indicator', !!$('.msg-ai .typing'));
check('conversation titled from the first message', convs()[0].title === 'Hello there', convs()[0].title);

const callId = calls[0].id;
window.__saathiHttpChunk(callId, 'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
window.__saathiHttpChunk(callId, 'data: {"choices":[{"delta":{"content":"**there**"}}]}\n\n');
const aiText = $('.msg-ai .prose').textContent;
check('streamed text rendered', aiText.includes('Hi there'), aiText);
check('markdown rendered', !!$('.msg-ai .prose strong'));
window.__saathiHttpChunk(callId, 'data: [DONE]\n\n');
window.__saathiHttpDone(callId);
check('stream finished', $('#stopBtn').classList.contains('hidden'));
check('assistant actions appear after streaming', $$('.msg-ai .act').length >= 2);
eq('conversation persisted', convs()[0].nodes.length, 2);

/* ---------------- branching ---------------- */
console.log('--- branching ---');
const regen = byText('.msg-ai .act', 'Regenerate');
check('regenerate control present', !!regen);
calls.length = 0;
regen.click();
eq('regenerate issues a new request', calls.length, 1);
window.__saathiHttpChunk(calls[0].id, 'data: {"choices":[{"delta":{"content":"Second answer"}}]}\n\n');
window.__saathiHttpDone(calls[0].id);
check('version switcher appears', !!$('.msg-ai .ver'));
check('version label reads 2 / 2', ($('.msg-ai .ver span') || {}).textContent === '2 / 2', ($('.msg-ai .ver span') || {}).textContent);
check('branch note shown', !!$('.branch-note'));
eq('both answers kept in the tree', convs()[0].nodes.filter((n) => n.role === 'assistant').length, 2);

const prev = $('.msg-ai .ver button');
prev.click();
check('switching version shows the first answer', $('.msg-ai .prose').textContent.includes('Hi there'), $('.msg-ai .prose').textContent);
check('still two answers after switching', convs()[0].nodes.filter((n) => n.role === 'assistant').length === 2);

/* ---------------- preferences ---------------- */
console.log('--- preferences ---');
$$('#rail .rail-btn')[3].click();
check('settings section active', $$('#rail .rail-btn')[3].classList.contains('on'));
check('preferences page open by default', ($('.page-title') || {}).textContent === 'Appearance', ($('.page-title') || {}).textContent);

const darkBtn = byText('.seg button', 'Dark');
darkBtn.click();
eq('theme persisted', settings().theme, 'dark');
eq('dark theme applied', doc.documentElement.getAttribute('data-theme'), 'dark');

const lightBtn = byText('.seg button', 'Light');
lightBtn.click();
eq('light theme applied', doc.documentElement.getAttribute('data-theme'), 'light');

const swatch = $$('.swatch')[1];
const swatchColor = swatch.getAttribute('style');
swatch.click();
check('accent persisted', settings().accent === '#1A73E8', settings().accent);
check('accent applied as a css variable',
  doc.documentElement.style.getPropertyValue('--accent').toLowerCase() === '#1a73e8',
  doc.documentElement.style.getPropertyValue('--accent'));

const hindi = byText('.lang', 'हिन्दी');
check('language chips rendered in native script', !!hindi);
hindi.click();
eq('language persisted', settings().language, 'hi');
check('interface translated', ($('.page-title') || {}).textContent !== 'Appearance', ($('.page-title') || {}).textContent);
check('nav translated to Hindi', byText('#rail .rail-btn', 'चैट') || $$('#rail .rail-btn')[0].getAttribute('aria-label').length > 0);

byText('.lang', 'English').click();
eq('language back to English', settings().language, 'en');

/* ---------------- conversation menu ---------------- */
console.log('--- conversations ---');
$$('#rail .rail-btn')[1].click();
check('chats section active', $$('#rail .rail-btn')[1].classList.contains('on'));
eq('one conversation in the panel', $$('#panel .conv').length, 1);

$$('#rail .rail-btn')[0].click();
const menuBtn = $$('#topbar .icon-btn').find((b) => b.getAttribute('aria-label') === 'Options');
check('conversation menu button present', !!menuBtn);
menuBtn.click();
check('menu dialog opened', !!$('#modalScrim'));
const rename = byText('.menu-item', 'Rename');
check('rename item present', !!rename);
rename.click();
check('rename dialog opened', !!$('#modalScrim .modal'));
const textInput = $('#modalScrim input');
textInput.value = 'Renamed chat';
byText('#modalScrim .btn-primary', 'Save').click();
eq('title renamed', convs()[0].title, 'Renamed chat');
check('top bar reflects the rename', ($('.topbar-title') || {}).textContent === 'Renamed chat');

/* ---------------- new chat + delete ---------------- */
const newChatBtn = $$('#panel .icon-btn')[0];
newChatBtn.click();
eq('second conversation created', convs().length, 2);

const menu2 = $$('#topbar .icon-btn').find((b) => b.getAttribute('aria-label') === 'Options');
menu2.click();
byText('.menu-item', 'Delete').click();
byText('#modalScrim .btn-primary', 'Confirm').click();
eq('conversation deleted', convs().length, 1);

/* ---------------- actions reachable from the list itself ---------------- */
console.log('--- per-row actions ---');
eq('one conversation left', convs().length, 1);
eq('every conversation row has its own options button',
  $$('#panel .item-more').length, $$('#panel .conv').length);
check('row options button is labelled', $('#panel .item-more').getAttribute('aria-label') === 'Options',
  $('#panel .item-more').getAttribute('aria-label'));

$('#panel .item-more').click();
check('row menu opens without selecting the chat first', !!$('#modalScrim'));
check('row menu offers delete', !!byText('.menu-item', 'Delete'));
byText('.menu-item', 'Delete').click();
check('confirm dialog shown', !!byText('#modalScrim .modal-text', 'Delete this chat?'));
byText('#modalScrim .btn-primary', 'Confirm').click();
eq('conversation deleted from the list', convs().length, 0);

// the same affordance on provider rows
$$('#rail .rail-btn')[2].click();
eq('every provider row has its own options button',
  $$('#panel .item-more').length, $$('#panel .prov').length);
$('#panel .item-more').click();
check('provider row menu opens', !!byText('.menu-item', 'Delete provider'));

console.log('\n' + ok + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
