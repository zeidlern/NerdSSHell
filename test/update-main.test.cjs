'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {EventEmitter}=require('node:events'),{createRequire}=require('node:module'),{createHash}=require('node:crypto');
const {Readable}=require('node:stream');
const bytes=Buffer.from('MZinert-main-upgrade-fixture');
const data={id:71,tag_name:'v1.1.0',html_url:'https://github.com/zeidlern/NerdSSHell/releases/tag/v1.1.0',draft:false,prerelease:false,published_at:'2026-10-08T12:00:00Z',assets:[{id:72,name:'NerdSSHell-1.1.0-x64-Setup.exe',state:'uploaded',size:bytes.length,digest:'sha256:'+createHash('sha256').update(bytes).digest('hex'),browser_download_url:'https://github.com/zeidlern/NerdSSHell/releases/download/v1.1.0/NerdSSHell-1.1.0-x64-Setup.exe'}]};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(value){for(let n=0;n<300;n++){if(value())return;await delay(10)}throw new Error('Synthetic update-main wait failed')}
async function fixture(t,settings={}){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nerdsshell-update-main-'));const handlers=new Map(),events=[],requests=[],handoffs=[],timers=[];let win;
 const app=new EventEmitter();Object.assign(app,{isPackaged:settings.packaged!==false,getPath:()=>directory,setPath(){},getVersion:()=>settings.version||'1.0.4',commandLine:{getSwitchValue:name=>name==='user-data-dir'?directory:name==='remote-debugging-port'&&settings.debug?'9222':''},requestSingleInstanceLock:()=>true,whenReady:()=>Promise.resolve(),setAppUserModelId(){},quit(){const e={preventDefault(){this.prevented=true}};app.emit('before-quit',e);if(!e.prevented)app.finished=(app.finished||0)+1;},exit(){throw new Error('Unexpected startup exit')}});
 class Window extends EventEmitter{constructor(){super();win=this;this.webContents=new EventEmitter();Object.assign(this.webContents,{mainFrame:{url:'nerdsshell://app/ui/index.html'},send:(_channel,e)=>events.push(e),setWindowOpenHandler(){},session:{setPermissionRequestHandler(){},setPermissionCheckHandler(){}}});}isDestroyed(){return false}isMinimized(){return false}flashFrame(){}focus(){}loadURL(){this.webContents.emit('did-finish-load');return Promise.resolve()}}
 const filename=path.resolve(__dirname,'../src/main.cjs'),actual=createRequire(filename);
 const electron={app,BrowserWindow:Window,ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},dialog:{showErrorBox(){throw new Error('Unexpected native startup error')}},clipboard:{},Menu:{setApplicationMenu(){}},shell:{},protocol:{registerSchemesAsPrivileged(){},handle(){}},net:{request(options){const {url}=options;requests.push({url,options});const request=new EventEmitter();let response,closed=false;request.abort=()=>{if(closed)return;closed=true;request.emit('abort');response?.destroy();request.emit('close')};request.end=()=>{queueMicrotask(()=>{if(closed)return;response=Readable.from([url.includes('/releases/latest')?Buffer.from(JSON.stringify(settings.releaseData?.() ?? data)):bytes]);response.statusCode=settings.responseStatus?.(url) ?? 200;response.headers={};response.on('end',()=>queueMicrotask(()=>{if(!closed){closed=true;request.emit('close')}}));request.emit('response',response)})};return request;}},safeStorage:{isEncryptionAvailable:()=>false}};
 const context=vm.createContext({require:name=>name==='electron'?electron:name==='node:timers'?{setInterval(fn,ms){const timer={fn,ms,active:true,unref(){this.unrefed=true}};timers.push(timer);return timer},clearInterval(timer){timer.active=false}}:name==='./update-handoff.cjs'?{async armUpdate(plan){const handoff={plan,releases:0,cancels:0,async release(){this.releases++},async cancel(){this.cancels++}};handoffs.push(handoff);if(settings.armGate)await settings.armGate;return handoff;}}:actual(name),__dirname:path.dirname(filename),Buffer,process:{...process,platform:'win32',arch:'x64',execPath:path.join(directory,'NerdSSHell.exe')},console,setTimeout,clearTimeout});
 vm.runInContext(fs.readFileSync(filename,'utf8'),context,{filename});await until(()=>win&&handlers.has('nerdsshell:state'));
 const reply=(e,value)=>handlers.get('nerdsshell:promptReply')({sender:win.webContents,senderFrame:win.webContents.mainFrame},e.id,value);
 const state=()=>vm.runInContext('({quitting,quitPending,updater:startupUpdater,connections})',context);
 const addRemote=(count=1)=>{context.fixtureRemote={connected:true,client:{},shells:new Map(count?[['shell',{dead:false}]]:[]),activeShellCount:()=>count,disconnects:0,disconnect(){this.disconnects++;this.connected=false}};vm.runInContext("connections.set('fixture',{profile:{id:'fixture',sessionMode:'persistent'},remote:fixtureRemote,wanted:true,secrets:{}})",context);return context.fixtureRemote};
 t.after(async()=>{await state().updater?.cancel(true);for(const h of handoffs){if(fs.existsSync(h.plan.stageDirectory))fs.rmSync(h.plan.stageDirectory,{recursive:true,force:true})}fs.rmSync(directory,{recursive:true,force:true})});
 return{app,win,events,requests,handoffs,reply,state,addRemote,context,timers};
}
const updateEvent=value=>value.events.find(e=>e.type==='prompt'&&e.title==='NerdSSHell update available');
test('actual main startup offers Upgrade/Not now once in the shared trusted dialog',async t=>{
 const value=await fixture(t);await until(()=>updateEvent(value));const e=updateEvent(value);assert.deepEqual(Array.from(e.buttons),['Upgrade','Not now']);assert.equal(e.cancelId,1);assert.equal(e.defaultId,1);assert.equal('signal'in e,false);assert.equal('valid'in e,false);assert.equal(e.rememberPasswordAvailable,false);
 await value.reply(e,'choice:1');await value.state().updater.task;assert.equal(value.requests.length,1);assert.equal(value.handoffs.length,0);assert.equal(value.app.finished,undefined);
 value.win.webContents.emit('did-finish-load');await delay(10);assert.equal(value.requests.length,1);
});
test('actual source/debug startup never contacts GitHub',async t=>{for(const settings of [{packaged:false},{debug:true}]){const value=await fixture(t,settings);await delay(20);assert.equal(value.requests.length,0);assert.equal(value.timers.length,0)}});
test('actual accepted main update invokes normal quit and acknowledged installer handoff',async t=>{
 const value=await fixture(t);await until(()=>updateEvent(value));await value.reply(updateEvent(value),'choice:0');await until(()=>value.app.finished===1).catch(error=>{console.log(JSON.stringify({notices:value.events.filter(e=>e.type==='notice').map(e=>e.message),handoffs:value.handoffs.map(h=>({releases:h.releases,cancels:h.cancels})),quitting:value.state().quitting,aborted:value.state().updater.controller.signal.aborted}));throw error});assert.equal(value.requests.length,2);assert.equal(value.handoffs.length,1);assert.equal(value.handoffs[0].releases,1);assert.equal(value.handoffs[0].cancels,0);assert.equal(value.state().quitting,true);
 await assert.rejects(value.reply(updateEvent(value),'choice:0'),/closing/);
});
test('actual Standard quit cancellation keeps remote work and never starts installer',async t=>{
 const value=await fixture(t);const remote=value.addRemote();await until(()=>updateEvent(value));await value.reply(updateEvent(value),'choice:0');await until(()=>value.events.some(e=>e.title==='Close nonpersistent consoles?'));const consent=value.events.find(e=>e.title==='Close nonpersistent consoles?');await value.reply(consent,'choice:1');await until(()=>!value.state().quitPending);
 assert.equal(remote.disconnects,0);assert.equal(value.handoffs.length,0);assert.equal(value.app.finished,undefined);assert.equal(value.state().updater.ready,null);
});
test('actual unsaved Scratchpad refusal preserves notes and cancels update',async t=>{
 const value=await fixture(t);value.app.nerdsshellScratchpadDirty=true;value.app.nerdsshellScratchpadRevision=4;await until(()=>updateEvent(value));await value.reply(updateEvent(value),'choice:0');await until(()=>value.events.some(e=>e.title==='Discard unsaved scratchpad?'));await value.reply(value.events.find(e=>e.title==='Discard unsaved scratchpad?'),'choice:1');await until(()=>!value.state().quitPending);assert.equal(value.app.nerdsshellScratchpadDirty,true);assert.equal(value.handoffs.length,0);assert.equal(value.app.finished,undefined);
});
test('main revalidates new work after slow handoff preparation and cancels stale approval',async t=>{
 let release;const armGate=new Promise(resolve=>release=resolve);const value=await fixture(t,{armGate});const remote=value.addRemote();await until(()=>updateEvent(value));await value.reply(updateEvent(value),'choice:0');await until(()=>value.events.some(e=>e.title==='Close nonpersistent consoles?'));await value.reply(value.events.find(e=>e.title==='Close nonpersistent consoles?'),'choice:0');await until(()=>value.handoffs.length===1);remote.shells.set('new-shell',{dead:false});release();await until(()=>!value.state().quitPending);assert.equal(remote.disconnects,0);assert.equal(value.handoffs[0].releases,0);assert.equal(value.handoffs[0].cancels,1);assert.equal(value.app.finished,undefined);
});
test('renderer reload aborts its updater prompt without accepting or exiting',async t=>{const value=await fixture(t);await until(()=>updateEvent(value));value.win.webContents.emit('did-start-loading');await value.state().updater.task;assert.equal(value.handoffs.length,0);assert.equal(value.app.finished,undefined);assert.equal(value.requests.length,1);assert.ok(value.events.some(e=>e.type==='promptCancelled'))});

