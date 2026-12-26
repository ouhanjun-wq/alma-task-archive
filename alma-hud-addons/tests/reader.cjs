// Execute the shipped reader using only synthetic records, without a display.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),{JSDOM}=require(require.resolve('jsdom',{paths:[path.join(root,'alma')]}));
const dir=path.join(root,'hud-suite','bridge','vendor_hudchat');
const read=k=>fs.readFileSync(path.join(dir,k),'utf8');
const wait=()=>new Promise(r=>setTimeout(r,15));
(async()=>{
 for(const mini of [false,true]){
  const page=new JSDOM(read('index.html'),{runScripts:'outside-only',url:'http://127.0.0.1:38001/'});
  const w=page.window,d=w.document;
  w.__HUDCHAT_SHIM__={token:'fixture',mini};
  w.fetch=async(url,opts)=>{
   assert(url.startsWith('/api/hudchat?'));
   const {key}=JSON.parse(opts.body);
   return {ok:true,json:async()=>key==='list'?{rows:[{id:'alma:first',title:'会话一'}]}:key==='task:list'?{tasks:[{id:'task:group',title:'工作组'}]}:{messages:[{body:'<b>sample</b> '+key,role:'assistant'}]}};
  };
  w.eval(read('chat.js'));await wait();
  assert(d.querySelector('article').textContent.includes('alma:first'));
  assert(!d.querySelector('article b'));assert.equal(d.body.classList.contains('mini'),mini);
  d.querySelector('#groups').click();await wait();
  assert(d.querySelector('article').textContent.includes('task:group'));
  const search=d.querySelector('input');search.value='absent';search.oninput();
  assert(d.querySelector('section').hidden);w.close();
 }
 console.log('PASS reader and mini DOM, sessions, groups, search, text escaping')
})().catch(e=>{console.error(e);process.exitCode=1});
