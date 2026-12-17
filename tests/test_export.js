/* Chats-tab paging and the JSON export flow. */
const fs = require('fs');
const { JSDOM } = require('jsdom');
const A = require('path').join(__dirname, '../app/src/main/assets') + '/';
const html = fs.readFileSync(A + 'index.html', 'utf8');

let ok = 0, fail = 0;
function check(n, c, x) { if (c) { ok++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, x === undefined ? '' : x); } }

const now = Date.now();
const convs = [];
for (let i = 0; i < 25; i++) {
  convs.push({
    id: 'c' + i, title: 'Chat ' + i, createdAt: now - (25 - i) * 1000, updatedAt: now - (25 - i) * 1000,
    systemPrompt: '', providerId: 'p1', model: 'gpt-4o',
    nodes: [
      { id: 'u' + i, parentId: null, role: 'user', content: 'hello ' + i, ts: 1 },
      { id: 'a' + i, parentId: 'u' + i, role: 'assistant', content: 'reply ' + i, ts: 2, model: 'gpt-4o' }
    ],
    leafId: 'a' + i
  });
}
const settings = {
  theme: 'light', accent: '#0E6B5B', fontSize: 15, language: 'en',
  providers: [{ id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o'] }],
  activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: ''
};

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'file:///android_asset/index.html' });
const { window } = dom;
const doc = window.document;
const stored = { settings: JSON.stringify(settings), conversations: JSON.stringify(convs) };
let shared = null;
window.Android = {
  systemLocale: () => 'en-IN',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: () => {}, httpCancel: () => {}, copyText: () => {}, shareText: (t) => { shared = t; }, toast: () => {}
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js', 'js/providers.js', 'js/tree.js', 'js/app.js']) {
  window.eval(fs.readFileSync(A + f, 'utf8'));
}
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const tab = (v) => doc.querySelector('.tab[data-view="' + v + '"]');

console.log('--- chats paging ---');
tab('chats').click();
const rows = () => doc.querySelectorAll('#chatList .row');
const more = () => doc.querySelector('#chatList .load-more');
check('only 10 chats listed at first', rows().length === 10, rows().length);
check('newest first', rows()[0].textContent.includes('Chat 24'), rows()[0].textContent);
check('load-more shown', !!more());
check('load-more has a reload icon', !!more() && !!more().querySelector('svg'));
more().click();
check('one more page -> 20', rows().length === 20, rows().length);
more().click();
check('two pages -> all 25', rows().length === 25, rows().length);
check('load-more gone when all shown', !more());

console.log('--- open export ---');
doc.getElementById('moreBtn').click();
const items = [...doc.querySelectorAll('#sheet .sheet-item')];
check('sheet opened', items.length > 0);
const exportItem = items.find(b => /export/i.test(b.textContent));
check('export entry in the menu', !!exportItem);
exportItem.click();
check('export page shown', !doc.getElementById('view-export').classList.contains('hidden'));

const erows = () => doc.querySelectorAll('#exportBody .export-row');
const boxes = () => doc.querySelectorAll('#exportBody .export-row .checkbox');
check('export list paged to 10', erows().length === 10, erows().length);
check('select-all row present', !!doc.querySelector('#exportBody .select-all'));
check('select-all shows the count', doc.querySelector('#exportBody .select-all').textContent.includes('25'));
check('export list has load-more', !!doc.querySelector('#exportBody .load-more'));
doc.querySelector('#exportBody .load-more').click();
check('export load-more pages to 20', erows().length === 20, erows().length);

console.log('--- selecting and exporting ---');
check('selection bar hidden with nothing picked', doc.getElementById('selectBar').classList.contains('hidden'));
boxes()[0].checked = true; boxes()[0].dispatchEvent(new window.Event('change'));
boxes()[1].checked = true; boxes()[1].dispatchEvent(new window.Event('change'));
check('selection bar appears', !doc.getElementById('selectBar').classList.contains('hidden'));
check('selection count shown', doc.getElementById('selectCount').textContent.includes('2'), doc.getElementById('selectCount').textContent);
check('export button counts the chats', /2/.test(doc.getElementById('exportGo').textContent), doc.getElementById('exportGo').textContent);
doc.getElementById('exportGo').click();

check('share invoked', typeof shared === 'string' && shared.length > 0);
let parsed = null;
try { parsed = JSON.parse(shared); } catch (e) {}
check('payload is valid JSON', !!parsed);
check('payload has schema + timestamp', parsed && parsed.schema === 1 && typeof parsed.exportedAt === 'string');
check('payload has the 2 selected chats', parsed && parsed.chatCount === 2, parsed && parsed.chatCount);
check('selected chats are the newest two',
  parsed && parsed.chats[0].title === 'Chat 24' && parsed.chats[1].title === 'Chat 23',
  parsed && parsed.chats.map(c => c.title).join(','));
check('messages exported in order',
  parsed && parsed.chats[0].messages.length === 2 &&
  parsed.chats[0].messages[0].role === 'user' && parsed.chats[0].messages[1].role === 'assistant');
check('assistant keeps its model', parsed && parsed.chats[0].messages[1].model === 'gpt-4o');
check('returns to the chats tab after export', !doc.getElementById('view-chats').classList.contains('hidden'));

console.log('--- select all ---');
doc.getElementById('moreBtn').click();
[...doc.querySelectorAll('#sheet .sheet-item')].find(b => /export/i.test(b.textContent)).click();
const all = doc.querySelector('#exportBody .select-all .checkbox');
all.checked = true;
all.dispatchEvent(new window.Event('change'));
check('select-all picks every chat, not just the loaded page', doc.getElementById('selectCount').textContent.includes('25'), doc.getElementById('selectCount').textContent);

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
