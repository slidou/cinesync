import {DEFAULT_THEME,normalizeImage,readable,LIMITS} from './customization.mjs';

export function mountCustomization({get,notice}) {
  const dialog=document.createElement('dialog');dialog.id='customDialog';dialog.setAttribute('aria-labelledby','customTitle');
  dialog.innerHTML=`<div class="customHeader"><div><p class="customEyebrow">VOTRE ESPACE, À DEUX</p><h2 id="customTitle">Personnaliser le salon</h2></div><button class="btn" id="customClose" aria-label="Fermer la personnalisation">Fermer</button></div>
    <p class="customIntro">Un décor pour vos retrouvailles. Toute la place au film dès la lecture.</p>
    <fieldset id="customFields"><legend class="srOnly">Préférences visuelles</legend>
    <section class="customSection"><h3>Mon profil</h3><p>Votre partenaire voit ce profil associé à votre identité authentifiée.</p>
      <div class="customProfile"><span class="av customAvatar" id="customAvatar"></span><label>Pseudonyme<input id="customName" maxlength="20" autocomplete="nickname"></label><label>Couleur<input id="customColor" type="color"></label></div>
      <div class="customActions"><label class="btn">Importer un avatar<input class="srOnly" id="customAvatarFile" type="file" accept="image/png,image/jpeg,image/webp"></label><button class="btn" id="removeAvatar">Retirer l’avatar</button></div>
    </section>
    <section class="customSection"><h3>Ambiance du salon <span class="customTag">Partagée</span></h3>
      <label>Nom du salon<input id="customRoomName" maxlength="40"></label>
      <div class="customGrid"><label>Accent<input id="customAccent" type="color"></label><label>Fond du chat<input id="customChat" type="color"></label></div>
      <div class="customImage" id="backgroundPreview"><span>Arrière-plan facultatif</span></div>
      <div class="customActions"><label class="btn">Importer un fond<input class="srOnly" id="customBackgroundFile" type="file" accept="image/png,image/jpeg,image/webp"></label><button class="btn" id="removeBackground">Retirer le fond</button></div>
      <div class="customGrid"><label>Cadrage<select id="customFit"><option value="cover">Remplir</option><option value="contain">Image entière</option></select></label><label>Position<select id="customPosition"><option value="center">Centrée</option><option value="top">En haut</option><option value="bottom">En bas</option><option value="left">À gauche</option><option value="right">À droite</option></select></label></div>
      <div class="customImage customBannerPreview" id="bannerPreview"><span>Bannière facultative · au repos uniquement</span></div>
      <div class="customActions"><label class="btn">Importer une bannière<input class="srOnly" id="customBannerFile" type="file" accept="image/png,image/jpeg,image/webp"></label><button class="btn" id="removeBanner">Retirer la bannière</button></div>
      <label>Position de la bannière<select id="customBannerPosition"><option value="center">Centrée</option><option value="top">En haut</option><option value="bottom">En bas</option></select></label>
      <p>PNG, JPEG ou WebP · 12 Mo maximum à l’import. Les images sont réduites automatiquement. Le décor disparaît pendant la vidéo.</p>
    </section>
    <section class="customSection"><h3>Mes thèmes</h3><p>Bibliothèque privée à ce navigateur. Appliquer un thème le partage avec votre partenaire.</p>
      <div class="customActions"><input id="customThemeLabel" aria-label="Nom du thème à enregistrer" maxlength="70" placeholder="Ex. Soirée au chalet"><button class="btn" id="customSaveTheme">Enregistrer</button></div>
      <div id="customThemes"></div><button class="btn" id="customReset">Revenir au décor par défaut</button>
    </section>
    <section class="customSection"><h3>Emporter ma personnalisation</h3><p>Ces sauvegardes contiennent vos images et préférences, aucune clé d’identité et aucun message. Importer applique le décor au salon actuel et conserve vos thèmes existants.</p>
      <div class="customActions"><button class="btn" id="customExport">Exporter</button><label class="btn">Importer<input class="srOnly" id="customImport" type="file" accept=".json,application/json"></label></div>
    </section></fieldset><p id="customStatus" role="status" aria-live="polite">Enregistrement automatique dans ce navigateur.</p>`;
  document.body.append(dialog);
  const $=s=>dialog.querySelector(s),fields=$('#customFields'),status=$('#customStatus');
  const profileFields={customName:'name',customColor:'color'},themeFields={customRoomName:'name',customAccent:'accent',customChat:'chat',customFit:'fit',customPosition:'position',customBannerPosition:'bannerPosition'};
  const dirty=new Set();let themeBase=null,pending=null,work=Promise.resolve();
  const reload=document.createElement('button');reload.className='btn';reload.textContent='Recharger le décor reçu';reload.hidden=true;dialog.append(reload);
  reload.onclick=()=>{for(const id of Object.keys(themeFields))dirty.delete(id);themeBase=active().current;reload.hidden=true;render();status.textContent=dirty.size?'Modifications non enregistrées.':'Décor reçu chargé.';};
  const active=()=>get();
  function task(fn){
    fields.disabled=true;status.textContent='Enregistrement…';
    work=work.then(async()=>{if(!active())throw Error('Ouvrez d’abord un salon.');await fn();status.textContent=dirty.size?'Modifications non enregistrées : rechargez le décor reçu pour résoudre la révision obsolète.':'Enregistré sur ce navigateur · synchronisé lorsque votre partenaire est connecté.';})
      .catch(e=>{status.textContent='Modifications non enregistrées : '+e.message;reload.hidden=e.code!=='THEME_STALE';notice(e.message);}).finally(()=>{fields.disabled=false;render();});
    return work;
  }
  function readTheme(){return {...(active().current?.value||DEFAULT_THEME),name:$('#customRoomName').value.trim()||'Salon privé',
    accent:$('#customAccent').value,chat:$('#customChat').value,fit:$('#customFit').value,position:$('#customPosition').value,bannerPosition:$('#customBannerPosition').value};}
  function flush(){if(pending){const fn=pending;pending=null;clearTimeout(timer);return task(fn);}return work;}
  let timer;
  function autosave(id){if(Object.hasOwn(themeFields,id)&&!Object.keys(themeFields).some(key=>dirty.has(key)))themeBase=active().current;dirty.add(id);pending=saveFields;clearTimeout(timer);timer=setTimeout(flush,600);status.textContent='Modifications non enregistrées…';}
  async function saveFields(){
    const c=active(),profileIds=Object.keys(profileFields).filter(id=>dirty.has(id)),themeIds=Object.keys(themeFields).filter(id=>dirty.has(id));
    if(profileIds.length){const p={...c.mine.value};for(const id of profileIds)p[profileFields[id]]=$('#'+id).value.trim()||(id==='customName'?'Invité':'');await c.updateProfile(p);for(const id of profileIds)dirty.delete(id);}
    if(themeIds.length){const t={...(c.current?.value||DEFAULT_THEME)},draft=readTheme();for(const id of themeIds)t[themeFields[id]]=draft[themeFields[id]];await c.updateTheme(t,themeBase);for(const id of themeIds)dirty.delete(id);reload.hidden=true;}
  }
  for(const id of ['customName','customColor'])$('#'+id).addEventListener('input',()=>autosave(id));
  for(const id of ['customRoomName','customAccent','customChat','customFit','customPosition','customBannerPosition'])
    $('#'+id).addEventListener('input',()=>autosave(id));
  for(const [id,kind,prop] of [['customAvatarFile','avatar','avatar'],['customBackgroundFile','background','background'],['customBannerFile','banner','banner']]){
    $('#'+id).addEventListener('change',async()=>{
      const file=$('#'+id).files[0];$('#'+id).value='';if(!file)return;await flush();
      task(async()=>{const image=await normalizeImage(file,kind);if(kind==='avatar')await active().updateProfile({...active().mine.value,avatar:image});else await active().updateTheme({...active().current?.value||DEFAULT_THEME,[prop]:image});});
    });
  }
  for(const [id,kind]of [['removeAvatar','avatar'],['removeBackground','background'],['removeBanner','banner']])$('#'+id).onclick=async()=>{
    await flush();task(()=>kind==='avatar'?active().updateProfile({...active().mine.value,avatar:null}):active().updateTheme({...active().current?.value||DEFAULT_THEME,[kind]:null}));
  };
  $('#customClose').onclick=async()=>{await flush();dialog.close();};
  dialog.addEventListener('cancel',e=>{e.preventDefault();flush().then(()=>dialog.close());});
  $('#customSaveTheme').onclick=async()=>{const label=$('#customThemeLabel').value.trim()||active().current?.value.name||'Mon ambiance';await flush();task(()=>active().saveTheme(label));};
  $('#customReset').onclick=async()=>{await flush();task(()=>active().updateTheme({...DEFAULT_THEME}));};
  $('#customExport').onclick=async()=>{await flush();task(async()=>{
    const url=URL.createObjectURL(new Blob([active().export()],{type:'application/json'})),a=document.createElement('a');
    a.href=url;a.download='cinesync-personnalisation.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  });};
  $('#customImport').onchange=async()=>{
    const file=$('#customImport').files[0];$('#customImport').value='';if(!file)return;await flush();
    task(async()=>{if(file.size>LIMITS.backup)throw Error('Sauvegarde trop volumineuse (40 Mo maximum).');await active().import(await file.text());});
  };
  function render(){
    const c=active();if(!c?.mine)return;
    const p=c.mine.value,t=c.current?.value||DEFAULT_THEME;
    for(const [id,value]of Object.entries({customName:p.name,customColor:p.color,customRoomName:t.name,customAccent:t.accent,customChat:t.chat,customFit:t.fit,customPosition:t.position,customBannerPosition:t.bannerPosition}))if(!dirty.has(id))$('#'+id).value=value;
    paintAvatar($('#customAvatar'),p);
    for(const [id,image]of [['backgroundPreview',t.background],['bannerPreview',t.banner]]){
      const el=$('#'+id);el.style.backgroundImage=image?`url("${image}")`:'';el.classList.toggle('has-image',!!image);
    }
    $('#backgroundPreview').style.backgroundPosition=t.position;$('#backgroundPreview').style.backgroundSize=t.fit;$('#bannerPreview').style.backgroundPosition=t.bannerPosition;
    $('#customThemes').replaceChildren();
    for(const item of c.themes){
      const row=document.createElement('div');row.className='customThemeRow';
      const button=document.createElement('button');button.className='btn';button.textContent=item.label;button.onclick=async()=>{await flush();task(()=>c.updateTheme(item.value));};
      const remove=document.createElement('button');remove.className='btn';remove.textContent='Supprimer';remove.setAttribute('aria-label','Supprimer '+item.label);remove.onclick=async()=>{await flush();task(()=>c.deleteTheme(item.id));};
      row.append(button,remove);$('#customThemes').append(row);
    }
  }
  return {render,open(){if(!active()?.mine){notice('Personnalisation indisponible : vérifiez le stockage du navigateur.');return;}render();dialog.showModal();dialog.scrollTop=0;}};
}
export function paintAvatar(el,p){
  el.replaceChildren();el.style.backgroundColor=p.color;el.style.color=readable(p.color);
  if(p.avatar){const img=document.createElement('img');img.src=p.avatar;img.alt='';el.append(img);}
  else el.textContent=p.name.trim().slice(0,1).toUpperCase();
}
