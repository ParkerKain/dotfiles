const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const {loadMod}=require('./_load.cjs');
const folder=path.join(root,'mods/space-sessions');
function setup(saved=null){
 const storage=new Map(saved===null?[]:[['collapsed-spaces',saved]]);
 const ids=[];
 function el(){let proxy;proxy=new Proxy({}, {get(_target,key){return (...args)=>{
  if(key==='id')ids.push(args[0]);
  if(key==='when'&&args[0])args[1](proxy);
  return proxy;
 };}});return proxy;}
 const cx={focus_handle:()=>({focus(){},is_focused:()=>true}),spawn(){},notify(){}};
 const ran=[];
 const context={View:class{},div:el,h_flex:el,v_flex:el,svg:el,image:el,
  checking:()=>true,focused:()=>({pane:'start'}),layout:()=>({id:'root',children:[]}),panes:()=>[],run:(n,a)=>ran.push([n,a]),props:()=>({experiment:'space-summaries'}),
  localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}};
  loadMod(root, 'space-sessions', context);
 const mod=new context.Mod();mod.init({},cx);
 return {mod,cx,ids,storage,ran};
}
test('all spaces render an expanded session group by default',()=>{
 const {mod,ids}=setup();mod.renderSpaces({},'space-summaries');
 for(const space of mod.allSpaces())assert.ok(ids.includes('sessions-'+space.id),space.name);
});
test('each space collapses independently and its choice persists',()=>{
 const {mod,cx,ids,storage}=setup();mod.toggleSpace('herdr',cx);mod.renderSpaces({},'space-summaries');
 assert.ok(!ids.includes('sessions-herdr'));assert.ok(ids.includes('sessions-training'));
 assert.equal(JSON.parse(storage.get('collapsed-spaces'))[0],'herdr');
 const reloaded=setup(storage.get('collapsed-spaces'));assert.ok(reloaded.mod.collapsed.has('herdr'));
 mod.toggleSpace('herdr',cx);assert.equal(mod.collapsed.size,0);
});
test('malformed persisted collapse state falls back to expanded',()=>{
 for(const state of ['bad json','{}','null'])assert.equal(setup(state).mod.collapsed.size,0);
});
test('a tab with several agents lists each agent under it',()=>{
 const {mod,ids}=setup();mod.renderSpaces({},'space-summaries');
 assert.ok(ids.includes('panes-builder'));
 assert.ok(ids.includes('agent-sample-builder'));assert.ok(ids.includes('agent-sample-builder-review'));
 assert.ok(!ids.includes('panes-design'));
});
test('jump mode labels each tab in sidebar order and a collapsed space by its heading',()=>{
 const {mod,cx}=setup();mod.toggleSpace('herdr',cx);mod.startHints();mod.renderSpaces({});
 assert.deepEqual([...mod.hintMap.map(([l,x])=>l+':'+x.kind+':'+x.id)],['a:tab:design','s:tab:builder','d:space:herdr','f:tab:prep']);
});
test('typing a label selects that tab and ends jump mode, Esc returns focus',()=>{
 const {mod}=setup();mod.startHints();mod.renderSpaces({});
 mod.hintKey('s');assert.equal(mod.hinting,false);assert.equal(mod.picked,undefined);
 mod.startHints();mod.hintKey('escape');assert.equal(mod.hinting,false);
});
test('a tab started by another tab\'s agent nests under that tab, chains nest and cycles stay visible',()=>{
 const ctx={};vm.runInNewContext(fs.readFileSync(path.join(folder,'model.js'),'utf8').replace(/^export /gm,'')+'\nthis.ownerTabs=ownerTabs;',ctx);
 const tabs=[{id:'main'},{id:'w1'},{id:'w2'},{id:'other'}];
 const agents=[{address:'t1',tab:'main'},{address:'t2',tab:'main'},{address:'t3',tab:'w1'},{address:'t4',tab:'w2'},{address:'t9',tab:'other'}];
 const owners=ctx.ownerTabs(tabs,agents,[{address:'t2',parent:'t1'},{address:'t3',parent:'t1'},{address:'t4',parent:'t3'},{address:'t9',parent:'gone'}]);
 assert.equal(owners.get('w1'),'main');assert.equal(owners.get('w2'),'w1');
 assert.equal(owners.has('main'),false);assert.equal(owners.has('other'),false);
 const cyc=ctx.ownerTabs([{id:'a'},{id:'b'}],[{address:'x',tab:'a'},{address:'y',tab:'b'}],[{address:'x',parent:'y'},{address:'y',parent:'x'}]);
 assert.ok(cyc.size<2);
});
test('Cmd+[ ] tab order follows the sidebar, with owned tabs right after their owner',()=>{
 const ctx={};vm.runInNewContext(fs.readFileSync(path.join(folder,'model.js'),'utf8').replace(/^export /gm,'')+'\nthis.sidebarTabOrder=sidebarTabOrder;',ctx);
 const tabs=[{id:'main'},{id:'other'},{id:'w1'},{id:'w2'},{id:'w3'}];
 const owners=new Map([['w1','main'],['w2','w1'],['w3','main']]);
 assert.deepEqual([...ctx.sidebarTabOrder(tabs,owners)],['main','w1','w2','w3','other']);
});
test('next and prev agent step through sidebar order from the focused pane and wrap',()=>{
 const {mod}=setup();const acts=[];mod.act=(n,a)=>acts.push([n,a]);
 mod.allSpaces=()=>[{id:'s',active:true,tabs:[{id:'main',active:true},{id:'other'},{id:'child'}]}];
 mod.allAgents=()=>[{address:'p',tab:'main',pane:'pp'},{address:'o',tab:'other',pane:'po'},{address:'c',tab:'child',pane:'pc'}];
 mod.orderedAgents=function(){const a=this.allAgents();return {ordered:[a[0],a[2],a[1]]};};
 mod.stepAgent(1);assert.equal(JSON.stringify(acts.at(-1)),'["pane.focus",{"pane":"pc"}]');
 mod.stepAgent(-1);assert.equal(JSON.stringify(acts.at(-1)),'["pane.focus",{"pane":"po"}]');
});
test('an agent notification glows on its tab row, and on the space heading when the space is collapsed',()=>{
 const {mod,cx,ids}=setup();mod.sampleGlows={'sample-builder':{at:Date.now(),level:'warning',title:'needs you'}};
 mod.renderSpaces({});assert.ok(ids.includes('glow-builder'));assert.ok(!ids.includes('glow-design'));
 const second=setup();second.mod.sampleGlows={'sample-mods':{at:Date.now()}};second.mod.toggleSpace('herdr',second.cx);second.mod.renderSpaces({});
 assert.ok(second.ids.includes('glow-space-herdr'));
});
test('a glow beats while new, then holds, and clears for the agent in view or a gone agent',()=>{
 const ctx={};vm.runInNewContext(fs.readFileSync(path.join(folder,'glow.js'),'utf8').replace(/^export /gm,'')+'\nthis.beat=beat;this.toClear=toClear;this.pulsing=pulsing;',ctx);
 const now=1e6;
 assert.equal(ctx.beat(now,now),true);assert.equal(ctx.beat(now-500,now),false);assert.equal(ctx.beat(now-5000,now),null);
 assert.equal(ctx.pulsing({a:{at:now-100}},now),true);assert.equal(ctx.pulsing({a:{at:now-9000}},now),false);
 assert.deepEqual([...ctx.toClear({a:{},b:{},c:{}},'a',new Set(['a','b']))],['a','c']);
});
