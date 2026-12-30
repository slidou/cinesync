// Personalization v1. Separate from the identity vault and admission protocol.
import {sign, verify} from './room-security.mjs';

export const LIMITS = Object.freeze({input:12*1024*1024, avatar:64*1024, background:450*1024,
  banner:250*1024, wire:1100*1024, backup:40*1024*1024, themes:32,
  receiveBytes:8*1100*1024, receiveCount:8});
export const DEFAULT_THEME = Object.freeze({name:'Salon privé',accent:'#a58aff',chat:'#171b2b',
  background:null,banner:null,fit:'cover',position:'center',bannerPosition:'center'});
const keyRE = /^[A-Za-z0-9_-]{87}$/;
const colorRE = /^#[0-9a-f]{6}$/i;
const fail = message => { throw Error(message); };
const plain = o => o && typeof o === 'object' && !Array.isArray(o);
function exact(o, keys) {
  if(!plain(o) || Object.keys(o).sort().join() !== [...keys].sort().join()) fail('Structure de personnalisation invalide.');
}
function text(s,max) {
  if(typeof s !== 'string' || !s.trim() || s.length>max || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s)) fail('Nom invalide.');
  return s.trim();
}
export function color(s) { if(typeof s!=='string'||!colorRE.test(s)) fail('Couleur invalide.'); return s.toLowerCase(); }
function luminance(s){
  const c=color(s).slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return c[0]*.2126+c[1]*.7152+c[2]*.0722;
}
export function readable(s) {return luminance(s)>=.179?'#10121b':'#ffffff';}
export function chatColor(fg,bg){
  const a=luminance(fg),b=luminance(bg);
  return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5?fg:'#f3efff';
}
export function profile(p) {
  exact(p,['name','color','avatar']);
  return {name:text(p.name,20),color:color(p.color),avatar:asset(p.avatar,'avatar')};
}
export function theme(t) {
  exact(t,Object.keys(DEFAULT_THEME));
  if(!['cover','contain'].includes(t.fit)||!['center','top','bottom','left','right'].includes(t.position)||
    !['center','top','bottom'].includes(t.bannerPosition)) fail('Cadrage invalide.');
  const chat=color(t.chat);
  // Chat text is always light: constrain the customizable surface's luminance.
  if(luminance(chat)>.13) fail('Choisissez une couleur de discussion plus sombre.');
  return {name:text(t.name,40),accent:color(t.accent),chat,background:asset(t.background,'background'),
    banner:asset(t.banner,'banner'),fit:t.fit,position:t.position,bannerPosition:t.bannerPosition};
}
// Read dimensions before decoding, including malicious images with enormous canvases.
export function imageInfo(bytes) {
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes), d=new DataView(b.buffer,b.byteOffset,b.byteLength);
  let width,height,type;
  const ascii=(offset,n)=>String.fromCharCode(...b.subarray(offset,offset+n));
  if(b.length>=24 && ascii(1,3)==='PNG' && b[0]===137 && ascii(12,4)==='IHDR') {
    type='image/png';width=d.getUint32(16);height=d.getUint32(20);
  } else if(b.length>=12 && b[0]===255 && b[1]===216) {
    type='image/jpeg';let i=2;
    while(i+8<b.length) {
      if(b[i++]!==255) break;
      while(b[i]===255)i++;
      const marker=b[i++],size=d.getUint16(i);
      if(size<2||i+size>b.length)break;
      if([192,193,194].includes(marker)){height=d.getUint16(i+3);width=d.getUint16(i+5);break;}
      i+=size;
    }
  } else if(b.length>=30 && ascii(0,4)==='RIFF' && ascii(8,4)==='WEBP') {
    type='image/webp';const kind=ascii(12,4);
    if(kind==='VP8X'){width=1+b[24]+b[25]*256+b[26]*65536;height=1+b[27]+b[28]*256+b[29]*65536;}
    else if(kind==='VP8 ' && b[23]===157 && b[24]===1 && b[25]===42){width=d.getUint16(26,true)&16383;height=d.getUint16(28,true)&16383;}
    else if(kind==='VP8L' && b[20]===47){const bits=d.getUint32(21,true);width=(bits&16383)+1;height=((bits>>>14)&16383)+1;}
  }
  if(!width||!height||width>16000||height>16000||width*height>40e6) fail('Image invalide ou trop grande (40 mégapixels maximum). PNG, JPEG ou WebP requis.');
  return {width,height,type};
}
export function asset(a,kind) {
  if(a===null)return null;
  if(typeof a!=='string'||a.length>Math.ceil(LIMITS[kind]*4/3)+32||!/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(a)) fail('Ressource image invalide ou trop volumineuse.');
  const bytes=Uint8Array.from(atob(a.slice(a.indexOf(',')+1)),c=>c.charCodeAt(0));
  if(bytes.length>LIMITS[kind])fail('Image trop volumineuse.');
  const info=imageInfo(bytes),max=kind==='avatar'?256:kind==='banner'?1600:2560;
  if(!a.startsWith('data:'+info.type+';')||info.width>max||info.height>max)fail('Dimensions ou format de l’image invalides.');
  return a;
}
export async function decodeAsset(a,kind){
  asset(a,kind);if(a===null||typeof createImageBitmap!=='function')return;
  const bytes=Uint8Array.from(atob(a.slice(a.indexOf(',')+1)),c=>c.charCodeAt(0)),info=imageInfo(bytes);
  let bitmap;
  try{
    bitmap=await createImageBitmap(new Blob([bytes],{type:info.type}));
    if(bitmap.width!==info.width||bitmap.height!==info.height)fail('Dimensions décodées incohérentes.');
  }catch{fail('Le contenu de l’image est illisible.');}finally{bitmap?.close();}
}
export async function normalizeImage(file,kind) {
  if(!Object.hasOwn(LIMITS,kind)||!['avatar','background','banner'].includes(kind)||!file?.size||file.size>LIMITS.input) fail('Image trop volumineuse (12 Mo maximum).');
  const info=imageInfo(await file.arrayBuffer());
  if(file.type && file.type!==info.type)fail('Le contenu ne correspond pas au format annoncé.');
  const bitmap=await createImageBitmap(new Blob([file],{type:info.type}));
  try {
    let max=kind==='avatar'?256:kind==='banner'?1600:2560;
    for(let attempt=0;attempt<5;attempt++,max=Math.floor(max*.75)) {
      const scale=Math.min(1,max/bitmap.width,max/bitmap.height),c=document.createElement('canvas');
      c.width=Math.max(1,Math.round(bitmap.width*scale));c.height=Math.max(1,Math.round(bitmap.height*scale));
      c.getContext('2d').drawImage(bitmap,0,0,c.width,c.height);
      const url=c.toDataURL('image/webp',.82-attempt*.09);
      try { return asset(url,kind); }catch { /* retry with fewer pixels */ }
    }
    fail('Impossible de réduire cette image. Choisissez une image plus simple.');
  } finally {bitmap.close();}
}

