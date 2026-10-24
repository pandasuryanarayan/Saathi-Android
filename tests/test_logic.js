const fs = require('fs');
const vm = require('vm');
const base = require('path').join(__dirname, '../app/src/main/assets/js') + '/';
const sandbox = { window: {}, navigator: { language: 'hi-IN' }, console };
sandbox.window.SAATHI_I18N_EXTRA = undefined;
vm.createContext(sandbox);
for (const f of ['i18n-data.js','i18n.js','markdown.js','providers.js']) {
  vm.runInContext(fs.readFileSync(base+f,'utf8'), sandbox, {filename:f});
}
const P = sandbox.window.SaathiProviders;
const MD = sandbox.window.SaathiMarkdown;
const I = sandbox.window.SaathiI18n;

let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('  PASS', name); } else { fail++; console.log('  FAIL', name, extra||''); } }

console.log('--- request building ---');
const msgs = [{role:'user', content:'hi'}, {role:'assistant', content:'hello'}];
const oa = P.buildChat({id:'openai',protocol:'openai',baseUrl:'https://api.openai.com/v1',apiKey:'sk-x'}, 'gpt-4o', msgs, 'sys', true);
check('openai url', oa.url === 'https://api.openai.com/v1/chat/completions', oa.url);
check('openai auth', oa.headers['Authorization'] === 'Bearer sk-x');
let ob = JSON.parse(oa.body);
check('openai system first', ob.messages[0].role === 'system' && ob.messages.length === 3);
check('openai stream', ob.stream === true);

const an = P.buildChat({id:'anthropic',protocol:'anthropic',baseUrl:'https://api.anthropic.com',apiKey:'k'}, 'claude', msgs, 'sys', true);
check('anthropic url', an.url === 'https://api.anthropic.com/v1/messages', an.url);
check('anthropic key header', an.headers['x-api-key'] === 'k');
let ab = JSON.parse(an.body);
check('anthropic system field', ab.system === 'sys' && ab.messages.length === 2);

const g = P.buildChat({id:'gemini',protocol:'google',baseUrl:'https://generativelanguage.googleapis.com',apiKey:'gk'}, 'gemini-2.0-flash', msgs, 'sys', true);
check('google url has key+alt=sse', g.url.includes('alt=sse') && g.url.includes('key=gk'), g.url);
let gb = JSON.parse(g.body);
check('google role mapping', gb.contents[1].role === 'model');

console.log('--- SSE parsing ---');
let sp = P.createStreamParser({protocol:'openai'});
let ev = sp.push('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n');
check('openai stream text', ev.map(e=>e.text).join('') === 'Hello', JSON.stringify(ev));
check('openai done', ev.some(e=>e.done));

sp = P.createStreamParser({protocol:'anthropic'});
ev = sp.push('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hey"}}\n\n');
check('anthropic delta', ev.length && ev[0].text === 'Hey', JSON.stringify(ev));

sp = P.createStreamParser({protocol:'google'});
ev = sp.push('data: {"candidates":[{"content":{"parts":[{"text":"Namaste"}]}}]}\n\n');
check('google delta', ev.length && ev[0].text === 'Namaste', JSON.stringify(ev));

sp = P.createStreamParser({protocol:'openai'});
ev = sp.push('data: {"error":{"message":"bad key"}}\n\n');
check('error surfaced', ev.length && ev[0].error === 'bad key', JSON.stringify(ev));

console.log('--- model list parsing ---');
check('openai models', P.parseModels({protocol:'openai'}, '{"data":[{"id":"a"},{"id":"b"}]}').join() === 'a,b');
check('google models', P.parseModels({protocol:'google'}, '{"models":[{"name":"models/gemini-x"}]}').join() === 'gemini-x');

