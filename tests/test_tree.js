const fs = require('fs'); const vm = require('vm');
const base = require('path').join(__dirname, '../app/src/main/assets/js') + '/';
const sb = { window: {}, console };
vm.createContext(sb);
vm.runInContext(fs.readFileSync(base+'tree.js','utf8'), sb, {filename:'tree.js'});
const T = sb.window.SaathiTree;
let ok=0, fail=0;
function check(n,c,x){ if(c){ok++;console.log('  PASS',n);} else {fail++;console.log('  FAIL',n,x||'');} }

// build a conversation tree
let ts = 1000;
function N(id,parent,role,content){ return {id, parentId:parent, role, content, ts: ts++}; }
let c = { id:'c1', nodes:[], leafId:null, title:'t', updatedAt:0 };
c.nodes.push(N('u1',null,'user','Q1'));        // root
c.nodes.push(N('a1','u1','assistant','A1'));   // reply
c.nodes.push(N('u2','a1','user','Q2'));
c.nodes.push(N('a2','u2','assistant','A2-v1'));
c.nodes.push(N('a2b','u2','assistant','A2-v2')); // regenerated
c.leafId = 'a2b';

check('active path length', T.activePath(c).length === 4, T.activePath(c).length);
check('active path content', T.activePath(c).map(n=>n.content).join('|') === 'Q1|A1|Q2|A2-v2', T.activePath(c).map(n=>n.content).join('|'));
check('siblings of a2', T.siblingsOf(c, T.nodeById(c,'a2')).length === 2);
check('switchTo prev leaf', T.switchTo(c, T.nodeById(c,'a2b'), -1) === 'a2');
check('switchTo out of range', T.switchTo(c, T.nodeById(c,'a2b'), 1) === null);

// now branch by editing Q2 -> new user sibling u2b with its own assistant child
c.nodes.push(N('u2b','a1','user','Q2-edited'));
c.nodes.push(N('a2c','u2b','assistant','A2-edited'));
c.leafId = 'a2c';
check('edit branch path', T.activePath(c).map(n=>n.content).join('|') === 'Q1|A1|Q2-edited|A2-edited', T.activePath(c).map(n=>n.content).join('|'));
check('Q2 has 2 user siblings', T.siblingsOf(c, T.nodeById(c,'u2b')).length === 2);
check('old branch preserved', !!T.nodeById(c,'a2b') && !!T.nodeById(c,'a2'));

// switching to the older user sibling should land on ITS deepest last descendant
check('deepestLast of u2', T.deepestLast(c, T.nodeById(c,'u2')) === 'a2b');
check('switchTo on u2b prev', T.switchTo(c, T.nodeById(c,'u2b'), -1) === 'a2b');

// switch back to the newer branch
c.leafId = T.switchTo(c, T.nodeById(c,'u2'), 1);
check('switch back to new branch', T.activePath(c).map(n=>n.content).join('|') === 'Q1|A1|Q2-edited|A2-edited', T.activePath(c).map(n=>n.content).join('|'));

// root siblings (two first messages)
c.nodes.push(N('u1b',null,'user','Q1-alt'));
c.nodes.push(N('a1b','u1b','assistant','A1-alt'));
c.leafId='a1b';
check('root siblings', T.siblingsOf(c, T.nodeById(c,'u1b')).length === 2);
check('root branch path', T.activePath(c).map(n=>n.content).join('|') === 'Q1-alt|A1-alt');
check('empty conv path', T.activePath({nodes:[],leafId:null}).length === 0);

console.log('\nRESULT: '+ok+' passed, '+fail+' failed');
process.exit(fail?1:0);
