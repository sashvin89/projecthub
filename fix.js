// "Fix My Build" for Traffic Light (red D10, yellow D9, green D8)
(()=>{
const blink=pin=>`void setup(){pinMode(${pin},OUTPUT);}
void loop(){digitalWrite(${pin},HIGH);delay(500);digitalWrite(${pin},LOW);delay(500);}`;
const led=(colour,pin)=>({ask:`Upload this test. Does the ${colour} LED blink?`,code:blink(pin),
 yes:`The ${colour} LED wiring works. Upload the project code again. If it still fails, test another colour.`,
 no:`Unplug USB, then check in order:\n1. Turn the ${colour} LED around (long leg towards D${pin}).\n2. The wire goes from D${pin} through the 220 ohm resistor to the long leg.\n3. The short leg goes to GND.\n4. Try a different LED.`});
const tests={
 'The code will not upload':{ask:'Unplug the wires from the board, keep USB connected, and upload again. Does it upload?',
  yes:'The board is fine. A wire is causing the problem. Reconnect one wire at a time and check for shorts.',
  no:'Check in order:\n1. Tools > Board matches your board.\n2. Tools > Port is selected.\n3. Try another USB cable (some only charge).\n4. On some Nanos, choose Processor > ATmega328P (Old Bootloader).'},
 'No LED lights up':{ask:'Upload this test. Does the small LED on the board blink?',code:blink(13),
  yes:'The board and upload work. Check that the short LED legs reach GND through the same breadboard row or rail, then test each colour.',
  no:'The sketch is not running. Choose "The code will not upload" and follow those checks.'},
 'Red LED does not work':led('red',10),
 'Yellow LED does not work':led('yellow',9),
 'Green LED does not work':led('green',8)};
const box=document.querySelector('#detail');
function add(){
 if(box.querySelector('h1')?.textContent!=='Traffic Light'||box.querySelector('#fix'))return;
 const d=document.createElement('section');d.id='fix';d.className='actions';d.style.display='block';
 d.innerHTML='<h2>Fix My Build</h2><p>What is wrong?</p><div class="actions"></div><div aria-live="polite"></div>';
 const [menu,out]=d.querySelectorAll('div');
 const el=(tag,t,parent)=>{const e=document.createElement(tag);e.textContent=t;parent.append(e);return e};
 for(const [name,t] of Object.entries(tests))el('button',name,menu).onclick=()=>{
  out.innerHTML='';el('p',t.ask,out);
  if(t.code){el('pre',t.code,out);const c=el('button','Copy test code',out);
   c.onclick=()=>navigator.clipboard.writeText(t.code).then(()=>c.textContent='Copied',()=>c.textContent='Copy failed, select the code')}
  const row=el('p','',out),answer=el('p','',out);answer.style.whiteSpace='pre-line';
  el('button','Yes',row).onclick=()=>answer.textContent=t.yes;
  el('button','No',row).onclick=()=>answer.textContent=t.no;
 };
 box.querySelector('.actions').after(d);
}
new MutationObserver(add).observe(box,{childList:true});add();
})();
