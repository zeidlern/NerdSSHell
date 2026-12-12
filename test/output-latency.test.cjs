'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('renderer decodes binary output and snapshots without interpreting partial UTF-8', () => {
  const source = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  const code = source.slice(source.indexOf('function decode(data)'), source.indexOf('async function copySelection'));
  const decode = vm.runInNewContext(code + '\ndecode', { atob, Uint8Array });
  const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const text = Buffer.from('A🌍語');
  for (const bytes of [Buffer.alloc(0), allBytes, text.subarray(0, 3), text.subarray(3), Buffer.alloc(4 * 1024 * 1024, allBytes)]) {
    const actual = decode(bytes.toString('base64'));
    assert.ok(actual instanceof Uint8Array);
    assert.ok(bytes.equals(actual));
  }
  assert.throws(() => decode('%%%'));
});
function fixture({ack=true,options={}}={}){let now=0,next=1,output;const timers=new Map(),events=[],module={exports:{}};const schedule=(fn,delay)=>{const id=next++;timers.set(id,{fn,due:now+delay});return id;};
function advance(time){for(;;){const due=[...timers].filter(([,t])=>t.due<=time).sort((a,b)=>a[1].due-b[1].due)[0];if(!due)break;timers.delete(due[0]);now=due[1].due;due[1].fn();}now=time;}
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/output-buffer.cjs'),'utf8'),{module,exports:module.exports,require,Buffer,setTimeout:schedule,clearTimeout:id=>timers.delete(id)});
output=new module.exports.OutputBuffer({emit:(type,data)=>{events.push({type,at:now,...data});if(ack&&type==='output')output.ack(data.key,data.epoch,data.sequence);},recover:async key=>output.discard(key),...options});return{output,events,timers,advance,frames:()=>events.filter(e=>e.type==='output')};}
test('A steady sub-threshold trickle renders within its first deadline and retains all bytes in order',()=>{const f=fixture(),expected=[];for(let i=0;i<100;i++){f.advance(i*10);const bytes=Buffer.alloc(32,65+i%26);expected.push(bytes);f.output.queue('fixture',bytes);}assert.ok(f.frames().length>40);assert.equal(f.frames()[0].at,12);f.advance(1002);assert.deepEqual(Buffer.concat(f.frames().map(e=>Buffer.from(e.data,'base64'))),Buffer.concat(expected));assert.equal(f.timers.size,0);});
test('Quiet output and independent views keep their own 12ms deadlines',()=>{const f=fixture();f.output.queue('a',Buffer.from('a'));f.advance(5);f.output.queue('b',Buffer.from('b'));f.advance(12);assert.deepEqual(f.frames().map(e=>[e.key,e.at]),[['a',12]]);f.advance(17);assert.deepEqual(f.frames().map(e=>[e.key,e.at]),[['a',12],['b',17]]);});
test('No extra timers or frames are created while a renderer acknowledgement is outstanding',()=>{const f=fixture({ack:false});f.output.queue('fixture',Buffer.from('first'));f.advance(12);const first=f.frames()[0];for(let i=0;i<100;i++){f.advance(20+i*10);f.output.queue('fixture',Buffer.from('x'));}assert.equal(f.frames().length,1);assert.equal(f.timers.size,0);f.output.ack('fixture',first.epoch,first.sequence);assert.equal(f.frames().length,2);assert.equal(Buffer.from(f.frames()[1].data,'base64').toString(),'x'.repeat(100));assert.equal(f.timers.size,0);});
test('Discard cancels pending delivery and old acknowledgements cannot release replacement bytes',()=>{const f=fixture({ack:false});f.output.queue('fixture',Buffer.from('old'));f.advance(12);const old=f.frames()[0];f.output.discard('fixture');f.advance(20);f.output.queue('fixture',Buffer.from('new'));f.output.ack('fixture',old.epoch,old.sequence);f.advance(31);assert.equal(f.frames().length,1);f.advance(32);assert.equal(f.frames().length,2);assert.equal(Buffer.from(f.frames()[1].data,'base64').toString(),'new');f.output.discard('fixture');assert.equal(f.timers.size,0);});
test('Large batches flush immediately and do not leave a second timer callback behind',()=>{const f=fixture();f.output.queue('fixture',Buffer.alloc(32769,65));assert.equal(f.frames().length,1);assert.equal(f.frames()[0].at,0);assert.equal(f.timers.size,0);f.advance(3);f.output.queue('fixture',Buffer.from('tail'));f.advance(14);assert.equal(f.frames().length,1);f.advance(15);assert.equal(f.frames().length,2);});
test('Discard before first delivery cancels the old deadline and preserves the replacement deadline',()=>{const f=fixture();f.output.queue('fixture',Buffer.from('old'));f.advance(5);f.output.discard('fixture');f.output.queue('fixture',Buffer.from('new'));f.advance(12);assert.equal(f.frames().length,0);f.advance(17);assert.equal(f.frames().length,1);assert.equal(Buffer.from(f.frames()[0].data,'base64').toString(),'new');assert.equal(f.timers.size,0);});