console.log('--- markdown ---');
let h = MD.render('# Title\n\n**bold** and `code`\n\n```js\nlet x=1;\n```\n\n- a\n- b\n\n| A | B |\n|---|---|\n| 1 | 2 |');
check('heading', h.includes('<h1>Title</h1>'));
check('bold', h.includes('<strong>bold</strong>'));
check('inline code', h.includes('<code>code</code>'));
check('fenced code', h.includes('<pre>') && h.includes('let x=1;'));
check('list', h.includes('<ul>') && h.includes('<li>a</li>'));
check('table', h.includes('<th>A</th>') && h.includes('<td>1</td>'));
check('html escaped', MD.render('<script>x</script>').includes('&lt;script&gt;'));

console.log('--- i18n ---');
I.setLanguage('hi');
check('hindi lookup', I.t('nav.settings') === 'सेटिंग्स', I.t('nav.settings'));
check('fixed made-by not translated', I.t('about.madeBy') === 'Made by Suryanarayan Panda', I.t('about.madeBy'));
check('app name fixed', I.t('app.name') === 'Saathi');
I.setLanguage('ta');
check('tamil lookup', I.t('nav.settings') === 'அமைப்புகள்', I.t('nav.settings'));
I.setLanguage('or');
check('odia lookup', I.t('common.save') === 'ସେଭ୍ କରନ୍ତୁ', I.t('common.save'));
I.setLanguage('en');
check('english fallback', I.t('nav.chats') === 'Chats');
I.setLanguage('xx');
check('unknown lang falls back to en', I.t('nav.chats') === 'Chats');
// every language has all keys of en
const enKeys = Object.keys(I.STR.en);
let missing = 0;
for (const code of ['as','bn','gu','hi','kn','ml','mr','ne','or','pa','sa','ta','te']) {
  for (const k of enKeys) if (I.STR[code][k] == null) { missing++; console.log('   missing', code, k); }
}
check('all 13 langs complete (' + enKeys.length + ' keys)', missing === 0, missing);

console.log('--- attachments ---');
const img = { kind: 'image', name: 'a.png', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' };
const txt = { kind: 'text', name: 'n.txt', mime: 'text/plain', text: 'line1' };
const am = [{ role: 'user', content: 'look', attachments: [img, txt] }];
let r = P.buildChat({ id: 'openai', protocol: 'openai', baseUrl: 'https://x/v1', apiKey: 'k' }, 'gpt-4o', am, '', true);
let b = JSON.parse(r.body);
check('openai multimodal is an array', Array.isArray(b.messages[0].content), typeof b.messages[0].content);
check('openai image_url block', b.messages[0].content.some(p => p.type === 'image_url' && p.image_url.url.indexOf('data:image/png') === 0));
check('openai text file inlined', b.messages[0].content.some(p => p.type === 'text' && p.text.indexOf('n.txt') >= 0 && p.text.indexOf('line1') >= 0));

r = P.buildChat({ id: 'anthropic', protocol: 'anthropic', baseUrl: 'https://a', apiKey: 'k' }, 'claude', am, '', true);
b = JSON.parse(r.body);
check('anthropic image block', b.messages[0].content.some(p => p.type === 'image' && p.source.media_type === 'image/png' && p.source.data === 'AAAA'));

r = P.buildChat({ id: 'gemini', protocol: 'google', baseUrl: 'https://g', apiKey: 'k' }, 'gemini-2.0-flash', am, '', true);
b = JSON.parse(r.body);
check('google inlineData block', b.contents[0].parts.some(p => p.inlineData && p.inlineData.mimeType === 'image/png' && p.inlineData.data === 'AAAA'));

r = P.buildChat({ id: 'openai', protocol: 'openai', baseUrl: 'https://x/v1', apiKey: 'k' }, 'm', [{ role: 'user', content: 'hi' }], '', true);
b = JSON.parse(r.body);
check('plain text stays a string', typeof b.messages[0].content === 'string');

check('vision detection positive', P.isVisionModel('gpt-4o') && P.isVisionModel('claude-3-5-sonnet') && P.isVisionModel('gemini-2.0-flash'));
check('vision detection negative', !P.isVisionModel('deepseek-chat') && !P.isVisionModel('llama-3.3-70b-versatile'));

console.log('\nRESULT: ' + ok + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
