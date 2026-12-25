/* Saathi — export: paged picker, select all, JSON payload, and the data page. */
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

// 25 chats, updatedAt ascending so Chat 24 is newest
const convs = [];
for (let i = 0; i < 25; i++) {
  convs.push({
    id: 'c' + i, title: 'Chat ' + i, createdAt: 1000 + i, updatedAt: 1000 + i,
    systemPrompt: '', providerId: 'p1', model: 'gpt-4o',
    nodes: [
      { id: 'u' + i, parentId: null, role: 'user', content: 'hello ' + i, ts: 1000 + i },
      { id: 'a' + i, parentId: 'u' + i, role: 'assistant', content: 'reply ' + i, ts: 1001 + i, model: 'gpt-4o' }
    ],
    leafId: 'a' + i
  });
}

const stored = {
  settings: JSON.stringify({
    theme: 'light', accent: '#0E6B5B', fontSize: 15, language: 'en',
    providers: [{ id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o'] }],
    activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: ''
  }),
  conversations: JSON.stringify(convs)
};
let shared = null;

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const { window } = dom;
const doc = window.document;
window.Android = {
  systemLocale: () => 'en-IN',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: () => { }, httpCancel: () => { },
  copyText: () => { }, shareText: (t) => { shared = t; }, toast: () => { }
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

console.log('--- conversation paging ---');
eq('panel pages to 10 conversations', $$('#panel .conv').length, 10);
check('newest first', $('#panel .conv .conv-title').textContent === 'Chat 24', $('#panel .conv .conv-title').textContent);
const more = $('#panel .load-more');
check('load more present', !!more);
more.click();
eq('after load more: 20', $$('#panel .conv').length, 20);
$('#panel .load-more').click();
eq('after two: all 25', $$('#panel .conv').length, 25);
check('load more disappears', !$('#panel .load-more'));

console.log('--- export page ---');
$$('#rail .rail-btn')[3].click();
byText('#panel .sect-row', 'Export').click();
check('export page open', ($('.page-title') || {}).textContent === 'Export chats', ($('.page-title') || {}).textContent);

const rows = () => $$('.row.click');
eq('export list paged to 10', rows().length, 10);
eq('export rows have checkboxes', $$('.row .check').length, 10);
check('export list has load more', !!$('.load-more'));
check('export row shows the title', rows()[0].textContent.includes('Chat 24'), rows()[0].textContent);
check('export row shows the date', /\d{4}/.test(rows()[0].querySelector('.row-sub').textContent), rows()[0].querySelector('.row-sub').textContent);

$('.load-more').click();
eq('export load more pages to 20', rows().length, 20);

console.log('--- selecting and exporting ---');
eq('export button disabled with nothing selected', byText('.selbar .btn-primary', 'Export').disabled, true);

rows()[0].click();
rows()[1].click();
check('selection count updates', byText('.selbar-count', '2').textContent.includes('2'), $('.selbar-count').textContent);
eq('export button enabled', byText('.selbar .btn-primary', 'Export').disabled, false);

byText('.selbar .btn-primary', 'Export').click();
check('share invoked', typeof shared === 'string' && shared.length > 0);
let parsed = null;
try { parsed = JSON.parse(shared); } catch (e) { }
check('payload is valid JSON', !!parsed);
check('payload has schema + timestamp', parsed && parsed.schema === 1 && typeof parsed.exportedAt === 'string');
eq('payload has 2 chats', parsed && parsed.chatCount, 2);
check('newest two exported', parsed && parsed.chats[0].title === 'Chat 24' && parsed.chats[1].title === 'Chat 23',
  parsed && parsed.chats.map((c) => c.title).join(','));
check('messages in order', parsed && parsed.chats[0].messages.length === 2 &&
  parsed.chats[0].messages[0].role === 'user' && parsed.chats[0].messages[1].role === 'assistant');
check('assistant message keeps its model', parsed && parsed.chats[0].messages[1].model === 'gpt-4o');

console.log('--- select all ---');
$$('#rail .rail-btn')[3].click();
byText('#panel .sect-row', 'Export').click();
$('.page .check').click();
eq('select all ticks every visible row', $$('.row .check.on').length, $$('.row.click').length);
check('select-all summary counts all chats', $('.selbar-count').textContent.includes('25'), $('.selbar-count').textContent);

console.log('--- data page ---');
$$('#rail .rail-btn')[3].click();
byText('#panel .sect-row', 'Data').click();
check('data page open', ($('.page-title') || {}).textContent === 'Data & storage', ($('.page-title') || {}).textContent);
check('reports conversation count', $('.page').textContent.includes('25'), 'missing count');
const clear = byText('.btn-danger', 'Clear all chats');
check('clear-all action present', !!clear);
clear.click();
byText('#modalScrim .btn-primary', 'Confirm').click();
eq('all conversations cleared', JSON.parse(stored.conversations).length, 0);
check('returns to chat with a fresh conversation', !!$('.welcome') || !!$('.te-title'));

console.log('\n' + ok + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