test('hourly Windows check discovers a newer release without restarting, and never overlaps or repeats a dismissed offer',async t=>{
 const latest={...data,tag_name:'v1.0.4',html_url:'https://github.com/zeidlern/NerdSSHell/releases/tag/v1.0.4'};let current=latest;
 const f=await fixture(t,{releaseData:()=>current});await until(()=>f.timers.length===1);assert.equal(f.timers[0].ms,3600000);assert.equal(f.timers[0].unrefed,true);await f.state().updater.task;
 const remote=f.addRemote();assert.equal(f.requests.length,1);assert.equal(updateEvent(f),undefined);current=data;f.timers[0].fn();await until(()=>updateEvent(f));
 f.timers[0].fn();await delay(20);assert.equal(f.requests.length,2);await f.reply(updateEvent(f),null);await f.state().updater.task;await delay(0);
 f.timers[0].fn();await f.state().updater.task;await delay(0);assert.equal(f.requests.length,3);assert.equal(f.events.filter(e=>e.title==='NerdSSHell update available').length,1);
 current={...data,id:73,tag_name:'v1.1.1',html_url:'https://github.com/zeidlern/NerdSSHell/releases/tag/v1.1.1',assets:[{...data.assets[0],id:74,name:'NerdSSHell-1.1.1-x64-Setup.exe',browser_download_url:'https://github.com/zeidlern/NerdSSHell/releases/download/v1.1.1/NerdSSHell-1.1.1-x64-Setup.exe'}]};
 f.timers[0].fn();await until(()=>f.events.filter(e=>e.title==='NerdSSHell update available').length===2);await f.reply(f.events.filter(e=>e.title==='NerdSSHell update available').at(-1),'choice:1');await f.state().updater.task;await delay(0);
 f.win.webContents.emit('did-start-loading');f.timers[0].fn();assert.equal(f.requests.length,4);f.win.webContents.emit('did-finish-load');f.app.emit('will-quit');assert.equal(f.timers[0].active,false);assert.equal(f.handoffs.length,0);assert.equal(remote.disconnects,0);assert.equal(f.app.finished,undefined);
});

