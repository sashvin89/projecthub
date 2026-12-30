const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const load=k=>{try{return JSON.parse(localStorage.getItem(k))||[]}catch{return[]}};
const store={fav:load('fav'),done:load('done'),recent:load('recent'),steps:load('steps')};
const save=k=>{try{localStorage.setItem(k,JSON.stringify(store[k]))}catch{}};
const toggle=(k,v)=>{store[k]=store[k].includes(v)?store[k].filter(x=>x!==v):[...store[k],v];save(k)};
let all=[];
const list=v=>v==null?[]:Array.isArray(v)?v:[v];
const text=x=>typeof x==='object'?Object.values(x).join(' – '):x;
// Accepts both the new format and most older projects.json layouts
function normal(p){const name=p.name||p.title||'Untitled project';return{...p,name,id:name.toLowerCase().replace(/\W+/g,'-'),
 level:p.level||p.difficulty||'Beginner',category:p.category||'Other',boards:list(p.boards||p.board),parts:list(p.parts||p.components),status:p.status||'Not verified'}}
async function get(f){try{const r=await fetch(f);if(!r.ok)return[];const d=await r.json();return Array.isArray(d)?d:d.projects||[]}catch(e){console.warn(f,e);return[]}}
function options(el,label,vals){el.innerHTML=`<option value="">${label}</option>`+[...new Set(vals)].sort().map(v=>`<option>${esc(v)}</option>`).join('')}
function render(){
 const q=$('#q').value.toLowerCase().trim(),m=$('#mine').value;
 const hits=all.filter(p=>(!q||JSON.stringify(p).toLowerCase().includes(q))&&(!$('#board').value||p.boards.includes($('#board').value))&&(!$('#level').value||p.level===$('#level').value)&&(!$('#cat').value||p.category===$('#cat').value)&&(!m||store[m].includes(p.id)));
 $('#grid').innerHTML=hits.map(p=>`<a class="card ${esc(p.level)}" href="#p/${p.id}"><h3>${esc(p.name)}</h3><p>${esc(p.description)}</p><small>${esc(p.level)}, ${esc(p.boards.join(', '))}</small></a>`).join('')||'<p>No projects match. Clear the search or filters.</p>';
}
const section=(t,v)=>list(v).length?`<h2>${t}</h2><ul>${list(v).map(x=>`<li>${esc(text(x))}</li>`).join('')}</ul>`:'';
function show(p){
 store.recent=[p.id,...store.recent.filter(x=>x!==p.id)].slice(0,10);save('recent');
 const code=p.code||p.sketch||'';
 $('#detail').innerHTML=`<a href="#library">Back to projects</a><h1>${esc(p.name)}</h1><p>${esc(p.description)}</p>
 <p><small>${esc(p.level)}. ${esc(p.boards.join(', '))}. ${esc(p.time)}. Status: ${esc(p.status)}</small></p>
 <div class="actions"><button data-t="fav" aria-pressed="${store.fav.includes(p.id)}">Save favourite</button><button data-t="done" aria-pressed="${store.done.includes(p.id)}">Mark completed</button><button id="print">Print instructions</button>${code?'<button id="copy">Copy code</button><button id="dl">Download code</button>':''}</div>
 ${p.working_principle?`<h2>Working principle</h2><p>${esc(p.working_principle)}</p>`:''}
 ${section('Components (quantity and specification)',p.parts)}
 ${p.wiring?`<h2>Wiring diagram</h2><table><tr><th>From</th><th></th><th>To</th></tr>${p.wiring.map(([a,b])=>`<tr><td>${esc(a)}</td><td style="color:var(--orange)">━━━</td><td>${esc(b)}</td></tr>`).join('')}</table>`:''}
 ${section('Libraries',p.libraries)}${section('Installation',p.install)}
 ${list(p.steps).length?'<h2>Build checklist</h2>'+list(p.steps).map((s,i)=>`<p><label><input type="checkbox" data-s="${p.id}:${i}" ${store.steps.includes(p.id+':'+i)?'checked':''}> ${esc(text(s))}</label></p>`).join(''):''}
 ${code?`<h2>Code</h2><pre><code>${esc(code)}</code></pre>`:''}
 ${section('Testing',p.testing)}${section('Troubleshooting',p.troubleshooting)}${section('Safety',p.safety)}`;
 $('#detail').querySelectorAll('[data-t]').forEach(b=>b.onclick=()=>{toggle(b.dataset.t,p.id);b.setAttribute('aria-pressed',store[b.dataset.t].includes(p.id))});
 $('#detail').querySelectorAll('[data-s]').forEach(c=>c.onchange=()=>toggle('steps',c.dataset.s));
 $('#print').onclick=()=>print();
 if(code){$('#copy').onclick=async e=>{try{await navigator.clipboard.writeText(code);e.target.textContent='Copied'}catch{e.target.textContent='Copy failed, select the code instead'}};
  $('#dl').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([code]));a.download=p.id+'.ino';a.click();URL.revokeObjectURL(a.href)}}
}
function route(){const p=all.find(p=>location.hash==='#p/'+p.id);$('#home').hidden=!!p;$('#detail').hidden=!p;if(p){show(p);scrollTo(0,0)}else render()}
(async()=>{
 const [own,lib]=await Promise.all([get('projects.json'),get('library.json')]);
 all=[...new Map([...lib,...own].map(normal).map(p=>[p.id,p])).values()];
 options($('#board'),'All boards',all.flatMap(p=>p.boards));options($('#level'),'All levels',all.map(p=>p.level));options($('#cat'),'All categories',all.map(p=>p.category));
 $('#stats').textContent=`${all.length} projects, ${new Set(all.flatMap(p=>p.boards)).size} boards`;
 ['q','board','level','cat','mine'].forEach(i=>$('#'+i).oninput=render);
 addEventListener('hashchange',route);route();
 if(!all.length)$('#grid').textContent='No projects loaded. Start the local server and keep library.json in this folder.';
})();
