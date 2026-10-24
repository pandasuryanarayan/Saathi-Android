/* Attachment pipeline: file selection -> reading -> chip -> send payload -> render.
   Kept in its own file so it gets a fresh process/memory budget. */
const fs = require('fs');
const { JSDOM } = require('jsdom');
const A = require('path').join(__dirname, '../app/src/main/assets') + '/';
const html = fs.readFileSync(A + 'index.html', 'utf8');

let ok = 0, fail = 0;
function check(n, c, x) { if (c) { ok++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, x === undefined ? '' : x); } }

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'file:///android_asset/index.html' });
const { window } = dom;
const doc = window.document;

const stored = {};
stored['settings'] = JSON.stringify({
  theme: 'system', accent: '#0B6B5B', fontSize: 15, language: 'en',
  providers: [{ id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o'] }],
  activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: ''
});
let lastRequest = null;
window.Android = {
  systemLocale: () => 'en',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: (id, m, url, h, b, s) => { lastRequest = { id, m, url, h, b, s }; },
  httpCancel: () => {}, copyText: () => {}, shareText: () => {}, toast: () => {}
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js', 'js/providers.js', 'js/tree.js', 'js/app.js']) {
  window.eval(fs.readFileSync(A + f, 'utf8'));
}
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

(async function () {
  const fileInput = doc.getElementById('fileInput');
  check('file input present', !!fileInput);
  check('attach button present', !!doc.getElementById('attachBtn'));
  check('attach bar starts hidden', doc.getElementById('attachBar').classList.contains('hidden'));

  const file = new window.File(['alpha\nbeta'], 'notes.txt', { type: 'text/plain' });
  Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  fileInput.dispatchEvent(new window.Event('change'));
  await new Promise(r => setTimeout(r, 120));
  const chip = doc.querySelector('.attach-chip');
  check('text file chip shown', chip && chip.textContent.includes('notes.txt'), chip && chip.textContent);
  check('attach bar visible', !doc.getElementById('attachBar').classList.contains('hidden'));

  doc.getElementById('sendBtn').click();
  check('attachment-only send issued a request', !!lastRequest);
  const sent = JSON.parse(lastRequest.b);
  const um = sent.messages.filter(m => m.role === 'user').pop();
  check('text file inlined into sent content', typeof um.content === 'string' && um.content.indexOf('alpha') >= 0, JSON.stringify(um.content).slice(0, 120));
  check('attachment rendered in the user bubble', !!doc.querySelector('.msg.user .att-file'));
  check('attach bar cleared after send', doc.getElementById('attachBar').classList.contains('hidden'));

  window.__saathiHttpChunk(lastRequest.id, 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
  window.__saathiHttpDone(lastRequest.id);
  check('reply rendered after attachment', !!doc.querySelector('.msg.assistant .bubble-text'));

  console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