export class CustomStore {
  constructor(){this.db=null;}
  async open(){
    if(this.db)return this.db;
    this.db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('cinesync-customization',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('records');
      r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Stockage occupé : fermez les autres onglets.'));
      r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();this.db=null;};resolve(r.result);};
    });return this.db;
  }
  async get(key){const db=await this.open();return new Promise((resolve,reject)=>{
    const tx=db.transaction('records'),r=tx.objectStore('records').get(key);
    tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error);
  });}
  async putMany(entries){const db=await this.open();return new Promise((resolve,reject)=>{
    const tx=db.transaction('records','readwrite');for(const [k,v]of entries)tx.objectStore('records').put(v,k);
    tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error||Error('Sauvegarde impossible.'));
  });}
}
export const compare = (a,b) => a.counter-b.counter || (a.author<b.author?-1:a.author>b.author?1:0);
const stamp = e => e ? `${e.counter}:${e.author}` : '';
function envelope(e,kind,room) {
  exact(e,['v','kind','room','counter','author','parent','value','signature']);
  if(e.v!==1||e.kind!==kind||e.room!==room||!Number.isSafeInteger(e.counter)||e.counter<1||e.counter>1e12||
    typeof e.author!=='string'||!keyRE.test(e.author)||typeof e.parent!=='string'||e.parent.length>120||
    typeof e.signature!=='string'||e.signature.length!==86)fail('Annonce de personnalisation invalide.');
  const value=kind==='profile'?profile(e.value):theme(e.value);
  return {...e,value};
}
const payload=e=>[ 'cinesync-customization-v1',e.kind,e.room,e.counter,e.author,e.parent,e.value ];
export class Customization {
  constructor({store=new CustomStore(),identity,room,allows,peerKey,members,send,changed=()=>{},notice=()=>{}}){
    Object.assign(this,{store,identity,room,allows,peerKey,members,send,changed,notice});
    this.current=null;this.mine=null;this.remote=null;this.themes=[];this.queue=Promise.resolve();this.clock=0;
    this.validImages=new Set();
    this.receiving=new Set();this.receiveBytes=0;
  }
  async images(value,kind){
    for(const [type,a]of kind==='profile'?[['avatar',value.avatar]]:[['background',value.background],['banner',value.banner]]){
      if(a&&!this.validImages.has(a)){
        await decodeAsset(a,type);if(this.validImages.size>=12)this.validImages.clear();this.validImages.add(a);
      }
    }
  }
  serial(fn){const result=this.queue.then(fn);this.queue=result.catch(()=>{});return result;}
  async signed(kind,value,parent='') {
    const e={v:1,kind,room:this.room,counter:++this.clock,author:this.identity.publicKey,parent,value,signature:''};
    e.signature=await sign(this.identity,payload(e));return e;
  }
  async checked(e,kind){
    const clean=envelope(e,kind,this.room);
    if(!await verify(clean.author,clean.signature,payload(clean)))fail('Signature de personnalisation invalide.');
    await this.images(clean.value,kind);
    return clean;
  }
  async init(name) {
    const state=await this.store.get('room:'+this.room),saved=await this.store.get('profile:'+this.identity.publicKey);
    try {
      if(state){
        if(state.v!==1||!Array.isArray(state.themes)||state.themes.length>LIMITS.themes)fail('Version du stockage invalide.');
        this.themes=state.themes.map(t=>({id:text(t.id,120),label:text(t.label,70),value:theme(t.value)}));
        for(const t of this.themes)await this.images(t.value,'theme');
        if(state.current)this.current=await this.checked(state.current,'theme');
        if(!Number.isSafeInteger(state.clock)||state.clock<0||state.clock>1e12)fail('Horloge invalide.');
        this.clock=Math.max(state.clock,this.current?.counter||0);
      }
    }catch(e){
      await this.store.putMany([['recovery:'+this.room+':'+Date.now(),state]]);
      this.current=null;this.themes=[];this.notice('Préférences illisibles : copie de récupération conservée dans le stockage local.');
    }
    let p;
    try{p=saved?profile(saved):profile({name,color:'#baa8ff',avatar:null});}catch{p=profile({name:'Invité',color:'#baa8ff',avatar:null});}
    p.name=text(name,20);
    try{await this.images(p,'profile');}catch{p.avatar=null;this.notice('Avatar illisible : profil restauré sans image.');}
    if(this.current&&!this.members().includes(this.current.author))this.current=await this.signed('theme',this.current.value,stamp(this.current));
    this.mine=await this.signed('profile',p);await this.persist();this.changed();return this;
  }
  state(current=this.current,themes=this.themes){return {v:1,current,themes,clock:this.clock};}
  async persist(current=this.current,themes=this.themes,mine=this.mine){
    await this.store.putMany([['room:'+this.room,this.state(current,themes)],['profile:'+this.identity.publicKey,mine.value]]);
  }
  snapshot(){return {v:1,profile:this.mine,theme:this.current};}
  async publish(target){try{await this.send(this.snapshot(),target);}catch{this.notice('Préférences sauvegardées. La synchronisation reprendra à la reconnexion.');}}
  updateProfile(p){return this.serial(async()=>{
    const clean=profile(p);await this.images(clean,'profile');
    const next=await this.signed('profile',clean);await this.persist(this.current,this.themes,next);
    this.mine=next;this.changed();void this.publish();
  });}
  updateTheme(t,expected=this.current){return this.serial(async()=>{
    if(stamp(expected)!==stamp(this.current)||expected?.signature!==this.current?.signature){
      const error=Error('Le décor a changé depuis votre saisie. Rechargez le décor reçu avant de le modifier.');error.code='THEME_STALE';throw error;
    }
    const clean=theme(t);await this.images(clean,'theme');
    const next=await this.signed('theme',clean,stamp(this.current));await this.persist(next);
    this.current=next;this.changed();void this.publish();
  });}
  saveTheme(label){return this.serial(async()=>{
    if(this.themes.length>=LIMITS.themes)fail('Bibliothèque pleine : supprimez un thème après export.');
    const next=[...this.themes,{id:crypto.randomUUID(),label:text(label,70),value:this.current?.value||{...DEFAULT_THEME}}];
    await this.persist(this.current,next);this.themes=next;this.changed();
  });}
  deleteTheme(id){return this.serial(async()=>{const next=this.themes.filter(t=>t.id!==id);await this.persist(this.current,next);this.themes=next;this.changed();});}
  cancelReceives(peer){
    for(const item of this.receiving)if(peer===undefined||item.peer===peer){item.cancelled=true;item.source=null;item.resolve(false);}
    // In-flight operations keep their budget until verification has unwound.
  }
  receive(message,peer){
    if(!this.allows(peer))return Promise.resolve(false);
    const full=()=>Promise.reject(Error('File de personnalisation pleine : annonce refusée. Les états sauvegardés seront rééchangés à la reconnexion.'));
    if(this.receiving.size>=LIMITS.receiveCount)return full();
    let source;
    try{source=JSON.stringify(message);if(!plain(message)||new TextEncoder().encode(source).byteLength>LIMITS.wire)fail('Annonce trop volumineuse.');}
    catch(error){return Promise.reject(error);}
    const bytes=source.length*2;
    if(this.receiveBytes+bytes>LIMITS.receiveBytes)return full();
    let resolve,reject;const result=new Promise((yes,no)=>{resolve=yes;reject=no;});
    const item={peer,source,bytes,resolve,cancelled:false};this.receiving.add(item);this.receiveBytes+=bytes;
    void this.serial(async()=>{
      try{if(item.cancelled||!this.allows(peer))return resolve(false);
        const data=JSON.parse(item.source);item.source=null;
        resolve(await this.receiveNow(data,peer,()=>!item.cancelled&&this.allows(peer)));
      }catch(error){reject(error);}finally{item.source=null;this.receiveBytes-=bytes;this.receiving.delete(item);}
    });return result;
  }
  async receiveNow(message,peer,live){
    if(!live())return false;
    exact(message,['v','profile','theme']);if(message.v!==1)fail('Version de personnalisation inconnue.');
    const p=await this.checked(message.profile,'profile');
    if(!live())return false;
    if(p.author!==this.peerKey(peer))fail('Profil non associé au participant authentifié.');
    const incoming=message.theme===null?null:await this.checked(message.theme,'theme');
    if(incoming&&!this.members().includes(incoming.author))fail('Thème signé par une identité non admise.');
    if(!live())return false;
    let next=this.current,themes=[...this.themes],conflict=false;
    this.clock=Math.max(this.clock,p.counter,incoming?.counter||0);
    if(incoming&&(!next||compare(incoming,next)!==0)) {
      if(!next)next=incoming;
      else {
        const winner=compare(incoming,next)>0?incoming:next,loser=winner===next?incoming:next;
        if(winner.parent!==stamp(loser)&&JSON.stringify(winner.value)!==JSON.stringify(loser.value)){
          const id=stamp(loser);
          if(!themes.some(t=>t.id===id)){
            if(themes.length>=LIMITS.themes)fail('Conflit conservé à la source : exportez puis libérez une place pour synchroniser.');
            themes.push({id,label:'Récupéré · '+loser.value.name,value:loser.value});conflict=true;
          }
        }
        next=winner;
      }
    }
    await this.persist(next,themes);
    if(!live())return false;
    this.current=next;this.themes=themes;
    if(!this.remote||this.remote.author!==p.author||compare(p,this.remote)>0)this.remote=p;
    if(conflict)this.notice('Modifications concurrentes : une variante est conservée dans vos thèmes récupérés.');
    this.changed();return true;
  }
  export(){return JSON.stringify({format:'cinesync-personalization',version:1,profile:this.mine.value,
    active:this.current?.value||DEFAULT_THEME,themes:this.themes.map(({label,value})=>({label,value}))},null,2);}
  import(source){return this.serial(async()=>{
    if(typeof source!=='string'||source.length>LIMITS.backup)fail('Sauvegarde trop volumineuse (40 Mo maximum).');
    const data=JSON.parse(source);exact(data,['format','version','profile','active','themes']);
    if(data.format!=='cinesync-personalization'||data.version!==1||!Array.isArray(data.themes)||data.themes.length>LIMITS.themes)fail('Ce fichier n’est pas une sauvegarde de personnalisation v1.');
    const p=profile(data.profile),t=theme(data.active),entries=data.themes.map(e=>{
      exact(e,['label','value']);return {id:crypto.randomUUID(),label:text(e.label,70),value:theme(e.value)};
    });
    await this.images(p,'profile');await this.images(t,'theme');for(const e of entries)await this.images(e.value,'theme');
    // Merge, never silently erase an existing library or the previous active theme.
    const merged=[...this.themes];
    for(const e of [...entries,{id:crypto.randomUUID(),label:'Avant import · '+(this.current?.value||DEFAULT_THEME).name,value:this.current?.value||{...DEFAULT_THEME}}])
      if(!merged.some(x=>JSON.stringify(x.value)===JSON.stringify(e.value)))merged.push(e);
    if(merged.length>LIMITS.themes)fail('Pas assez de place : exportez puis supprimez des thèmes avant l’import.');
    const mine=await this.signed('profile',p),current=await this.signed('theme',t,stamp(this.current));
    await this.persist(current,merged,mine);this.mine=mine;this.current=current;this.themes=merged;
    this.changed();void this.publish();
  });}
}
