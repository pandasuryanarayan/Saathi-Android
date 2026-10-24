const fs = require('fs');
const { JSDOM } = require('jsdom');
const A = require('path').join(__dirname, '../app/src/main/assets') + '/';
const html = fs.readFileSync(A + 'index.html', 'utf8');

let ok = 0, fail = 0;
function check(n, c, x) { if (c) { ok++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, x === undefined ? '' : x); } }

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'file:///android_asset/index.html' });
const { window } = dom;
const doc = window.document;

// ---- native bridge stubs ----
const stored = {};
const settings = {
  theme: 'system', accent: '#0B6B5B', fontSize: 15, language: 'system',
  providers: [{ id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o', 'gpt-4o-mini'] }],
  activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: ''
};
stored['settings'] = JSON.stringify(settings);
let lastRequest = null;
window.Android = {
  systemLocale: () => 'hi-IN',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: (id, m, url, h, b, s) => { lastRequest = { id, m, url, h, b, s }; },
  httpCancel: () => {},
  copyText: () => {}, shareText: () => {}, toast: () => {}
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

// ---- load scripts in page order ----
for (const f of ['js/i18n-data.js','js/i18n.js','js/markdown.js','js/icons.js','js/providers.js','js/tree.js','js/app.js']) {
  window.eval(fs.readFileSync(A + f, 'utf8'));
}
// jsdom leaves readyState at "loading"; a real WebView fires this after parsing.
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

console.log('--- boot ---');
check('app booted without throwing', typeof window.Saathi === 'object' && typeof window.Saathi.onBack === 'function');
check('system locale followed (hi-IN -> Hindi)', doc.getElementById('newChat').textContent.includes('नई चैट') || doc.querySelector('[data-i18n="nav.newChat"]').textContent === 'नया चैट', doc.querySelector('[data-i18n="nav.newChat"]').textContent);
check('empty state rendered', doc.getElementById('messages').textContent.length > 0);
check('drawer has one conversation', doc.getElementById('convList').querySelectorAll('.conv-item').length === 1);
check('model chip shows model', doc.getElementById('modelChipText').textContent === 'gpt-4o', doc.getElementById('modelChipText').textContent);

console.log('--- settings page ---');
doc.getElementById('openSettings').click();
const sbody = doc.getElementById('settingsBody');
check('settings overlay open', doc.getElementById('settingsOverlay').classList.contains('open'));
check('has Providers row', sbody.textContent.includes('प्रोवाइडर्स'));
check('has Language row', sbody.textContent.includes('भाषा'));
check('no About/Version/Proxy section', !/\babout\b|\bversion\b|\bproxy\b/i.test(sbody.textContent));
const note = sbody.querySelector('.about-note');
check('made-by credit present', note && note.textContent === 'Made by Suryanarayan Panda', note && note.textContent);
check('made-by is the LAST element', sbody.lastElementChild === note);

console.log('--- appearance page ---');
window.eval('document.getElementById("settingsBack").click()');
// reopen and drill into appearance
doc.getElementById('openSettings').click();
const rows = [...sbody.querySelectorAll('.row')];
const appearanceRow = rows.find(r => r.textContent.includes('दिखावट'));
check('appearance row exists', !!appearanceRow);
appearanceRow.click();
const ebody = doc.getElementById('editorBody');
check('appearance has theme segmented control', !!ebody.querySelector('.seg'));
check('appearance has accent swatches', ebody.querySelectorAll('.swatch').length >= 6);
check('appearance has font size slider', !!ebody.querySelector('input[type=range]'));

console.log('--- language page ---');
window.eval('document.getElementById("editorBack").click()');
doc.getElementById('openSettings').click();
const langRow = [...sbody.querySelectorAll('.row')].find(r => r.textContent.includes('भाषा'));
langRow.click();
const lb = doc.getElementById('editorBody');
const langRows = lb.querySelectorAll('.card .row');
check('language list has 15 entries (system + en + 13)', langRows.length === 15, langRows.length);
const texts = [...langRows].map(r => r.textContent);
check('Tamil listed', texts.some(t => t.includes('தமிழ்')));
check('Odia listed', texts.some(t => t.includes('ଓଡ଼ିଆ')));
check('Sanskrit listed', texts.some(t => t.includes('संस्कृतम्')));
// pick Tamil and verify UI switches
[...langRows].find(r => r.textContent.includes('தமிழ்')).click();
check('switched to Tamil', doc.querySelector('[data-i18n="nav.newChat"]').textContent === 'புதிய உரையாடல்', doc.querySelector('[data-i18n="nav.newChat"]').textContent);
check('language persisted', JSON.parse(stored['settings']).language === 'ta');

console.log('--- full send + stream cycle ---');
window.eval('document.getElementById("editorBack").click()');
window.eval('document.getElementById("settingsBack").click()');
const input = doc.getElementById('input');
input.value = 'Hello there';
doc.getElementById('sendBtn').click();
check('user message rendered', doc.getElementById('messages').textContent.includes('Hello there'));
check('http request issued', !!lastRequest && lastRequest.m === 'POST');
check('request url correct', lastRequest && lastRequest.url === 'https://api.openai.com/v1/chat/completions', lastRequest && lastRequest.url);
check('request body has user msg', lastRequest && JSON.parse(lastRequest.b).messages.some(m => m.content === 'Hello there'));
check('streaming flag set', lastRequest && lastRequest.s === true);
const cid = lastRequest.id;
// simulate streaming
window.__saathiHttpStatus(cid, 200);
window.__saathiHttpChunk(cid, 'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
window.__saathiHttpChunk(cid, 'data: {"choices":[{"delta":{"content":"**there**"}}]}\n\n');
window.__saathiHttpChunk(cid, 'data: [DONE]\n\n');
window.__saathiHttpDone(cid);
const asst = doc.querySelector('.msg.assistant .bubble');
check('assistant bubble rendered', asst && asst.textContent.includes('Hi there'), asst && asst.textContent);
check('markdown bold applied', asst && asst.innerHTML.includes('<strong>there</strong>'));
check('conversation persisted with 2 nodes', (JSON.parse(stored['conversations'])[0].nodes || []).length === 2);
check('chat title set from first message', JSON.parse(stored['conversations'])[0].title.includes('Hello there'));
check('regenerate action present', !!doc.querySelector('.msg.assistant .act'));
const tag = doc.querySelector('.msg.assistant .model-tag');
check('model name shown on assistant reply', tag && tag.textContent === 'gpt-4o', tag && tag.textContent);
check('model tag sits before the copy/regenerate actions', tag && tag.parentElement.classList.contains('actions') && tag.parentElement.firstElementChild === tag);
check('user messages have no model tag', !doc.querySelector('.msg.user .model-tag'));

console.log('--- regenerate creates a branch ---');
const regenBtn = [...doc.querySelectorAll('.msg.assistant .act')].find(b => b.classList.contains('act-regen'));
regenBtn.click();
check('regenerate issued a 2nd request', !!lastRequest && lastRequest.m === 'POST');
const cid2 = lastRequest.id;
window.__saathiHttpChunk(cid2, 'data: {"choices":[{"delta":{"content":"Second answer"}}]}\n\n');
window.__saathiHttpDone(cid2);
const nodes2 = JSON.parse(stored['conversations'])[0].nodes;
check('now 3 nodes (2 assistant siblings)', nodes2.length === 3, nodes2.length);
const ver = doc.querySelector('.msg.assistant .ver');
check('version switcher appeared', !!ver, ver && ver.textContent);
check('version label shows 2/2', ver && ver.textContent.includes('2/2'), ver && ver.textContent);
// switch to first version
ver.querySelector('button').click();
check('switched back to v1 content', doc.querySelector('.msg.assistant .bubble').textContent.includes('Hi there'), doc.querySelector('.msg.assistant .bubble').textContent);

console.log('--- back button handling ---');
check('onBack closes nothing at root', window.Saathi.onBack() === false);
doc.getElementById('menuBtn').click();
check('onBack closes drawer', window.Saathi.onBack() === true && !doc.getElementById('drawer').classList.contains('open'));

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
