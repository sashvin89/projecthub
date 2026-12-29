// "What can I build?" - uses all, $, esc, load from app.js
const KNOWN=[['LED',/\bLED\b/],['220 ohm resistor',/220 ohm/],['1k resistor',/\b1k\b/],['2k resistor',/\b2k\b/],['10k resistor',/\b10k resistor/],
['10k potentiometer',/potentiometer/i],['LDR (light sensor)',/\bLDR\b/],['SG90 servo',/SG90/],['5 V 1 A supply',/5 V 1 A/],['Passive buzzer',/buzzer/i],
['Push button',/push button/i],['HC-SR04 distance sensor',/HC-SR04/],['HC-SR501 motion sensor',/HC-SR501/],['HC-05 Bluetooth module',/HC-05/],
['LM35 temperature sensor',/LM35/],['Soil moisture sensor',/soil moisture/i],['Small bin with light lid',/small bin/i]];
function needs(p){
  return [...new Set(p.parts.map(String).flatMap(s=>{
    if(/^(jumper|usb|breadboard)/i.test(s)||/\b(UNO|Nano|ESP32)\b/.test(s))return[];
    const found=KNOWN.filter(([,r])=>r.test(s)).map(([n])=>n);
    return found.length?found:[s.replace(/^\d+ x /,'')];
  }))];
}
const owned=new Set(load('owned'));
const chip=v=>`<label><input type="checkbox" value="${esc(v)}" ${owned.has(v)?'checked':''}> ${esc(v)}</label>`;
function matches(){
  const boards=all.flatMap(p=>p.boards);
  if(!boards.some(b=>owned.has(b))){$('#results').innerHTML='<p>Tick the board you have to see projects.</p>';return}
  const res=all.filter(p=>p.boards.some(b=>owned.has(b))).map(p=>({p,miss:needs(p).filter(n=>!owned.has(n))}));
  const group=(title,items)=>items.length?`<h3>${title}</h3><ul>${items.map(({p,miss})=>`<li><a href="#p/${p.id}">${esc(p.name)}</a>${miss.length?' needs '+esc(miss.join(', ')):''}</li>`).join('')}</ul>`:'';
  $('#results').innerHTML=(group('Ready to build',res.filter(r=>!r.miss.length))+group('Almost there',res.filter(r=>r.miss.length&&r.miss.length<=2)))||'<p>Nothing close yet. Tick more parts.</p>';
}
function picker(){
  $('#boards').innerHTML=[...new Set(all.flatMap(p=>p.boards))].sort().map(chip).join('');
  $('#parts').innerHTML=[...new Set(all.flatMap(needs))].sort().map(chip).join('');
  matches();
}
$('#build').addEventListener('toggle',picker);
$('#build').addEventListener('change',e=>{
  const c=e.target;c.checked?owned.add(c.value):owned.delete(c.value);
  try{localStorage.setItem('owned',JSON.stringify([...owned]))}catch{}
  matches();
});
