/* Covers the drawer paging and the JSON export flow. */
const fs = require('fs');
const { JSDOM } = require('jsdom');
const A = require('path').join(__dirname, '../app/src/main/assets') + '/';
const html = fs.readFileSync(A + 'index.html', 'utf8');

let ok = 0, fail = 0;
function check(n, c, x) { if (c) { ok++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, x === undefined ? '' : x); } }

// 25 chats, updatedAt ascending so the newest is Chat 24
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

const settings = {
  theme: 'light', accent: '#0B6B5B', fontSize: 15, language: 'en',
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
  httpStart: () => {}, httpCancel: () => {},
  copyText: () => {}, shareText: (t) => { shared = t; }, toast: () => {}
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js', 'js/providers.js', 'js/tree.js', 'js/app.js']) {
  window.eval(fs.readFileSync(A + f, 'utf8'));
}
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

console.log('--- drawer paging ---');
const items = () => doc.querySelectorAll('#convList .conv-item');
const moreBtn = () => doc.querySelector('#convList .load-more');
check('only 10 chats rendered at first', items().length === 10, items().length);
check('newest chat is first', items()[0].textContent.includes('Chat 24'), items()[0].textContent);
check('load-more control is shown', !!moreBtn());
check('load-more uses the reload icon', !!moreBtn() && !!moreBtn().querySelector('svg'));

moreBtn().click();
check('after one load-more: 20 chats', items().length === 20, items().length);
moreBtn().click();
check('after two: all 25 chats', items().length === 25, items().length);
check('load-more disappears when everything is shown', !moreBtn());

console.log('--- export page ---');
doc.getElementById('menuBtn').click();
check('drawer open before export', doc.getElementById('drawer').classList.contains('open'));
doc.getElementById('openExport').click();
check('drawer closed when export opens', !doc.getElementById('drawer').classList.contains('open'));
check('export overlay open', doc.getElementById('editorOverlay').classList.contains('open'));
check('export title shown', doc.getElementById('editorTitle').textContent === 'Export chats', doc.getElementById('editorTitle').textContent);

const rows = () => doc.querySelectorAll('#editorBody .export-row');
const boxes = () => doc.querySelectorAll('#editorBody .checkbox');
check('export list is paged to 10', rows().length === 10, rows().length);
check('export rows have checkboxes', boxes().length === 10, boxes().length);
check('export list has its own load-more', !!doc.querySelector('#editorBody .load-more'));
check('export row shows the chat title', rows()[0].textContent.includes('Chat 24'), rows()[0].textContent);

doc.querySelector('#editorBody .load-more').click();
check('export load-more pages to 20', rows().length === 20, rows().length);

console.log('--- exporting ---');
// select the two newest
[0, 1].forEach(function (i) {
  const cb = boxes()[i];
  cb.checked = true;
  cb.dispatchEvent(new window.Event('change'));
});
const primary = doc.querySelector('#editorBody .btn-row .btn-primary');
check('export button label', primary.textContent === 'Export', primary.textContent);
primary.click();

check('share was invoked', typeof shared === 'string' && shared.length > 0);
let parsed = null;
try { parsed = JSON.parse(shared); } catch (e) {}
check('shared payload is valid JSON', !!parsed);
check('payload has schema + timestamp', parsed && parsed.schema === 1 && typeof parsed.exportedAt === 'string');
check('payload contains the 2 selected chats', parsed && parsed.chatCount === 2 && parsed.chats.length === 2, parsed && parsed.chatCount);
check('selected chats are the newest two',
  parsed && parsed.chats[0].title === 'Chat 24' && parsed.chats[1].title === 'Chat 23',
  parsed && parsed.chats.map(c => c.title).join(','));
check('messages are exported in order',
  parsed && parsed.chats[0].messages.length === 2 &&
  parsed.chats[0].messages[0].role === 'user' && parsed.chats[0].messages[1].role === 'assistant');
check('assistant message keeps its model', parsed && parsed.chats[0].messages[1].model === 'gpt-4o');
check('editor closed after a successful export', !doc.getElementById('editorOverlay').classList.contains('open'));

console.log('--- empty selection ---');
shared = null;
doc.getElementById('openExport').click();
doc.querySelector('#editorBody .btn-row .btn-primary').click();
check('nothing is shared when nothing is selected', shared === null);
check('editor stays open so the user can pick', doc.getElementById('editorOverlay').classList.contains('open'));
check('a hint toast is shown', doc.getElementById('toast').textContent === 'Select at least one chat', doc.getElementById('toast').textContent);

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