test('accepting an hourly-discovered release uses the same verified installer handoff',async t=>{
 let current={...data,tag_name:'v1.0.4',html_url:'https://github.com/zeidlern/NerdSSHell/releases/tag/v1.0.4'};const f=await fixture(t,{releaseData:()=>current});await until(()=>f.timers.length===1);await f.state().updater.task;await delay(0);
 current=data;f.timers[0].fn();await until(()=>updateEvent(f));await f.reply(updateEvent(f),'choice:0');await until(()=>f.app.finished===1);assert.equal(f.handoffs.length,1);assert.equal(f.handoffs[0].releases,1);assert.equal(f.requests.length,3);
});

test('failed hourly metadata check stays quiet and recovers at the next check',async t=>{
 let current={...data,tag_name:'v1.0.4',html_url:'https://github.com/zeidlern/NerdSSHell/releases/tag/v1.0.4'},status=200;
 const f=await fixture(t,{releaseData:()=>current,responseStatus:()=>status});await until(()=>f.timers.length===1);await f.state().updater.task;await delay(0);
 status=503;f.timers[0].fn();await f.state().updater.task;await delay(0);assert.equal(f.events.filter(e=>e.type==='notice').length,0);
 status=200;current=data;f.timers[0].fn();await until(()=>updateEvent(f));await f.reply(updateEvent(f),'choice:1');await f.state().updater.task;assert.equal(f.requests.length,3);
});
