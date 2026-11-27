// Copy-friendly weekly and season standings with iPhone/PWA-safe clipboard handling.
(() => {
  const n=v=>Number(v||0);
  const fmt=v=>n(v).toFixed(1).replace(/\.0$/,'');
  const name=p=>window.MemberNames?.full(p)||String(p?.display_name||p?.username||'Player').trim();
  function buttonState(id,text,delay=1400){
    const b=document.getElementById(id); if(!b) return;
    const original=b.dataset.original||b.textContent;
    b.dataset.original=original;
    b.textContent=text;
    if(delay) setTimeout(()=>{ if(document.body.contains(b)) b.textContent=original; },delay);
  }

  function manualCopyFallback(text){
    document.getElementById('pickemManualCopy')?.remove();
    const wrap=document.createElement('div');
    wrap.id='pickemManualCopy';
    wrap.style.cssText='position:fixed;inset:0;z-index:99999;background:rgba(3,10,20,.86);display:flex;align-items:flex-end;justify-content:center;padding:14px';
    wrap.innerHTML='<div style="width:min(720px,100%);max-height:82vh;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:16px;box-shadow:0 24px 70px rgba(0,0,0,.45)">'+
      '<div class="row" style="gap:10px"><div><div class="eyebrow">COPY TEXT</div><h2 style="margin:3px 0">Select & Copy</h2></div><button class="btn secondary" id="manualCopyClose">Close</button></div>'+ 
      '<div class="muted" style="margin:8px 0 10px">Your browser blocked automatic clipboard access. The text is selected below—tap Copy from the selection menu.</div>'+ 
      '<textarea id="manualCopyText" readonly style="width:100%;height:52vh;resize:none;white-space:pre-wrap">'+esc(text)+'</textarea>'+ 
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelector('#manualCopyClose').onclick=()=>wrap.remove();
    const ta=wrap.querySelector('#manualCopyText');
    requestAnimationFrame(()=>{ ta.focus(); ta.select(); ta.setSelectionRange(0,ta.value.length); });
  }

  // IMPORTANT: this must be called directly from the user's click. The standings
  // text is pre-built before the click so iOS keeps the transient user activation.
  function copyNow(text,buttonId){
    if(!text){ buttonState(buttonId,'Still preparing…'); return; }

    // execCommand still works well in iOS Home Screen PWAs when it runs synchronously.
    try{
      const ta=document.createElement('textarea');
      ta.value=text;
      ta.setAttribute('readonly','');
      ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:.01;font-size:16px';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0,ta.value.length);
      const ok=document.execCommand('copy');
      ta.remove();
      if(ok){ buttonState(buttonId,'Copied ✓'); return; }
    }catch{}

    // Start the modern clipboard request immediately inside the same click event.
    try{
      if(navigator.clipboard?.writeText){
        const p=navigator.clipboard.writeText(text);
        Promise.resolve(p).then(()=>buttonState(buttonId,'Copied ✓')).catch(()=>{
          buttonState(buttonId,'Copy manually');
          manualCopyFallback(text);
        });
        return;
      }
    }catch{}

    buttonState(buttonId,'Copy manually');
    manualCopyFallback(text);
  }

  function weeklyText(view) {
    const {week, rows, actual, isFinal, waiting, hasActual, decidedCount, questionCount} = view;
    const status = isFinal ? 'Final' : waiting ? 'Waiting for results' : 'Live';
    const lines = ["🏆 PICK'EM — " + (week.name || 'Week ' + week.number) + ' STANDINGS',
      status + ' • ' + decidedCount + '/' + questionCount + ' results decided',
      'Tiebreaker: ' + (hasActual ? 'Actual ' + fmt(actual) : 'Actual pending'), ''];
    for (const row of rows) {
      const tied = rows.some(other => other !== row && row.rank === other.rank);
      const place = row.rank == null || row.rank >= 999 ? '—' : (tied ? 'T' : '#') + row.rank;
      const total = isFinal ? row.questionCount : decidedCount;
      let tb = row.tb.answer == null ? '—' : String(row.tb.answer);
      if (row.tb.distance != null) tb += ' (' + fmt(row.tb.distance) + ' away)';
      lines.push(place + ' ' + row.name + ' — ' + row.correct + '/' + total + ' correct' +
        (isFinal && row.points != null ? ' • ' + fmt(row.points) + ' pts' : ''));
      lines.push('   Pick streak: ' + row.streak + ' • TB: ' + tb);
    }
    if (view.incomplete) lines.push('', 'Earlier results are unavailable. A + means the streak could be longer.');
    return lines.join('\n');
  }

  async function seasonText(){
    if(window.Postseason){const data=await window.Postseason.load();if(data?.settings.frozen_at)return ['PICK’EM · FINAL REGULAR SEASON','',...data.entries.map(e=>'Seed #'+e.seed+' '+e.display_name+' — '+fmt(e.regular_season_points)+' pts')].join('\n');}
    const [profiles,weeks,allScores]=await Promise.all([
      db('profiles?select=id,display_name,username'),
      db('weeks?phase=eq.regular&status=eq.published&select=id,number,name&order=number.asc'),
      db('week_scores?select=*,weeks!inner(phase)&weeks.phase=eq.regular')
    ]);
    if(!weeks.length) throw new Error('No published standings');
    const ids=new Set(weeks.map(w=>w.id));
    const scores=allScores.filter(s=>ids.has(s.week_id));
    const pmap=Object.fromEntries(profiles.map(p=>[p.id,p]));
    const latest=weeks[weeks.length-1], priorIds=new Set(weeks.slice(0,-1).map(w=>w.id));
    const totals={},correct={},questions={},latestScore={},priorTotals={};
    scores.forEach(s=>{
      totals[s.user_id]=(totals[s.user_id]||0)+n(s.total_points);
      correct[s.user_id]=(correct[s.user_id]||0)+n(s.correct_count);
      questions[s.user_id]=(questions[s.user_id]||0)+n(s.question_count);
      if(s.week_id===latest.id) latestScore[s.user_id]=s;
      if(priorIds.has(s.week_id)) priorTotals[s.user_id]=(priorTotals[s.user_id]||0)+n(s.total_points);
    });
    const nm=id=>name(pmap[id]);
    const current=Object.keys(totals).sort((a,b)=>totals[b]-totals[a]||nm(a).localeCompare(nm(b)));
    const prev=Object.keys(priorTotals).sort((a,b)=>priorTotals[b]-priorTotals[a]||nm(a).localeCompare(nm(b)));
    const prevRank=Object.fromEntries(prev.map((id,i)=>[id,i+1]));
    const running={},history=Object.fromEntries(current.map(id=>[id,[]]));
    weeks.forEach(w=>{
      scores.filter(s=>s.week_id===w.id).forEach(s=>running[s.user_id]=(running[s.user_id]||0)+n(s.total_points));
      const r=Object.keys(running).sort((a,b)=>running[b]-running[a]||nm(a).localeCompare(nm(b)));
      const ranks=Object.fromEntries(r.map((id,i)=>[id,i+1]));
      current.forEach(id=>history[id].push(ranks[id]||null));
    });

    const lines=["🏆 PICK'EM — 2026 SEASON STANDINGS",'Through '+(latest.name||('Week '+latest.number)),''];
    current.forEach((id,i)=>{
      const rank=i+1, lp=latestScore[id]?.placement?'#'+latestScore[id].placement:'—';
      const pc=questions[id]?correct[id]/questions[id]*100:0;
      let move='—';
      if(weeks.length>=2&&prevRank[id]){ const d=prevRank[id]-rank; move=d>0?'↑'+d:d<0?'↓'+Math.abs(d):'—'; }
      const hist=history[id].map((r,j)=>'W'+weeks[j].number+' '+(r?'#'+r:'—')).join(' → ');
      lines.push('#'+rank+' '+nm(id)+' — '+fmt(totals[id])+' pts');
      lines.push('   Pick %: '+pc.toFixed(1)+'% • Last week: '+lp+' • Movement: '+move);
      lines.push('   Rank history: '+hist);
    });
    return lines.join('\n');
  }

  function prepareButton(button,builder){
    if(!button) return;
    button.disabled=true;
    button.textContent='Preparing…';
    builder().then(text=>{
      if(!document.body.contains(button)) return;
      button._pickemCopyText=text;
      button.disabled=false;
      button.textContent=button.dataset.original;
    }).catch(e=>{
      console.error(e);
      if(document.body.contains(button)){ button.disabled=false; button.textContent='Copy unavailable'; }
    });
  }

  window.copyWeeklyStandings=function(){
    const b=document.getElementById('copyWeeklyStandingsBtn');
    copyNow(b?._pickemCopyText||'', 'copyWeeklyStandingsBtn');
  };
  window.copySeasonStandings=function(){
    const b=document.getElementById('copySeasonStandingsBtn');
    copyNow(b?._pickemCopyText||'', 'copySeasonStandingsBtn');
  };

  function injectWeekly(){
    const card=document.getElementById('weeklyStandingsV2');
    if(!card?.weeklyStandings||document.getElementById('copyWeeklyStandingsBtn')) return;
    const row=card.querySelector('.row'); if(!row) return;
    const b=document.createElement('button');
    b.id='copyWeeklyStandingsBtn'; b.className='btn secondary'; b.dataset.original='Copy Weekly Standings';
    b.textContent=b.dataset.original; b.style.padding='8px 10px'; b.onclick=window.copyWeeklyStandings;
    // Copy the same selected week and streaks that are visible on this card.
    b._pickemCopyText=weeklyText(card.weeklyStandings);
    row.appendChild(b);
  }

  function injectSeason(){
    const box=el('standingsBox');
    if(!box||document.getElementById('copySeasonStandingsBtn')) return;
    if(!box.querySelector('.card')&&!box.querySelector('.notice')) return;
    const holder=document.createElement('div');
    holder.style.cssText='display:flex;justify-content:flex-end;margin:0 0 10px';
    const b=document.createElement('button');
    b.id='copySeasonStandingsBtn'; b.className='btn secondary'; b.dataset.original='Copy Season Standings'; b.textContent=b.dataset.original; b.style.padding='9px 11px'; b.onclick=window.copySeasonStandings;
    holder.appendChild(b); box.insertAdjacentElement('afterbegin',holder); prepareButton(b,seasonText);
  }

  const baseLeague=window.renderLeague;
  if(baseLeague) window.renderLeague=async function(){ const v=await baseLeague.apply(this,arguments); injectWeekly(); return v; };
  const baseStandings=window.renderStandings;
  if(baseStandings) window.renderStandings=async function(){ const v=await baseStandings.apply(this,arguments); injectSeason(); return v; };

  const baseShowPage=window.showPage;
  if(baseShowPage) window.showPage=function(id){
    const v=baseShowPage.apply(this,arguments);
    setTimeout(()=>{ if(id==='league') injectWeekly(); if(id==='standings') injectSeason(); },250);
    return v;
  };

  setTimeout(()=>{ injectWeekly(); injectSeason(); },1600);
})();
