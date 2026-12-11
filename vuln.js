/* ============================================================================
   CARTES DE VULNERABILITE (these) — module interactif de la carte
   ----------------------------------------------------------------------------
   Reprend les cartes realisees dans QGIS :
   - Figure 1 : niveau de vulnerabilite sociodemographique global
       * lissage par noyau quartique (rayon 500 m, pixels de 50 m), 5 classes a
         intervalles egaux  -> image assets/vuln_kernel_global.png
       * ou carreaux de 500 m (indice moyen du carreau)
   - Figures 2 a 8 : score de chaque indicateur en trames colorees, 4 classes
       autour de la moyenne (moyenne +/- 1 ecart-type) : traits continus bleus
       sous la moyenne, tiretes prune/violets au-dessus.
   Les geometries sont chargees a la demande (data/vulnerabilite.js, ~2,7 Mo)
   la premiere fois qu'une couche est activee.
   ============================================================================ */
(function(){
  'use strict';
  // Styles des 4 classes de trame (memes couleurs que les cartes QGIS)
  const TRAME=[
    {c:'#4a90c8',w:1.4,s:9,  dash:false, lab:'Nettement inférieur à la moyenne'},
    {c:'#0b3c8c',w:2.1,s:5.5,dash:false, lab:'Inférieur à la moyenne'},
    {c:'#a0288c',w:2.1,s:7.5,dash:true,  lab:'Supérieur à la moyenne'},
    {c:'#4b0a5c',w:2.8,s:4.8,dash:true,  lab:'Nettement supérieur à la moyenne'}
  ];
  const ZNH_COL='#e8e8e8';
  const S={ global:'none', ind:-1, opacity:0.85, trameOp:0.7, znh:true, communes:true, points:true };
  let V=null, loading=null, panes=false, svgR=null, defsDone=false;
  let kernelLayer=null, gridLayer=null, trameLayer=null, znhLayer=null, communesLayer=null, legendCtl=null, panelCtl=null;

  const fmt=(v,d)=>(v==null||isNaN(v))?'—':Number(v).toFixed(d==null?3:d).replace('.',',');
  const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

  // ---------- chargement paresseux des donnees ----------
  function loadData(){
    if(V) return Promise.resolve(V);
    if(loading) return loading;
    setInfo('Chargement des couches de vulnérabilité…');
    loading=new Promise((res,rej)=>{
      const s=document.createElement('script'); s.src='data/vulnerabilite.js?v=20261211g';
      s.onload=()=>{ V=window.VULN; decodeAll(); setInfo(''); res(V); };
      s.onerror=()=>{ loading=null; setInfo('⚠ Impossible de charger data/vulnerabilite.js'); rej(); };
      document.body.appendChild(s);
    });
    return loading;
  }
  function setInfo(t){ const el=document.getElementById('vulnInfo'); if(el) el.innerHTML=t; }

  // ---------- decodage des geometries (UTM 30N en metres, deltas entiers) -> lat/lng ----------
  function utm2ll(x,y){ // inverse de la projection UTM zone 30N (WGS 84)
    const a=6378137,f=1/298.257223563,k0=0.9996,e2=f*(2-f),ep2=e2/(1-e2),lon0=-3*Math.PI/180;
    x-=500000; const M=y/k0, mu=M/(a*(1-e2/4-3*e2*e2/64-5*e2*e2*e2/256)), e1=(1-Math.sqrt(1-e2))/(1+Math.sqrt(1-e2));
    const p1=mu+(3*e1/2-27*e1**3/32)*Math.sin(2*mu)+(21*e1*e1/16-55*e1**4/32)*Math.sin(4*mu)+(151*e1**3/96)*Math.sin(6*mu)+(1097*e1**4/512)*Math.sin(8*mu);
    const C1=ep2*Math.cos(p1)**2, T1=Math.tan(p1)**2, N1=a/Math.sqrt(1-e2*Math.sin(p1)**2), R1=a*(1-e2)/(1-e2*Math.sin(p1)**2)**1.5, D=x/(N1*k0);
    const lat=p1-(N1*Math.tan(p1)/R1)*(D*D/2-(5+3*T1+10*C1-4*C1*C1-9*ep2)*D**4/24+(61+90*T1+298*C1+45*T1*T1-252*ep2-3*C1*C1)*D**6/720);
    const lon=lon0+(D-(1+2*T1+C1)*D**3/6+(5-2*C1+28*T1-3*C1*C1+8*ep2+24*T1*T1)*D**5/120)/Math.cos(p1);
    return [lat*180/Math.PI, lon*180/Math.PI];
  }
  function decRing(e){ const out=[]; let x=V.utm.ox,y=V.utm.oy; for(let i=0;i<e.length;i+=2){ x+=e[i]; y+=e[i+1]; out.push(utm2ll(x,y)); } return out; }
  function decPolys(ps){ return ps.map(p=>p.map(decRing)); }
  function decodeAll(){
    V.ind.forEach(ind=>ind.trame.forEach(f=>{ if(!f.g){ f.g=decPolys(f.e); delete f.e; } }));
    V.znh=V.znh.map(z=>Array.isArray(z[0][0])&&typeof z[0][0][0]==='number'&&z[0][0].length>2?decPolys(z):z);
    V.communes.forEach(c=>{ if(!c.g){ c.g=decPolys(c.e); delete c.e; } });
  }

  // ---------- panes (ordre d'empilement) ----------
  function ensurePanes(){
    if(panes) return; panes=true;
    const mk=(n,z)=>{ map.createPane(n); map.getPane(n).style.zIndex=z; };
    mk('vulnColor',330); mk('vulnZnh',340); mk('vulnTrame',360); mk('vulnCommunes',370);
    map.getPane('vulnZnh').style.pointerEvents='none';
    map.getPane('vulnTrame').style.pointerEvents='none';
    map.getPane('vulnCommunes').style.pointerEvents='none';
    svgR=L.svg({pane:'vulnTrame',padding:0.5});
  }
  // motifs SVG (hachures a 45 degres, avec lisere blanc) injectes dans le renderer des trames
  function patternDefs(prefix){
    return TRAME.map((t,i)=>{
      const h=t.dash?8:t.s, x=t.s/2;
      const da=t.dash?' stroke-dasharray="5 3"':'';
      return `<pattern id="${prefix}${i}" patternUnits="userSpaceOnUse" width="${t.s}" height="${h}" patternTransform="rotate(45)">`
        +`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#fff" stroke-opacity=".85" stroke-width="${t.w+1.6}"${da}/>`
        +`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="${t.c}" stroke-width="${t.w}"${da}/></pattern>`;
    }).join('');
  }
  function ensureDefs(){
    if(defsDone||!svgR||!svgR._container) return;
    const ns='http://www.w3.org/2000/svg';
    const defs=document.createElementNS(ns,'defs'); defs.innerHTML=patternDefs('vtp');
    svgR._container.insertBefore(defs,svgR._container.firstChild); defsDone=true;
  }
  // pastille de legende : petit SVG autonome avec le meme motif
  function trameSwatch(i){
    return `<svg width="26" height="16" style="flex:none;border:1px solid rgba(0,0,0,.25);border-radius:3px;background:#fff">`
      +`<defs>${patternDefs('vtl'+i+'_')}</defs>`
      +`<rect width="26" height="16" fill="url(#vtl${i}_${i})"/></svg>`;
  }

  // ---------- couches ----------
  function classIdx(v){ const b=V.breaks; v=Math.round(v*1e6)/1e6; for(let i=0;i<b.length;i++) if(v<=b[i]) return i; return 4; }
  function indClass(ind,v){ if(v==null) return null; const b=ind.b; return v<=b[0]?0:v<=b[1]?1:v<=b[2]?2:3; }

  function buildKernel(){
    if(kernelLayer) return;
    kernelLayer=L.imageOverlay(V.kernel.url,V.kernel.bounds,{pane:'vulnColor',opacity:S.opacity,className:'vuln-pixel',interactive:false});
  }
  function buildGrid(){
    if(gridLayer) return;
    gridLayer=L.layerGroup();
    V.grid.forEach(cell=>{
      const col=cell.c!=null?V.classes[cell.c].col:'#ccc';
      const p=L.polygon(cell.g,{pane:'vulnColor',color:'#555',weight:.6,fillColor:col,fillOpacity:S.opacity,opacity:.8});
      p.on('mouseover',function(){ this.setStyle({weight:2.2,color:'#111'}); this.bringToFront(); });
      p.on('mouseout',function(){ this.setStyle({weight:.6,color:'#555'}); });
      p.on('click',e=>{ L.DomEvent.stopPropagation(e); openInfo(e.latlng,cell); });
      gridLayer.addLayer(p);
    });
  }
  function buildZnh(){
    if(znhLayer) return;
    znhLayer=L.layerGroup(V.znh.map(g=>L.polygon(g,{pane:'vulnZnh',stroke:true,color:'#bdbdbd',weight:.6,fillColor:ZNH_COL,fillOpacity:.95,interactive:false})));
  }
  function buildCommunes(){
    if(communesLayer) return;
    communesLayer=L.layerGroup();
    V.communes.forEach(c=>{
      const p=L.polygon(c.g,{pane:'vulnCommunes',color:'#7a7a7a',weight:1,fill:false,interactive:false});
      communesLayer.addLayer(p);
      if(c.nom==='Songon'||c.nom==='Attécoubé'||c.nom==='Abobo'||c.nom==='Adjamé'||c.nom==='Anyama'){
        // etiquette placee dans la commune voisine, du cote de Yopougon
        const pos={Songon:[5.355,-4.152],'Attécoubé':[5.365,-4.035],Abobo:[5.415,-4.02],'Adjamé':[5.36,-4.022],Anyama:[5.43,-4.06]}[c.nom];
        communesLayer.addLayer(L.marker(pos,{pane:'vulnCommunes',interactive:false,icon:L.divIcon({className:'vuln-commune-lbl',html:esc(c.nom),iconSize:[90,16],iconAnchor:[45,8]})}));
      }
    });
  }
  function buildTrame(i){
    if(trameLayer){ map.removeLayer(trameLayer); trameLayer=null; }
    if(i<0) return;
    const ind=V.ind[i];
    trameLayer=L.layerGroup();
    ind.trame.forEach(f=>{
      const k=f.cl-1;
      trameLayer.addLayer(L.polygon(f.g,{pane:'vulnTrame',renderer:svgR,stroke:false,fillColor:`url(#vtp${k})`,fillOpacity:1,interactive:false}));
    });
  }

  // opacite des trames : appliquee a tout le calque des hachures (traits + lisere blanc)
  function applyTrameOp(){ const p=map.getPane('vulnTrame'); if(p) p.style.opacity=S.trameOp; }
  // ---------- rafraichissement general ----------
  function refresh(){
    if(!V) return;
    ensurePanes();
    const on=(lay,cond)=>{ if(!lay) return; if(cond){ if(!map.hasLayer(lay)) lay.addTo(map); } else if(map.hasLayer(lay)) map.removeLayer(lay); };
    if(S.global==='kernel') buildKernel();
    if(S.global==='grid') buildGrid();
    on(kernelLayer,S.global==='kernel'); on(gridLayer,S.global==='grid');
    if(kernelLayer) kernelLayer.setOpacity(S.opacity);
    if(gridLayer) gridLayer.eachLayer(l=>l.setStyle({fillOpacity:S.opacity}));
    const any=S.global!=='none'||S.ind>=0;
    buildZnh(); on(znhLayer,any&&S.znh);
    buildCommunes(); on(communesLayer,any&&S.communes);
    buildTrame(S.ind); if(trameLayer){ trameLayer.addTo(map); ensureDefs(); }
    applyTrameOp();
    document.documentElement.classList.toggle('vuln-hide-enq',!S.points);
    renderLegend(); renderSummary();
  }

  // ---------- fenetre d'information au clic ----------
  function cellAt(latlng){
    const x=latlng.lng,y=latlng.lat;
    return V.grid.find(c=>c.g.some(poly=>inPoly(x,y,poly)));
  }
  function inRing(x,y,r){ let ins=false; for(let i=0,j=r.length-1;i<r.length;j=i++){ const yi=r[i][0],xi=r[i][1],yj=r[j][0],xj=r[j][1];
      if(((yi>y)!==(yj>y)) && (x<(xj-xi)*(y-yi)/(yj-yi)+xi)) ins=!ins; } return ins; }
  function inPoly(x,y,poly){ if(!inRing(x,y,poly[0])) return false; for(let k=1;k<poly.length;k++) if(inRing(x,y,poly[k])) return false; return true; }
  function ll2utm(lat,lon){ // projection UTM zone 30N (WGS 84)
    const a=6378137,f=1/298.257223563,k0=0.9996,e2=f*(2-f),ep2=e2/(1-e2),lon0=-3*Math.PI/180;
    const la=lat*Math.PI/180, lo=lon*Math.PI/180, N=a/Math.sqrt(1-e2*Math.sin(la)**2), T=Math.tan(la)**2, C=ep2*Math.cos(la)**2, A=Math.cos(la)*(lo-lon0);
    const M=a*((1-e2/4-3*e2*e2/64-5*e2**3/256)*la-(3*e2/8+3*e2*e2/32+45*e2**3/1024)*Math.sin(2*la)+(15*e2*e2/256+45*e2**3/1024)*Math.sin(4*la)-(35*e2**3/3072)*Math.sin(6*la));
    return [k0*N*(A+(1-T+C)*A**3/6+(5-18*T+T*T+72*C-58*ep2)*A**5/120)+500000,
            k0*(M+N*Math.tan(la)*(A*A/2+(5-T+9*C-4*C*C)*A**4/24+(61-58*T+T*T+600*C-330*ep2)*A**6/720))];
  }
  // niveau lisse (raster de 50 m) au point clique, lu dans la grille de classes de vulnerabilite.js
  function kernelClassAt(latlng){
    const G=V.kernel.grid; if(!G) return null;
    const [x,y]=ll2utm(latlng.lat,latlng.lng), c=Math.floor((x-G.x0)/G.ps), r=Math.floor((G.y0-y)/G.ps);
    if(c<0||c>=G.w||r<0||r>=G.h) return null;
    const k=+G.c[r*G.w+c]; return k>4?null:k;
  }
  function trameClassAt(latlng){
    if(S.ind<0) return null; const x=latlng.lng,y=latlng.lat;
    const f=V.ind[S.ind].trame.find(f=>f.g.some(poly=>inPoly(x,y,poly))); return f?f.cl-1:null;
  }
  function openInfo(latlng,cell){
    cell=cell||cellAt(latlng);
    let h='<div class="pop vuln-pop">';
    if(S.global==='kernel'){ const k=kernelClassAt(latlng);
      h+=`<div class="vp-h">Niveau lissé à cet endroit</div>`+(k!=null?`<div class="vp-lvl"><i style="background:${V.classes[k].col}"></i><b>${V.classes[k].lab}</b> <span>(${V.classes[k].rng})</span></div>`:'<div class="vp-lvl muted">Zone non habitée / hors zone</div>'); }
    if(S.ind>=0){ const t=trameClassAt(latlng), ind=V.ind[S.ind];
      h+=`<div class="vp-h">${esc(ind.lab)} (trame)</div>`+(t!=null?`<div class="vp-lvl">${trameSwatch(t)} ${TRAME[t].lab} <span>(${trameRange(ind,t)})</span></div>`:'<div class="vp-lvl muted">—</div>'); }
    if(cell){
      h+=`<div class="vp-h">Carreau ${esc(cell.code)} · ${cell.n} personne${cell.n>1?'s':''} enquêtée${cell.n>1?'s':''}</div>`
        +`<div class="vp-lvl"><i style="background:${V.classes[cell.c].col}"></i>Indice moyen <b>${fmt(cell.v,3)}</b> — ${V.classes[cell.c].lab}</div>`
        +'<table class="vp-t">'+V.ind.map((ind,i)=>{ const v=cell.s[i], k=indClass(ind,v), sel=i===S.ind?' class="sel"':'';
          return `<tr${sel}><td>${esc(ind.lab)}</td><td class="n">${fmt(v,2)}</td><td>${k!=null?trameSwatch(k):''}</td></tr>`; }).join('')+'</table>'
        +'<div class="muted vp-note">Scores de 0 (aucune vulnérabilité) à 1 (vulnérabilité maximale), moyenne des personnes du carreau.</div>';
    } else if(S.global!=='kernel'&&S.ind<0) return;
    else h+='<div class="muted vp-note">Hors des carreaux enquêtés (zone non habitée ou hors grille).</div>';
    h+='</div>';
    L.popup({maxWidth:330,className:'vuln-popup',autoPanPaddingTopLeft:L.point(document.querySelector('.vuln-ctl.collapsed')?20:290,20),autoPanPaddingBottomRight:L.point(20,20)}).setLatLng(latlng).setContent(h).openOn(map);
  }
  function trameRange(ind,k){ const b=ind.b.map(v=>fmt(v,3)); return ['≤ '+b[0],b[0]+' – '+b[1],b[1]+' – '+b[2],'> '+b[2]][k]; }

  // ---------- legende ----------
  function renderLegend(){
    const any=S.global!=='none'||S.ind>=0;
    const box=document.getElementById('vulnLegendBody'), wrap=document.getElementById('vulnLegend');
    if(!wrap) return; wrap.style.display=any?'':'none'; if(!any) return;
    let h='';
    if(S.global!=='none'){
      h+=`<div class="vl-t">Niveau de vulnérabilité global<br><span>${S.global==='kernel'?'indice lissé par noyau (rayon 500 m)':'indice moyen par carreau de 500 m'}</span></div>`;
      const cnt=[0,0,0,0,0]; V.grid.forEach(c=>{ if(c.c!=null) cnt[c.c]++; });
      h+=V.classes.map((c,i)=>`<div class="li"><span class="sw" style="background:${c.col}"></span><span style="flex:1">${c.lab} (${c.rng})</span><span class="cnt">${S.global==='kernel'?V.kernel.ha[i].toLocaleString('fr-FR')+' ha':cnt[i]+' carr.'}</span></div>`).join('');
    }
    if(S.ind>=0){ const ind=V.ind[S.ind];
      h+=`<div class="vl-t">Score de l’indicateur : ${esc(ind.lab.toLowerCase())}<br><span>moyenne = ${fmt(ind.m)} ; écart-type = ${fmt(ind.sd)}</span></div>`;
      h+=TRAME.map((t,k)=>`<div class="li">${trameSwatch(k)}<span style="flex:1">${t.lab} (${trameRange(ind,k)})</span></div>`).join('');
    }
    if(S.znh) h+=`<div class="li" style="margin-top:4px"><span class="sw" style="background:${ZNH_COL}"></span><span>Zone non habitée (zone industrielle, forêt)</span></div>`;
    h+='<div class="vl-src">Source : nos enquêtes, 2025 · Réalisation : BAKELE Jean Jacques</div>';
    box.innerHTML=h;
  }
  function renderSummary(){
    const el=document.getElementById('vulnSummary'); if(!el||!V) return;
    let h='';
    if(S.ind>=0){ const ind=V.ind[S.ind]; h+=`Figure ${ind.fig} de la thèse : la couleur montre le niveau global, la trame le score « ${esc(ind.lab.toLowerCase())} ».`; }
    else if(S.global!=='none') h+='Figure 1 de la thèse. Cliquez sur la carte pour lire le niveau et les scores du carreau.';
    el.innerHTML=h;
  }

  // ---------- panneau de commande (sur la carte) ----------
  function buildPanel(){
    panelCtl=L.control({position:'topleft'});
    panelCtl.onAdd=function(){
      const d=L.DomUtil.create('div','vuln-ctl collapsed');
      d.innerHTML=`<button type="button" class="vuln-btn" id="vulnBtn" title="Cartes de vulnérabilité (thèse)">
          <svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 4l6-2 6 2 6-2v18l-6 2-6-2-6 2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 2v18M15 4v18" stroke="currentColor" stroke-width="2"/></svg>
          <span>Vulnérabilité</span></button>
        <div class="vuln-body">
          <div class="vuln-hd">Cartes de vulnérabilité <span class="vuln-x" id="vulnClose" title="Réduire">✕</span></div>
          <label class="lbl">Niveau de vulnérabilité global</label>
          <select class="sel" id="vulnGlobal">
            <option value="none">— Aucun —</option>
            <option value="kernel">Lissage par noyau (Figure 1)</option>
            <option value="grid">Carreaux de 500 m</option>
          </select>
          <label class="lbl">Indicateur en trames</label>
          <select class="sel" id="vulnInd"><option value="-1">— Aucun —</option></select>
          <label class="lbl">Opacité des couleurs (<span id="vulnOpVal">85</span> %)</label>
          <input type="range" id="vulnOp" min="20" max="100" value="85">
          <label class="lbl">Opacité des trames (<span id="vulnTrOpVal">70</span> %)</label>
          <input type="range" id="vulnTrOp" min="10" max="100" value="70">
          <div class="switch"><input type="checkbox" id="vulnZnh" checked><label for="vulnZnh">Zones non habitées</label></div>
          <div class="switch"><input type="checkbox" id="vulnCom" checked><label for="vulnCom">Limites des communes voisines</label></div>
          <div class="switch"><input type="checkbox" id="vulnPts" checked><label for="vulnPts">Points des enquêtés</label></div>
          <div class="switch"><input type="checkbox" id="vulnCtr" checked><label for="vulnCtr">Centres de santé</label></div>
          <div class="vuln-quick"><button type="button" data-q="fig1">Figure 1</button><button type="button" data-q="clear">Effacer</button></div>
          <div id="vulnSummary" class="note"></div>
          <div id="vulnInfo" class="note" style="color:var(--brand)"></div>
        </div>`;
      L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d);
      return d;
    };
    panelCtl.addTo(map);
    const $=id=>document.getElementById(id), ctl=document.querySelector('.vuln-ctl');
    const IND_LAB=['Type de logement','Peuplement du logement','Dépenses mensuelles','Assainissement (eaux usées)','Statut d’occupation du logement','Cadre d’exercice de l’activité','Niveau d’instruction'];
    IND_LAB.forEach((l,i)=>{ const o=document.createElement('option'); o.value=i; o.textContent=`Figure ${i+2} — ${l}`; $('vulnInd').appendChild(o); });
    $('vulnBtn').onclick=()=>ctl.classList.toggle('collapsed');
    $('vulnClose').onclick=()=>ctl.classList.add('collapsed');
    const go=()=>loadData().then(refresh);
    $('vulnGlobal').onchange=e=>{ S.global=e.target.value; go(); };
    $('vulnInd').onchange=e=>{ S.ind=+e.target.value; if(S.ind>=0&&S.global==='none'){ S.global='kernel'; $('vulnGlobal').value='kernel'; } go(); };
    $('vulnOp').oninput=e=>{ S.opacity=e.target.value/100; $('vulnOpVal').textContent=e.target.value; if(V) refresh(); };
    $('vulnTrOp').oninput=e=>{ S.trameOp=e.target.value/100; $('vulnTrOpVal').textContent=e.target.value; applyTrameOp(); };
    $('vulnZnh').onchange=e=>{ S.znh=e.target.checked; if(V) refresh(); };
    $('vulnCom').onchange=e=>{ S.communes=e.target.checked; if(V) refresh(); };
    // centres de sante : meme etat que la case "Centres de sante (108)" des options de la carte
    const setCentres=on=>{ const c=$('centresToggle'); $('vulnCtr').checked=on; if(c&&c.checked!==on){ c.checked=on; c.dispatchEvent(new Event('change')); } };
    $('vulnCtr').onchange=e=>setCentres(e.target.checked);
    $('vulnPts').onchange=e=>{ S.points=e.target.checked; document.documentElement.classList.toggle('vuln-hide-enq',!S.points); };
    ctl.querySelectorAll('.vuln-quick button').forEach(b=>b.onclick=()=>{
      if(b.dataset.q==='fig1'){ S.global='kernel'; S.ind=-1; S.points=false; setCentres(false); }
      else { S.global='none'; S.ind=-1; S.points=true; setCentres(true); }
      $('vulnGlobal').value=S.global; $('vulnInd').value=S.ind; $('vulnPts').checked=S.points;
      if(S.global!=='none') go(); else { if(V) refresh(); document.documentElement.classList.toggle('vuln-hide-enq',false); map.closePopup(); }
    });
    // legende flottante dediee
    legendCtl=L.control({position:'bottomright'});
    legendCtl.onAdd=function(){ const d=L.DomUtil.create('div','legendbox vuln-legend'); d.id='vulnLegend'; d.style.display='none';
      d.innerHTML='<div class="lgh"><b>Vulnérabilité</b><span id="vulnLegToggle" title="Réduire / agrandir">–</span></div><div class="lgbody" id="vulnLegendBody"></div>';
      L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d); return d; };
    legendCtl.addTo(map);
    $('vulnLegToggle').onclick=()=>{ const w=$('vulnLegend'); w.classList.toggle('collapsed'); $('vulnLegToggle').textContent=w.classList.contains('collapsed')?'+':'–'; };
    // clic sur la carte : fiche du lieu
    map.on('click',e=>{ if(!V||(typeof measureOn!=='undefined'&&measureOn)||(typeof isoMode!=='undefined'&&isoMode)) return;
      if(S.global==='none'&&S.ind<0) return; openInfo(e.latlng); });
  }

  // ---------- styles du module ----------
  function addCss(){
    const css=`
.vuln-ctl{background:var(--panel,#fff);color:var(--ink,#222);border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);font-size:12px;max-width:270px}
.vuln-ctl .vuln-btn{display:flex;align-items:center;gap:6px;border:0;background:linear-gradient(135deg,#d7191c,#fdae61 55%,#1a9641);color:#fff;font-weight:700;padding:7px 11px;border-radius:10px;cursor:pointer;font-size:12.5px;text-shadow:0 1px 2px rgba(0,0,0,.35)}
.vuln-ctl:not(.collapsed) .vuln-btn{display:none}
.vuln-ctl.collapsed .vuln-body{display:none}
.vuln-body{padding:9px 11px 8px;width:250px;max-height:calc(100vh - 220px);overflow:auto}
.vuln-hd{font-weight:800;font-size:13px;display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
.vuln-x{cursor:pointer;color:var(--muted,#777);font-weight:700;padding:0 2px}
.vuln-body .lbl{display:block;margin:7px 0 3px;font-size:11.5px;color:var(--muted,#666);font-weight:600}
.vuln-body .sel{width:100%;font-size:12px}
.vuln-body input[type=range]{width:100%}
.vuln-body .switch{margin:4px 0;font-size:12px}
.vuln-quick{display:flex;gap:6px;margin:6px 0}
.vuln-quick button{flex:1;border:1px solid var(--line,#ddd);background:var(--panel,#fff);color:var(--ink,#222);border-radius:7px;padding:4px 6px;cursor:pointer;font-size:11.5px;font-weight:600}
.vuln-quick button:hover{border-color:#d7191c}
.vuln-legend{max-width:300px}
.vuln-legend .lgbody{max-height:340px}
.vuln-legend .vl-t{font-weight:700;font-size:11.8px;margin:2px 0 4px;line-height:1.3}
.vuln-legend .vl-t span{font-weight:400;color:var(--muted,#666);font-size:11px}
.vuln-legend .li{gap:7px}
.vuln-legend .vl-src{margin-top:6px;font-size:10px;color:var(--muted,#777)}
.vuln-pixel{image-rendering:pixelated;image-rendering:crisp-edges}
.vuln-commune-lbl{font:italic 600 11px/16px 'Segoe UI',Arial,sans-serif;color:#555;text-align:center;text-shadow:0 0 3px #fff,0 0 3px #fff}
.vuln-hide-enq .leaflet-enqGlow-pane,.vuln-hide-enq .marker-cluster,.vuln-hide-enq .legendbox:not(.vuln-legend){display:none!important}
.vuln-pop .vp-h{font-weight:700;margin:6px 0 2px;font-size:12px}
.vuln-pop .vp-h:first-child{margin-top:0}
.vuln-pop .vp-lvl{display:flex;align-items:center;gap:6px;font-size:12px}
.vuln-pop .vp-lvl i{width:13px;height:13px;border-radius:3px;border:1px solid rgba(0,0,0,.2);display:inline-block;flex:none}
.vuln-pop .vp-lvl span{opacity:.7;font-size:11px}
.vuln-pop .vp-t{border-collapse:collapse;margin-top:4px;font-size:11.5px;width:100%}
.vuln-pop .vp-t td{padding:2px 4px;border-bottom:1px solid rgba(128,128,128,.25);vertical-align:middle}
.vuln-pop .vp-t td.n{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.vuln-pop .vp-t tr.sel td{background:rgba(160,40,140,.22);font-weight:700}
.vuln-pop .vp-note{font-size:10.5px;margin-top:4px}
`;
    const st=document.createElement('style'); st.textContent=css; document.head.appendChild(st);
  }

  // ---------- demarrage : attendre que la carte de app.js existe ----------
  function start(){
    if(typeof map==='undefined'||!map||!map.getPane){ return setTimeout(start,300); }
    addCss(); buildPanel();
    // lien direct : plateforme.html#vulnerabilite (ou ?vuln=fig1, ?vuln=2..8)
    const q=new URLSearchParams(location.search).get('vuln')||(location.hash==='#vulnerabilite'?'fig1':null);
    if(q){ document.querySelector('.vuln-ctl').classList.remove('collapsed');
      const n=parseInt(q,10); S.global='kernel'; S.ind=(n>=2&&n<=8)?n-2:-1; S.points=false;
      document.getElementById('vulnGlobal').value='kernel'; document.getElementById('vulnInd').value=S.ind; document.getElementById('vulnPts').checked=false;
      document.getElementById('vulnCtr').onchange({target:{checked:false}});
      document.documentElement.classList.add('vuln-hide-enq');
      loadData().then(refresh); }
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
  window.VulnMaps={ show(globalMode,indIndex){ S.global=globalMode||'kernel'; S.ind=indIndex==null?-1:indIndex; return loadData().then(refresh); } };
})();
