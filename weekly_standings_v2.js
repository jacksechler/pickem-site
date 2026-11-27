// Tiebreaker-aware weekly standings + live pick streaks.
(() => {
  const {sameAnswer: same, sortScoredQuestions} = window.RegularScoringCore;
  const decided=q=>q.result!==null&&q.result!==undefined;
  const firstName=p=>window.MemberNames?.full(p)||p?.display_name||p?.username||'Player';
  const fmt=v=>{
    const x=Number(v);
    return Number.isFinite(x)?x.toFixed(1).replace(/\.0$/,''):'—';
  };

  function pickRun(orderedQuestions, answers) {
    let correct = 0, missed = 0, hadCorrect = false;
    for (const question of orderedQuestions) {
      const answer = answers?.[question.id];
      if (answer == null) continue;
      if (same(answer, question.result)) {
        hadCorrect = true;
        correct++;
        missed = 0;
      } else {
        missed++;
        correct = 0;
      }
    }
    return {correct, missed, hadCorrect};
  }

  function streakLabel(run) {
    if (run.missed) return '🧊 ' + run.missed + (run.incomplete ? '+' : '') + ' missed';
    if (run.incomplete) return '—';
    if (run.correct >= 2) return '🔥 ' + run.correct + ' correct';
    return run.correct === 1 ? '1 correct' : '—';
  }

  async function loadPickStreaks(w, users, orderedQuestions, pickMap) {
    const runs = new Map(users.map(id => [id, pickRun(orderedQuestions, pickMap[id])]));
    // A correct answer this week fixes the current run without any archive reads.
    const lookingBack = new Set(users.filter(id => !runs.get(id).hadCorrect));
    let before = Number(w.number);
    try {
      while (lookingBack.size && before > 1) {
        const query = 'weeks?select=number,submissions(user_id),questions(id,result,position,result_order,counts_for_score,picks(user_id,answer))' +
          '&season_id=eq.' + encodeURIComponent(w.season_id) + '&phase=eq.regular&status=eq.published' +
          '&number=lt.' + before + '&order=number.desc&limit=1&questions.result=not.is.null' +
          '&questions.counts_for_score=not.is.false&questions.picks.user_id=in.(' + [...lookingBack].map(encodeURIComponent).join(',') + ')';
        const [prior] = await db(query);
        if (!prior) break;
        const number = Number(prior.number);
        if (!Number.isInteger(number) || number >= before) throw Error('Unexpected prior week');
        before = number;
        const submitted = new Set(prior.submissions.map(entry => entry.user_id));
        const ordered = sortScoredQuestions(prior.questions).filter(decided);
        const answers = {};
        for (const question of ordered) {
          for (const pick of question.picks) (answers[pick.user_id] ??= {})[question.id] = pick.answer;
        }
        for (const id of lookingBack) {
          if (!submitted.has(id)) continue;
          const earlier = pickRun(ordered, answers[id]);
          runs.get(id).missed += earlier.missed;
          if (earlier.hadCorrect) lookingBack.delete(id);
        }
      }
    } catch (error) {
      // Keep the known count as a lower bound if an archive read fails.
      for (const id of lookingBack) runs.get(id).incomplete = true;
      console.debug('Could not finish reading pick streaks', error);
    }
    return runs;
  }

  function tbInfo(sub,actual){
    const ans=sub?.tiebreaker_answer;
    if(ans===null||ans===undefined||ans==='') return {answer:null,distance:null,label:'—'};
    const a=Number(ans), act=Number(actual);
    if(actual===null||actual===undefined||actual===''||!Number.isFinite(a)||!Number.isFinite(act)){
      return {answer:ans,distance:null,label:String(ans)};
    }
    const d=Math.abs(a-act);
    return {answer:ans,distance:d,label:String(ans)+' · Δ'+fmt(d)};
  }

  function selectedWeekId(){
    const sel=document.querySelector('#leagueBox select[onchange*="setLeagueHistoryWeek"]');
    return sel?.value||week?.id||null;
  }

  function canShowStandings(w) {
    return w?.questions_released_at && w.phase !== 'playoff' && window.GameDayModel.canOpen(w);
  }

  async function loadStandingData(weekId){
    const weekPath = 'weeks?id=eq.' + encodeURIComponent(weekId) + '&select=*&limit=1';
    const [w] = await db(weekPath);
    if (!canShowStandings(w)) return null;
    const [profiles,qs,subs,picks,scores]=await Promise.all([
      db('profiles?select=id,display_name,username'),
      db('questions?week_id=eq.'+weekId+'&select=*&order=position.asc'),
      db('submissions?week_id=eq.'+weekId+'&select=user_id,tiebreaker_answer,submitted_at'),
      db('picks?week_id=eq.'+weekId+'&select=user_id,question_id,answer'),
      db('week_scores?week_id=eq.'+weekId+'&select=*')
    ]);
    const pmap=Object.fromEntries(profiles.map(p=>[p.id,p]));
    const subMap=Object.fromEntries(subs.map(s=>[s.user_id,s]));
    const scoreMap=Object.fromEntries(scores.map(s=>[s.user_id,s]));
    const pickMap={};
    picks.forEach(p=>{(pickMap[p.user_id]??={})[p.question_id]=p.answer;});
    const users=subs.map(s=>s.user_id).filter(id=>pmap[id]);
    const scored=sortScoredQuestions(qs);
    const scoredDecided=scored.filter(decided);
    const streaks=await loadPickStreaks(w,users,scoredDecided,pickMap);
    // A commissioner can reopen the selected card while its history is loading.
    const [latest] = await db(weekPath);
    if (!canShowStandings(latest)) return null;
    return {w,pmap,subMap,scoreMap,pickMap,users,scored,scoredDecided,scores,streaks};
  }

  function liveRows(d){
    const actual=d.w?.tiebreaker_result;
    const hasActual=actual!==null&&actual!==undefined&&actual!==''&&Number.isFinite(Number(actual));
    const rows=d.users.map(id=>{
      const correct=d.scoredDecided.filter(q=>same(d.pickMap[id]?.[q.id],q.result)).length;
      const tb=tbInfo(d.subMap[id],actual);
      return {
        id,
        name:firstName(d.pmap[id]),
        correct,
        decided:d.scoredDecided.length,
        tb,
        tieDistance:hasActual?(tb.distance==null?Number.POSITIVE_INFINITY:tb.distance):null
      };
    });
    rows.sort((a,b)=>{
      if(b.correct!==a.correct) return b.correct-a.correct;
      if(hasActual && a.tieDistance!==b.tieDistance) return a.tieDistance-b.tieDistance;
      return a.name.localeCompare(b.name);
    });
    let prevKey=null,rank=0;
    rows.forEach((r,i)=>{
      const key=hasActual?r.correct+'|'+r.tieDistance:String(r.correct);
      if(key!==prevKey) rank=i+1;
      r.rank=rank;
      r.exactTbTie=hasActual&&rows.some(o=>o!==r&&o.correct===r.correct&&o.tieDistance===r.tieDistance);
      prevKey=key;
    });
    return {rows,hasActual,actual};
  }

  function finalRows(d){
    const actual=d.w?.tiebreaker_result;
    const rows=d.users.map(id=>{
      const s=d.scoreMap[id];
      const tb=tbInfo(d.subMap[id],actual);
      return {
        id,
        name:firstName(d.pmap[id]),
        rank:s?Number(s.placement||0):999,
        correct:s?Number(s.correct_count||0):d.scoredDecided.filter(q=>same(d.pickMap[id]?.[q.id],q.result)).length,
        questionCount:s?Number(s.question_count||d.scored.length):d.scored.length,
        tb,
        points:s?Number(s.total_points||0):null
      };
    }).sort((a,b)=>a.rank-b.rank||((b.points??-Infinity)-(a.points??-Infinity))||a.name.localeCompare(b.name));
    const placeCounts={}; rows.forEach(r=>placeCounts[r.rank]=(placeCounts[r.rank]||0)+1);
    rows.forEach(r=>r.exactTbTie=(placeCounts[r.rank]||0)>1);
    return {rows,actual};
  }

  function standingsView(d) {
    const isFinal = d.w.status === 'published' && d.scores.length > 0;
    const {rows, actual} = isFinal ? finalRows(d) : liveRows(d);
    const waiting = !isFinal && d.scoredDecided.length === 0;
    for (const row of rows) {
      row.streak = streakLabel(d.streaks.get(row.id));
      if (waiting) { row.rank = null; row.exactTbTie = false; }
    }
    return {
      week: d.w, rows, actual, isFinal, waiting,
      hasActual: actual != null && actual !== '' && Number.isFinite(Number(actual)),
      decidedCount: d.scoredDecided.length, questionCount: d.scored.length,
      incomplete: [...d.streaks.values()].some(run => run.incomplete)
    };
  }

  function standingsHtml(view){
    const {week, rows, actual, isFinal, waiting, hasActual, decidedCount, questionCount} = view;
    if(!rows.length) return '<div class="card"><div class="eyebrow">WEEKLY STANDINGS</div><div class="muted" style="margin-top:6px">No submitted players yet.</div></div>';
    const status=isFinal?'Final':waiting?'Waiting for results':'Live';
    const caption=waiting?'Weekly places appear after the first scored result.':hasActual?'Ties are broken by closest tiebreaker answer. Actual: <b>'+esc(fmt(actual))+'</b>.':'Tied records stay tied until the actual tiebreaker is entered.';
    let h='<div class="card tablewrap" id="weeklyStandingsV2"><div class="row" style="align-items:flex-end;gap:12px;flex-wrap:wrap"><div><div class="eyebrow">WEEKLY STANDINGS</div><h2 style="margin:4px 0">'+esc(week.name||'Week')+' · '+status+'</h2><div class="muted">'+caption+'</div></div><div class="pill">'+decidedCount+'/'+questionCount+' decided</div></div>';
    h+='<div class="weekly-standing-desktop"><table class="table" style="min-width:720px;margin-top:10px"><thead><tr><th>Place</th><th>Player</th><th>Correct</th><th>Pick Streak</th><th>Tiebreaker</th>'+(isFinal?'<th>Points</th>':'')+'</tr></thead><tbody>';
    h+=rows.map(r=>{
      const place=r.rank==null||r.rank>=999?'—':(r.exactTbTie?'T':'#')+r.rank;
      const correct=isFinal?r.correct+'/'+r.questionCount:r.correct+'/'+r.decided;
      const tieNote=r.exactTbTie?'<div class="mini" style="color:var(--gold)">Golf-style tie · placement points split</div>':'';
      return '<tr><td><b>'+place+'</b></td><td><button onclick="openPlayerProfile(\''+r.id+'\')" style="border:0;background:transparent;color:inherit;padding:0;font:inherit;font-weight:950;cursor:pointer;text-decoration:underline;text-decoration-color:rgba(56,189,248,.45);text-underline-offset:3px">'+esc(r.name)+'</button></td><td><b>'+correct+'</b></td><td><b>'+esc(r.streak)+'</b></td><td><b>'+esc(r.tb.label)+'</b>'+tieNote+'</td>'+(isFinal?'<td><b>'+fmt(r.points)+'</b></td>':'')+'</tr>';
    }).join('');
    h+='</tbody></table></div>';
    h+='<div class="weekly-standing-mobile">';
    h+=rows.map(r=>{
      const place=r.rank==null||r.rank>=999?'—':(r.exactTbTie?'T':'#')+r.rank;
      const correct=isFinal?r.correct+'/'+r.questionCount:r.correct+'/'+r.decided;
      const tieNote=r.exactTbTie?'<div class="mini" style="color:var(--gold);margin-top:3px">Golf-style tie · points split</div>':'';
      return '<div class="weekly-standing-row"><div class="weekly-standing-top"><div><span class="weekly-standing-place">'+esc(place)+'</span> <button onclick="openPlayerProfile(\''+r.id+'\')" class="weekly-standing-name">'+esc(r.name)+'</button></div>'+(isFinal?'<b class="weekly-standing-points">'+fmt(r.points)+' pts</b>':'')+'</div><div class="weekly-standing-metrics"><div><span>Correct</span><b>'+esc(correct)+'</b></div><div><span>Pick streak</span><b>'+esc(r.streak)+'</b></div><div><span>Tiebreaker</span><b>'+esc(r.tb.label)+'</b>'+tieNote+'</div></div></div>';
    }).join('');
    h+='</div><div class="mini" style="margin-top:8px">Cold streaks count consecutive missed picks across weeks until your next correct pick.</div>';
    if(view.incomplete) h+='<div class="mini">Earlier results are unavailable. A + means the streak could be longer.</div>';
    h+='</div>';
    return h;
  }

  let renderVersion = 0;
  async function installWeeklyStandings(version){
    const box=el('leagueBox');
    if(!box||box.closest('.hidden')) return;
    try{
      const id=selectedWeekId();
      if(!id) return;
      const d=await loadStandingData(id);
      if(!d || version!==renderVersion || id!==selectedWeekId() || box.closest('.hidden')) return;
      const view=standingsView(d);
      const cards=[...box.querySelectorAll('.card')];
      cards.forEach(card=>{
        const eyebrow=card.querySelector('.eyebrow')?.textContent?.trim();
        if(eyebrow==='LIVE WEEK STATS'||eyebrow==='WEEK STATS'||eyebrow==='WEEKLY STANDINGS') card.remove();
      });
      const selector=box.querySelector('select[onchange*="setLeagueHistoryWeek"]')?.closest('.card');
      const anchor=selector?.nextElementSibling;
      const temp=document.createElement('div');
      temp.innerHTML=standingsHtml(view);
      const node=temp.firstElementChild;
      node.weeklyStandings=view;
      if(anchor) anchor.insertAdjacentElement('afterend',node);
      else box.insertAdjacentElement('afterbegin',node);
    }catch(e){ console.debug('Weekly standings enhancement skipped',e); }
  }

  const baseRenderLeague=window.renderLeague;
  if(baseRenderLeague){
    window.renderLeague=async function(){
      const version=++renderVersion;
      const v=await baseRenderLeague.apply(this,arguments);
      if(version===renderVersion) await installWeeklyStandings(version);
      return v;
    };
  }

  const baseSaveLiveTiebreaker=window.saveLiveTiebreaker;
  if(baseSaveLiveTiebreaker){
    window.saveLiveTiebreaker=async function(){
      const v=await baseSaveLiveTiebreaker.apply(this,arguments);
      if(!el('league')?.classList.contains('hidden')) await renderLeague();
      return v;
    };
  }

  // Quiet tiebreaker watcher: no visual rerender unless the actual TB changes.
  let watchedWeekId=null;
  let watchedTb='__unset__';
  let watchBusy=false;
  setInterval(async()=>{
    if(watchBusy||!session||document.visibilityState==='hidden'||el('league')?.classList.contains('hidden')) return;
    const id=selectedWeekId();
    if(!id) return;
    watchBusy=true;
    try{
      const rows=await db('weeks?id=eq.'+id+'&select=id,tiebreaker_result&limit=1');
      const w=rows?.[0]; if(!w) return;
      const key=JSON.stringify(w.tiebreaker_result);
      if(watchedWeekId!==id){ watchedWeekId=id; watchedTb=key; return; }
      if(watchedTb!==key){
        watchedTb=key;
        const y=window.scrollY;
        await renderLeague();
        requestAnimationFrame(()=>window.scrollTo(0,y));
      }
    }catch(e){ console.debug('Tiebreaker change check skipped',e); }
    finally{ watchBusy=false; }
  },5000);
  window.WeeklyStandingsTestHooks={tbInfo,liveRows,finalRows,loadStandingData,standingsView,standingsHtml};
})();
