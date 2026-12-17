/* Shell, chat, streaming, branching, preferences, navigation. */
const fs = require('fs');
const { JSDOM } = require('jsdom');
const A = require('path').join(__dirname, '../app/src/main/assets') + '/';
const html = fs.readFileSync(A + 'index.html', 'utf8');

let ok = 0, fail = 0;
function check(n, c, x) { if (c) { ok++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, x === undefined ? '' : x); } }

const settings = {
  theme: 'system', accent: '#0E6B5B', fontSize: 15, language: 'system',
  providers: [{ id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', protocol: 'openai', models: ['gpt-4o', 'gpt-4o-mini'] }],
  activeProviderId: 'p1', activeModel: 'gpt-4o', systemPrompt: ''
};
const convs = [{
  id: 'c1', title: 'Explain React hooks', createdAt: 1, updatedAt: 5, systemPrompt: '',
  providerId: 'p1', model: 'gpt-4o',
  nodes: [{ id: 'u1', parentId: null, role: 'user', content: 'Hello there', ts: 1 }],
  leafId: 'u1'
}];

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'file:///android_asset/index.html' });
const { window } = dom;
const doc = window.document;

const stored = { settings: JSON.stringify(settings), conversations: JSON.stringify(convs) };
let lastRequest = null;
window.Android = {
  systemLocale: () => 'hi-IN',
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

const visible = () => [...doc.querySelectorAll('.view')].filter(v => !v.classList.contains('hidden')).map(v => v.id);

console.log('--- boot ---');
check('chat view is shown', visible().join() === 'view-chat', visible().join());
check('tab bar has 4 tabs', doc.querySelectorAll('.tab').length === 4);
check('chat tab is active', doc.querySelector('.tab.active').getAttribute('data-view') === 'chat');
check('top bar shows the chat title', doc.getElementById('topTitle').textContent === 'Explain React hooks', doc.getElementById('topTitle').textContent);
check('model chip shows the model', doc.getElementById('modelChipText').textContent === 'gpt-4o', doc.getElementById('modelChipText').textContent);
check('user message rendered', !!doc.querySelector('.msg-user .bubble-text'));
check('user text is right-aligned block', doc.querySelector('.msg-user .bubble-text').textContent.includes('Hello there'));
check('no assistant bubble yet', doc.querySelectorAll('.msg-ai').length === 0);
check('hindi locale followed', doc.querySelector('.tab[data-view="chats"] span').textContent === 'चैट्स', doc.querySelector('.tab[data-view="chats"] span').textContent);

console.log('--- send + stream ---');
doc.getElementById('input').value = 'Hello there';
doc.getElementById('sendBtn').click();
check('request issued', !!lastRequest && lastRequest.m === 'POST');
const cid = lastRequest.id;
window.__saathiHttpStatus(cid, 200);
window.__saathiHttpChunk(cid, 'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
window.__saathiHttpChunk(cid, 'data: {"choices":[{"delta":{"content":"**there**"}}]}\n\n');
window.__saathiHttpChunk(cid, 'data: [DONE]\n\n');
window.__saathiHttpDone(cid);

const ai = doc.querySelector('.msg-ai .bubble-text');
check('assistant reply rendered', ai && ai.textContent.includes('Hi there'), ai && ai.textContent);
check('markdown bold applied', ai && ai.innerHTML.includes('<strong>there</strong>'));
check('model tag shown on the reply', !!doc.querySelector('.msg-ai .model-tag'));
check('copy + regenerate actions present', doc.querySelectorAll('.msg-ai .act').length >= 2);
check('conversation persisted', JSON.parse(stored['conversations'])[0].nodes.length === 3);

console.log('--- regenerate creates a branch ---');
const regen = doc.querySelector('.msg-ai .act-regen');
check('regenerate button found', !!regen);
regen.click();
check('second request issued', !!lastRequest && lastRequest.m === 'POST');
const cid2 = lastRequest.id;
window.__saathiHttpChunk(cid2, 'data: {"choices":[{"delta":{"content":"Second answer"}}]}\n\n');
window.__saathiHttpDone(cid2);
check('branch kept (4 nodes)', JSON.parse(stored['conversations'])[0].nodes.length === 4, JSON.parse(stored['conversations'])[0].nodes.length);
const ver = doc.querySelector('.msg-ai .ver');
check('version pill appeared', !!ver);
check('version pill shows 2 / 2', ver && ver.textContent.replace(/\s/g, '').includes('2/2'), ver && ver.textContent);
check('"versions kept" note shown', !!doc.querySelector('.msg-ai .ver-note'));
ver.querySelector('button').click();
check('switched back to v1', doc.querySelector('.msg-ai .bubble-text').textContent.includes('Hi there'));

console.log('--- code block decoration ---');
doc.getElementById('input').value = 'show me the sql';
doc.getElementById('sendBtn').click();
const cid3 = lastRequest.id;
const payload = 'Here it is:\n\n```sql\nSELECT 1;\n```';
window.__saathiHttpChunk(cid3, 'data: ' + JSON.stringify({ choices: [{ delta: { content: payload } }] }) + '\n\n');
window.__saathiHttpDone(cid3);
check('code block wrapped', !!doc.querySelector('.msg-ai .code'));
check('code block has a language label', doc.querySelector('.code-lang').textContent === 'sql', doc.querySelector('.code-lang') && doc.querySelector('.code-lang').textContent);
check('code block has Copy', !!doc.querySelector('.code .code-copy'));

console.log('--- chats tab ---');
doc.querySelector('.tab[data-view="chats"]').click();
check('chats view shown', visible().join() === 'view-chats', visible().join());
check('chat row listed', doc.querySelectorAll('#chatList .row').length === 1);
check('active row marked', !!doc.querySelector('#chatList .row.active'));
check('row shows message count', /\d+ \S+/.test(doc.querySelector('#chatList .r-sub').textContent), doc.querySelector('#chatList .r-sub').textContent);
doc.querySelector('.tab[data-view="chat"]').click();
check('back to chat', visible().join() === 'view-chat');

console.log('--- preferences ---');
doc.querySelector('.tab[data-view="settings"]').click();
check('settings view shown', visible().join() === 'view-settings', visible().join());
const pb = doc.getElementById('prefsBody');
check('theme segmented control', !!pb.querySelector('.seg'));
check('accent swatches', pb.querySelectorAll('.swatch').length === 8, pb.querySelectorAll('.swatch').length);
check('text size slider', !!pb.querySelector('input[type=range]'));
check('language chips', pb.querySelectorAll('.chip-lg').length >= 8);
check('made-by credit', pb.querySelector('.credit').textContent === 'Made by Suryanarayan Panda', pb.querySelector('.credit').textContent);
check('no about/version/proxy wording', !/\babout\b|\bversion\b|\bproxy\b/i.test(pb.textContent));

pb.querySelectorAll('.seg button')[2].click();
check('dark theme applied', doc.documentElement.getAttribute('data-theme') === 'dark', doc.documentElement.getAttribute('data-theme'));
pb.querySelectorAll('.swatch')[1].click();
check('accent applied', doc.documentElement.style.getPropertyValue('--accent') === '#1A73E8', doc.documentElement.style.getPropertyValue('--accent'));
const rng = doc.querySelector('input[type=range]');
rng.value = '18';
rng.dispatchEvent(new window.Event('input'));
check('text size applied', doc.documentElement.style.getPropertyValue('--fs') === '18px', doc.documentElement.style.getPropertyValue('--fs'));

console.log('--- language switch ---');
const moreChip = [...doc.querySelectorAll('#prefsBody .chip-lg')].find(c => c.classList.contains('more'));
check('"+ more" chip present', !!moreChip);
if (moreChip) moreChip.click();
const chips = [...doc.querySelectorAll('#prefsBody .chip-lg')];
const tamil = chips.find(c => c.textContent.includes('தமிழ்'));
check('tamil chip present', !!tamil);
tamil.click();
check('switched to tamil', doc.querySelector('.tab[data-view="chat"] span').textContent === 'சாட்', doc.querySelector('.tab[data-view="chat"] span').textContent);

console.log('--- models tab ---');
doc.querySelector('.tab[data-view="models"]').click();
check('models view shown', visible().join() === 'view-models', visible().join());
check('provider row listed', doc.querySelectorAll('#providerList .row').length === 1);
check('connected dot shown', !!doc.querySelector('#providerList .dot.on'));
doc.querySelector('#providerList .row').click();
check('provider page pushed', visible().join() === 'view-provider', visible().join());
check('back button visible', !doc.getElementById('backBtn').classList.contains('hidden'));
check('masked api key shown', !!doc.querySelector('#providerBody .key-mask'));
check('replace button shown', !!doc.querySelector('#providerBody .key-row .btn'));
check('model checkboxes listed', doc.querySelectorAll('#providerBody .model-row .checkbox').length === 2);
check('default model ticked', doc.querySelector('#providerBody .model-row .checkbox').checked);
check('tab bar keeps Models active', doc.querySelector('.tab.active').getAttribute('data-view') === 'models');

console.log('--- back handling ---');
check('onBack closes the provider page',
  window.Saathi.onBack() === true &&
  !doc.getElementById('view-provider').classList.contains('open') &&
  !doc.getElementById('view-models').classList.contains('hidden'));
check('onBack returns to chat',
  window.Saathi.onBack() === true &&
  !doc.getElementById('view-chat').classList.contains('hidden') &&
  doc.getElementById('view-models').classList.contains('hidden'));
check('onBack at root does nothing', window.Saathi.onBack() === false);

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
