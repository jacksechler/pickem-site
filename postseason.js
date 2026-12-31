// Scheduled multi-sport season and a separate cumulative postseason competition.
(() => {
  const $=id=>document.getElementById(id), cache=new Map();
  let latest=null, preview=null, correction=null, rendering=null;
  const fmt=v=>Number(v||0).toFixed(1).replace(/\.0$/,'');
  const {standings,seedBonus,cutPosition}=window.PlayoffRaceModel;
  const label={active:'Active',eliminated:'Eliminated',champion:'Champion',runner_up:'Runner-up',projected_advance:'Projected to advance',projected_out:'Projected out',tiebreaker_pending:'Tiebreaker pending'};
  const date=v=>v?new Date(v+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric'}):'—';
  const stamp=v=>v?new Date(v).toLocaleString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'Review lock';
  const attr=v=>esc(v);
  const button=(text,action,extra='',secondary=true)=>'<button type="button" class="btn'+(secondary?' secondary':'')+'" data-ps-action="'+action+'" '+extra+'>'+text+'</button>';
  const rpc=(name,body)=>db('rpc/'+name,{method:'POST',body:JSON.stringify(body)});
  const currentSeason=()=>week?.season_id || latest?.settings.season_id;
  const live=()=>latest?.settings.status==='live'||latest?.settings.status==='complete';
  const member=(data,id=session?.user?.id)=>data?.entries.find(e=>e.user_id===id);
  const roundRow=(data,id=session?.user?.id)=>data?.current?.rows.find(r=>r.user_id===id);
  const status=(entry,data)=>{
    if(!entry)return 'No playoff entry';
    return (label[entry.status]||entry.status)+(entry.eliminated_round?' · '+(data.rounds.find(r=>r.round_number===entry.eliminated_round)?.label||'Round '+entry.eliminated_round):'');
  };

  function normalizeMemberNames(value){
    if(!value||!window.MemberNames)return value;
    // Display-only normalization of the RPC response; scores and IDs are unchanged.
    const fix=x=>{
      if(x&&typeof x==='object'&&x.display_name){
        x.display_name=window.MemberNames.full(x);
      }
    };
    for(const entry of value.entries||[])fix(entry);
    for(const row of value.current?.rows||[])fix(row);
    for(const history of value.history||[])fix(history);
    for(const record of value.standings||[])fix(record);
    return value;
  }
  async function seasonId() {
    // An active private draft is deliberately invisible to ordinary players.
    return currentSeason() || (await db('seasons?year=eq.2026&select=id&limit=1'))[0]?.id;
  }
  async function load(sid=currentSeason(),wid=null,force=false) {
    if(!session)return null;
    if(!sid)sid=await seasonId();
    if(!sid)return null;
    const key=session.user.id+':'+sid+':'+(wid||'current'),hit=cache.get(key);
    if(!force&&hit&&Date.now()-hit.at<5000)return hit.value;
    const value=normalizeMemberNames(await rpc('postseason_state',{p_season_id:sid,p_week_id:wid}));
    cache.set(key,{value,at:Date.now()});
    if(!wid&&value){
      latest=value;
      syncNavigation();
      window.PlayoffLive?.update(value);
    }
    return value;
  }
  async function act(action,payload={}) {
    const result=await rpc('postseason_action',{p_action:action,p_payload:{season_id:currentSeason(),...payload}});
    if(!action.startsWith('preview')&&action!=='opener_draft')cache.clear();
    return result;
  }

  function syncNavigation() {
    $('playoffsNav')?.classList.remove('hidden');
    $('copyPlayoffStandings')?.classList.toggle('hidden',!live());
  }
  function badge(data,id) {
    const e=member(data,id);if(!e)return '';
    const historical=data.current?.round.status==='finalized'?data.current.rows.find(r=>r.user_id===id):null;
    return '<span class="ps-badge">Seed #'+e.seed+' · '+esc(historical?(historical.status_after==='active'?'Advanced':label[historical.status_after]):status(e,data))+'</span>';
  }
  function funnel(data) {
    const current=(data.current?.round.round_number||1)+(data.current?.round.status==='finalized'?1:0);
    return '<ol class="ps-funnel" aria-label="Postseason progression">'+[[8,'Playoff Week 1'],[6,'Quarterfinals'],[4,'Semifinals'],[2,'Championship'],[1,'Champion']].map(([n,title],i)=>'<li class="'+(data.settings.status==='complete'?i===4?'ps-stage-current':'ps-stage-done':i===current-1?'ps-stage-current':i<current-1?'ps-stage-done':'')+'"><b>'+n+'</b><span>'+title+'</span></li>').join('')+'</ol>';
  }
  function raceTable(data,current=data.current) {
    if(!current)return '<div class="card muted">The next round is being prepared.</div>';
    const official=current.round.status==='finalized',cut=current.round.participants_after,finals=Number(current.round.round_number)===4;
    let html='<section class="card ps-race"><div class="ps-heading"><div><div class="eyebrow">'+(official?'FINAL ROUND':'PLAYOFF RACE')+'</div><h2>'+esc(current.round.label)+'</h2></div><span class="ps-badge">'+current.round.participants_before+' → '+cut+'</span></div>';
    html+=(finals?'<p class="ps-note"><b>0–0 fresh start.</b> One championship week. Only finals picks count; earlier points and seed bonuses do not carry into this score.</p>':'');
    html+=(current.finalize_not_before?'<p class="ps-note">One extended semifinal card through '+date(current.ends_on)+'. The final cut opens '+stamp(current.finalize_not_before)+', after all scored results are entered.</p>':'');
    const metrics=standings(data,current),boundary=cutPosition(current);
    html+='<div class="ps-board-wrap"><table class="table ps-table ps-board">'+
      '<caption class="ps-sr">'+(finals?'Championship standings. Both finalists start at zero.':'Playoff standings. Score includes the starting bonus and all correct playoff picks.')+'</caption>'+
      '<thead><tr><th scope="col" class="ps-total-col">Score</th><th scope="col">Player</th>'+
      '<th scope="col">This week</th><th scope="col">Move</th><th scope="col">Starting bonus</th>'+
      '<th scope="col">Status</th></tr></thead><tbody>';
    current.rows.forEach((r,i)=>{
      if(i===boundary.index){
        const cutMode=official?'ps-official-cut':current.locked?'ps-projected-cut':'ps-pending-cut';
        let cutTitle=official?'OFFICIAL ADVANCEMENT CUT':current.locked?'⚠ DANGER ZONE · PROJECTED CUT LINE':'CUT LINE · PENDING LOCK';
        let cutDetail=official?'TOP '+cut+' '+(cut===1?'WON THE TITLE':'OFFICIALLY ADVANCED'):current.locked?'BELOW THIS LINE = PROJECTED ELIMINATION · TOP '+cut+' ADVANCE':'TOP '+cut+' ADVANCE · PROJECTION WAITS FOR THE CARD TO LOCK';
        if(boundary.tied){
          cutTitle=finals?'TIED FOR THE TITLE':'TIED AT THE CUT';
          cutDetail=finals?'BOTH FINALISTS ARE LEVEL':'TOP '+cut+' ADVANCE · TIEBREAK PENDING';
        }
        html+='<tr class="ps-cut '+cutMode+'"><td colspan="6"><div class="ps-cut-banner"><span class="ps-cut-alert">'+cutTitle+'</span><strong>'+cutDetail+'</strong></div></td></tr>';
      }
      const {bonus,weekly,movement}=metrics[i];
      const points=Number(r.cumulative_after)-bonus;
      const text=official?(r.advanced?(r.status_after==='champion'?'Champion':'Advanced'):label[r.status_after]):!current.locked?'Awaiting lock':label[r.projected_status];
      const belowCut=!official&&current.locked&&Number(r.round_rank)>cut;
      const tb=current.locked?'<small>TB: '+(r.round_tiebreaker_answer==null?'No entry':fmt(r.round_tiebreaker_answer))+(r.round_tiebreaker_distance==null?'':' · '+fmt(r.round_tiebreaker_distance)+' away')+'</small>':'';
      const rowClass=[r.user_id===session?.user?.id?'ps-my-row':'',belowCut?'ps-below-cut':''].filter(Boolean).join(' ');
      const rank=(r.tied?'T':'#')+r.round_rank;
      html+='<tr class="ps-contender '+rowClass+'">'+
        '<td class="ps-total-col"><strong>'+fmt(r.cumulative_after)+'</strong><small>'+fmt(points)+' pick pts</small></td>'+
        '<th scope="row" class="ps-player"><span class="ps-position">'+rank+'</span> '+
          window.MemberNames.marker(r)+esc(r.display_name)+(r.user_id===session?.user?.id?' <span class="ps-you">You</span>':'')+
          '<small>Seed #'+r.seed+'</small></th>'+
        '<td class="ps-stat" data-label="This week">+'+fmt(weekly)+'</td>'+
        '<td class="ps-stat" data-label="Move">'+window.PlayoffRace.movementHtml(movement)+'</td>'+
        '<td class="ps-stat" data-label="Starting bonus">+'+fmt(bonus)+'</td>'+
        '<td class="ps-outlook"><span class="ps-state '+(text==='Projected out'||text==='Eliminated'?'bad':'')+'">'+esc(text)+'</span>'+
          (belowCut?'<span class="ps-cut-tag">AT RISK</span>':'')+tb+'</td></tr>';
    });
    const note=official?'Official results.':current.tiebreaker_pending?'Tied scores share a place until the tiebreaker is entered.':'Ties use tiebreaker distance, then seed.';
    html+='</tbody></table></div><p class="ps-note">Arrows show places gained or lost since the week began. '+
      note+(!current.tiebreaker_pending&&current.week?.tiebreaker_result!=null?' Actual tiebreaker: '+fmt(current.week.tiebreaker_result)+'.':'')+'</p></section>';
    return html;
  }
  function personal(data,id=session?.user?.id) {
    const e=member(data,id);if(!e)return '';
    const r=roundRow(data,id),total=r&&e.status==='active'&&data.current?.round.status!=='finalized'?r.cumulative_after:e.current_total;
    let margin='';
    if(e.status==='active'&&r&&data.current?.round.status!=='finalized') {
      const c=data.current,above=c.rows[c.round.participants_after-1],below=c.rows[c.round.participants_after];
      if(!c.locked)margin='Your picks stay private until this card locks';
      else if(r.cut_tie)margin='Tied across the cut line · tiebreaker pending';
      else if(r.sort_index<=c.round.participants_after&&below)margin=fmt(Number(r.cumulative_after)-Number(below.cumulative_after))+' points above the cut line';
      else if(above)margin=fmt(Number(above.cumulative_after)-Number(r.cumulative_after))+' points below the cut line';
    }
    return '<section class="card ps-personal"><div><div class="eyebrow">'+(id===session?.user?.id?'YOUR POSTSEASON':'POSTSEASON')+'</div><h2>'+window.MemberNames.marker(e)+esc(e.display_name)+'</h2><p>'+esc(status(e,data))+'</p><p class="ps-note">'+esc(margin||(Number(e.championship_offset)>0?'Finals fresh start · only championship-week picks count':'Starting seed #'+e.seed+' · +'+fmt(e.starting_bonus??seedBonus(e.seed))+' one-time seed bonus'))+'</p></div><div class="ps-total">'+fmt(total)+'<span>championship points</span></div></section>';
  }
  function eliminated(data) {
    const shown=new Set(data.current?.rows.map(r=>r.user_id)||[]);
    const rows=data.entries.filter(e=>!shown.has(e.user_id)&&e.status!=='active');
    return rows.length?'<details class="card ps-disclosure"><summary>Earlier eliminations <span>'+rows.length+'</span></summary>'+rows.map(e=>'<div class="ps-history-row"><div><b>'+window.MemberNames.marker(e)+esc(e.display_name)+'</b><small>'+esc(status(e,data))+'</small></div><b>'+fmt(e.current_total)+'</b></div>').join('')+'</details>':'';
  }
  function history(data) {
    return '<section class="ps-history"><h2>Round history</h2>'+data.rounds.filter(r=>r.status==='finalized').map(r=>{
      const rows=data.history.filter(h=>h.round_id===r.id);
      return '<details class="card ps-disclosure"><summary>'+esc(r.label)+'<span>'+r.participants_before+' → '+r.participants_after+'</span></summary>'+rows.map(h=>'<div class="ps-history-row"><div><b>#'+h.round_rank+' '+window.MemberNames.marker(h)+esc(h.display_name)+'</b><small>'+esc(label[h.status_after])+' · '+h.round_correct+' correct this round</small></div><b>'+fmt(h.cumulative_after)+'</b></div>').join('')+'<div class="ps-actions">'+button('View picks','history','data-week="'+r.week_id+'"')+(profile?.role==='commissioner'?button('Correct results','edit-correction','data-week="'+r.week_id+'"'):'')+'</div></details>';
    }).join('')+'</section>';
  }
  function champion(data) {
    const winner=data.entries.find(e=>e.status==='champion'),runner=data.entries.find(e=>e.status==='runner_up');
    if(!winner)return '';
    return '<section class="card ps-champion"><div class="eyebrow">🏆 2026 PICK’EM CHAMPION</div><h2>'+window.MemberNames.marker(winner)+esc(winner.display_name)+'</h2><div class="ps-champion-total">'+fmt(winner.current_total)+' <span>points</span></div><p>Seed #'+winner.seed+' · +'+fmt(winner.starting_bonus??seedBonus(winner.seed))+' seed bonus in rounds 1–3 · '+winner.playoff_points+' correct across the postseason; title score counts finals only</p>'+(runner?'<p class="muted">Runner-up: '+window.MemberNames.marker(runner)+esc(runner.display_name)+' · '+fmt(runner.current_total)+'</p>':'')+'</section>';
  }
  function formatAndSchedule(data) {
    const rounds=data.calendar.filter(c=>c.phase==='playoff').sort((a,b)=>a.round_number-b.round_number);
    const field=[[8,6],[6,4],[4,2],[2,1]];
    return '<section class="card ps-format"><div class="eyebrow">HOW IT WORKS</div><h2>Eight members. Four rounds. One champion.</h2><p>Your regular-season finish becomes a one-time playoff starting bonus. Add one point per correct pick through the semifinals. The final two then reset to zero for a one-week championship.</p><div class="ps-format-grid">'+
      '<div><b>Earn your starting bonus</b><p>Final regular-season finish sets a one-time bonus: 1st +10, 2nd +8, 3rd +7, 4th +5, 5th +4, 6th +3, 7th +2, 8th +0. The bonus is awarded once and your playoff total carries through rounds 1–3. It does not carry into the finals.</p></div>'+
      '<div><b>Every correct pick adds 1</b><p>Every scored sport counts equally. Playoff rounds award no placement points or bonuses.</p></div>'+
      '<div><b>Survive the cut. Start the final at zero.</b><p>The top 6 advance, then 4, then 2. Both finalists reset to 0. The most correct picks in the championship week wins; existing tiebreaker rules apply.</p></div></div>'+
      '<details class="ps-rules"><summary>Ties, deadlines, and picking after elimination</summary><ul><li>Equal totals use this round’s tiebreaker distance, then the higher saved regular-season seed. Live ties stay tied while the actual result is pending.</li><li>A missing submission earns zero. A missing tiebreaker ranks behind a supplied answer.</li><li>Every card has one lock. It can lock early when all active contenders submit: 8, 6, 4, or 2 members.</li><li>Eliminated members can keep picking for fun until lock. Their championship total stays frozen, and their submissions do not trigger early lock.</li><li>The long semifinal is a single card. One deadline covers all of its games.</li></ul></details></section>'+
      '<section class="card ps-schedule"><div class="ps-heading"><div><div class="eyebrow">2027 PLAYOFF SCHEDULE</div><h2>Every round, at a glance</h2></div>'+
      button('Full season calendar','calendar')+'</div>'+
      '<p class="ps-note">Playoff Week 1 opens '+stamp(data.settings.opener_release_at)+'. The commissioner can adjust each round. Picks lock early if all remaining players submit.</p>'+
      '<div class="tablewrap"><table class="table ps-table"><thead><tr><th>Round</th><th>Games</th><th>Field</th><th>Pick deadline</th></tr></thead><tbody>'+
      rounds.map(c=>'<tr><th scope="row">'+esc(c.label)+'</th><td><b>'+date(c.starts_on)+'–'+date(c.ends_on)+'</b><small>'+esc(c.sports.join(' · '))+'</small></td>'+
        '<td>'+field[c.round_number-1].join(' → ')+'</td><td>'+stamp(c.suggested_lock_at)+'<small>'+(c.lock_confirmed?'Saved':'Suggested')+'</small></td></tr>').join('')+
      '</tbody></table></div><p class="ps-note">The semifinal spans two weeks with one cut. Both finalists start the shorter championship at zero.</p></section>';
  }
  function renderPage() {
    if(rendering)return rendering;
    if(!session)return Promise.resolve();
    rendering=(async()=>{
    try {
      const data=await load(currentSeason(),null,true);if(!data)return;
      const box=$('playoffBox'), fingerprint=JSON.stringify([data.settings,data.calendar,data.entries,data.current,data.history]);
      if(box.dataset.fingerprint!==fingerprint) {
        const open=new Set([...box.querySelectorAll('details[open]')].map(d=>d.querySelector('summary')?.textContent));
        box.innerHTML=data.settings.status==='scheduled'?'<div class="notice ps-upcoming"><b>Playoff Week 1</b><p>Questions open '+stamp(data.settings.opener_release_at)+'. Regular-season results determine the starting order.</p></div>'+funnel(data)+formatAndSchedule(data):champion(data)+funnel(data)+personal(data)+raceTable(data)+eliminated(data)+history(data)+'<details class="card ps-disclosure"><summary>Playoff format & schedule</summary>'+formatAndSchedule(data)+'</details>';
        box.querySelectorAll('details').forEach(d=>{d.open=open.has(d.querySelector('summary')?.textContent);});
        box.dataset.fingerprint=fingerprint;
      }
      window.PlayoffRace?.render(data);
      if(data.settings.status!=='scheduled') window.PlayoffAdvancement?.render(data);
      $('playoffSync').textContent='Checked '+new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+' · Refreshes every 20 seconds';
    } catch { $('playoffSync').textContent='Couldn’t refresh. Showing the last loaded standings; retrying automatically.'; }
    finally {rendering=null;}
    })();
    return rendering;
  }
  function calendarHtml(data,existing) {
    const map=new Map(existing.map(w=>[w.number,w]));
    return '<div class="card ps-calendar-intro"><h2>Weekly season schedule</h2>'+
      '<p>Weeks run Monday through Sunday. The extended semifinal and short championship have their own game dates. All times are Eastern.</p>'+
      '<p class="ps-note">Playoff Week 1 opens '+stamp(data.settings.opener_release_at)+'. The commissioner can change upcoming dates and deadlines. Each card locks early if everyone still competing submits.</p></div>'+
      data.calendar.map(c=>{
      const w=map.get(c.week_number),playoff=c.phase==='playoff';
      const badge=w?(w.status==='published'?'Final':w.is_active?'Current':'Created'):(c.lock_confirmed?'Scheduled':'Planned');
      const lockLabel=w||c.lock_confirmed?'Pick deadline':'Suggested deadline';
      const editable=playoff&&!w&&profile?.role==='commissioner';
      return '<details class="card ps-calendar-row '+(playoff?'ps-calendar-special':'')+'" id="psSlot'+c.slot+'"><summary><span><b>'+esc(w?.name||c.label)+'</b>'+
        '<small>'+date(c.starts_on)+'–'+date(c.ends_on)+' · '+esc(c.sports.join(' / '))+'</small></span><span class="ps-badge">'+badge+'</span></summary>'+
        '<div class="ps-calendar-body"><dl><div><dt>Week begins</dt><dd>Mon, '+date(c.setup_date)+'</dd></div><div><dt>'+lockLabel+'</dt><dd>'+stamp(w?.lock_at||c.suggested_lock_at)+'</dd></div>'+
        '<div><dt>Last day</dt><dd>'+date(c.ends_on)+'</dd></div></dl><p>'+esc(c.notes)+'</p>'+
        (editable?'<form data-ps-calendar="'+c.slot+'">'+window.PlayoffSchedule.fields(c)+'<button class="btn" type="submit">Save playoff week</button></form>':'')+
        (c.source_url?'<a href="'+attr(c.source_url)+'" target="_blank" rel="noopener noreferrer">Schedule source</a>':'')+'</div></details>';
    }).join('');
  }
  async function renderCalendar() {
    $('seasonCalendarBox').innerHTML='<div class="card muted">Loading the season calendar…</div>';
    try {
      const sid=await seasonId();
      const [data,existing]=await Promise.all([load(sid,null,true),db('weeks?season_id=eq.'+sid+'&select=id,number,name,status,is_active,lock_at')]);
      if(data)$('seasonCalendarBox').innerHTML=calendarHtml(data,existing);
    } catch {$('seasonCalendarBox').innerHTML='<div class="notice">Couldn’t load the season calendar. Reopen it to retry.</div>';}
  }
  async function renderCommissioner() {
    if(profile?.role!=='commissioner'||!week)return;
    const data=await load(week.season_id,null,true);if(!data)return;
    $('postseasonSetup')?.remove();$('postseasonFinish')?.remove();
    const box=$('commissionerBox'),scheduled=data.settings.status==='scheduled';
    if(week.phase==='playoff') {
      // Keep the familiar member checklist, with contender/fun status made explicit.
      const current=(await load(week.season_id,week.id)).current;
      const activeIds=new Set((current?.rows||[]).map(r=>r.user_id));
      const subs=await db('submissions?week_id=eq.'+week.id+'&select=user_id');
      const submitted=new Set(subs.map(s=>s.user_id));
      const count=subs.filter(s=>activeIds.has(s.user_id)).length,needed=current?.round.participants_before||8;
      for(const card of box.querySelectorAll('.card')) {
        if(card.querySelector('h2')?.textContent==='Submission Status') card.innerHTML='<h2>Submission Status</h2><p class="muted">'+count+' / '+needed+' contenders submitted · '+(subs.length-count)+' for fun</p>'+data.entries.map(e=>'<div class="ps-history-row"><div><b>'+window.MemberNames.marker(e)+esc(e.display_name)+'</b><small>'+(activeIds.has(e.user_id)?'Contender':'Picks for fun')+'</small></div><span class="ps-badge">'+(submitted.has(e.user_id)?'Submitted':'Not submitted')+'</span></div>').join('');
        const heading=card.querySelector('.muted');
        if(heading?.textContent==='Submissions') card.innerHTML='<div class="muted">Contender submissions</div><div class="big">'+count+' / '+needed+'</div><p class="ps-note">All contenders submitting locks this card early. Eliminated entries do not count toward auto-lock.</p>';
      }
    }
    const next=data.current?.round.status==='finalized'?data.calendar.find(c=>c.round_number===data.current.round.round_number+1):null;
    if(week.number>=data.settings.regular_week_count)$('nextWeekLauncher')?.remove();
    let setup='<section class="card" id="postseasonSetup"><div class="eyebrow">SEASON PLAN</div><h2>'+(scheduled?'Playoff setup':'Postseason controls')+'</h2>'+
      '<p class="muted">'+(scheduled?'The first questions open '+stamp(data.settings.opener_release_at)+'. Save them in advance below.':'Regular-season seeds and starting bonuses are saved. Every correct playoff pick is worth one point.')+'</p>'+
      (scheduled?'<div id="psPreparation" aria-live="polite"></div>':'')+'<div class="ps-actions">'+button('Season calendar','calendar');
    if(scheduled)setup+=button('Review starting standings','preview-start');
    if(!scheduled)setup+=button('Open Playoffs','playoffs');
    setup+='</div><div id="postseasonStartPreview"></div>';
    if(!scheduled&&next)setup+='<div id="psNextRound"><h3>Start '+esc(next.label)+'</h3>'+
      window.PlayoffSchedule.fields(next,'Total points in the featured game?')+button('Create private draft','create-round','',false)+'</div>';
    if(!scheduled)setup+='<details class="ps-danger"><summary>Reset postseason</summary><p>This removes all playoff rounds, entries, picks and results, then unlocks the regular season. A commissioner audit is retained.</p>'+button('Reset all playoffs','reset')+'</details>';
    setup+='</section>';box.insertAdjacentHTML('afterbegin',setup);
    if(scheduled)await window.PlayoffSchedule.prepare($('psPreparation'),data,act,stamp);
    if(week.phase==='playoff'&&week.status!=='published') {
      const current=(await load(week.season_id,week.id,true)).current;
      const timing=current.schedule_pending?'<p class="notice">This semifinal card continues through '+date(current.ends_on)+'. Finalize from '+stamp(current.finalize_not_before)+'.</p>':'';
      const text=typeof current?.submitted==='number'?current.submitted+' / '+current.round.participants_before+' contenders submitted':'Loading entries';
      box.insertAdjacentHTML('afterbegin','<section class="card" id="postseasonFinish"><div class="eyebrow">FINISH '+esc(week.playoff_label||'PLAYOFF ROUND').toUpperCase()+'</div><h2>Calculate playoff standings</h2>'+timing+'<ul class="ps-checklist"><li>'+current.decided_count+' / '+current.question_count+' scored results entered</li><li>'+(!current.tiebreaker_pending?'Actual tiebreaker saved':'Actual tiebreaker needed')+'</li><li>'+text+' · missing entries score zero</li></ul><label for="psActual">Actual tiebreaker result</label><input id="psActual" type="number" step="any" value="'+attr(week.tiebreaker_result??'')+'"><div class="ps-actions">'+button('Save tiebreaker','save-tiebreaker')+button('Calculate playoff standings','preview-round','',false)+'</div><p class="ps-note">'+current.fun_submitted+' eliminated members submitted for fun. They do not affect the cut or auto-lock.</p><div id="postseasonRoundPreview"></div></section>');
    }
  }
  function startPreviewHtml(p) {
    const ready=p.published_weeks===p.required_weeks&&p.rows.length===8;
    const hasTie=p.rows.some(r=>r.tie_count>1);
    const choices=r=>'<select aria-label="Playoff seed for '+attr(r.display_name)+'" data-tied-player="'+attr(r.user_id)+'">'+
      '<option value="">Select seed</option>'+Array.from({length:r.tie_count},(_,i)=>{
        const seed=Number(r.seed)+i;
        return '<option value="'+seed+'">#'+seed+' (+'+fmt(seedBonus(seed))+')</option>';
      }).join('')+'</select>';
    return '<h3>Starting standings preview</h3><p class="ps-note">'+p.published_weeks+' / '+p.required_weeks+
      ' regular-season weeks published. Seed order uses season points, correct picks, weekly wins, head-to-head and lowest average tiebreaker Δ.</p>'+
      (hasTie?'<p class="notice">Players still tied after all five rules share a rank. Choose their playoff seeds within the tied group when you lock the season.</p>':'')+
      '<div class="tablewrap"><table class="table ps-table"><thead><tr><th>Seed</th><th>Member</th><th>Reg. pts</th><th>Playoff start</th></tr></thead><tbody>'+
      p.rows.map(r=>'<tr><td>'+(r.tie_count>1?'T':'#')+r.seed+'</td><td>'+window.MemberNames.marker(r)+esc(r.display_name)+
        '</td><td>'+fmt(r.points)+'</td><td>'+(r.tie_count>1?choices(r):'<b>+'+fmt(seedBonus(r.seed))+'</b>')+'</td></tr>').join('')+
      '</tbody></table></div><p class="ps-note">'+(ready?'You can start the private draft now. Any saved questions will carry over.':'Publish all regular-season weeks and confirm the eight players to start.')+'</p>'+
      (ready?window.PlayoffSchedule.fields(latest.calendar.find(c=>c.round_number===1),$('psPreparation')?.dataset.tie||'Total points in the featured game?'):'')+
      button('Lock standings & start private draft','start',ready?'':'disabled',false);
  }
  async function beginCorrection(wid) {
    const data=await load(currentSeason(),wid,true),qs=await db('questions?week_id=eq.'+wid+'&select=*&order=position.asc');
    correction={weekId:wid,data,questions:qs};
    let editor=$('postseasonCorrection');if(!editor){editor=document.createElement('section');editor.id='postseasonCorrection';editor.className='card';$('playoffBox').prepend(editor);}
    editor.innerHTML='<h2>Correct '+esc(data.current.round.label)+'</h2><p>Review the new standings before saving. If a later round exists, an explicit rebuild is required.</p>'+qs.filter(q=>q.counts_for_score!==false).map(q=>'<label for="psCorrection'+q.id+'">'+esc(q.prompt)+'</label><select id="psCorrection'+q.id+'" data-ps-question="'+q.id+'">'+q.answer_options.map((v,i)=>'<option value="'+i+'" '+(JSON.stringify(v)===JSON.stringify(q.result)?'selected':'')+'>'+esc(typeof v==='string'?v:JSON.stringify(v))+'</option>').join('')+'</select>').join('')+'<label for="psCorrectionActual">Actual tiebreaker</label><input id="psCorrectionActual" type="number" step="any" value="'+attr(data.current.week.tiebreaker_result??'')+'"><div class="ps-actions">'+button('Preview correction','preview-correction')+button('Cancel','cancel-correction')+'</div><div id="postseasonCorrectionPreview"></div>';
    editor.scrollIntoView({block:'start',behavior:'smooth'});
  }
  function copyText(data=latest) {
    const c=data?.current;if(!c)return 'Playoffs have not started.';
    const lines=['🏆 PICK’EM PLAYOFFS',c.round.label.toUpperCase(),c.round.participants_before+' ENTERED — TOP '+c.round.participants_after+' '+(c.round.participants_after===1?'WINS':'ADVANCE'),c.round.status==='finalized'?'FINAL':'PROVISIONAL',''];
    const metrics=standings(data,c),boundary=cutPosition(c);
    c.rows.forEach((r,i)=>{
      if(i===boundary.index)lines.push(boundary.tied?'— TIED AT THE CUT —':'— CUT LINE —');
      const {bonus,weekly,movement}=metrics[i];
      lines.push(fmt(r.cumulative_after)+' pts · '+(r.tied?'T':'#')+r.round_rank+' '+r.display_name+' '+window.PlayoffRace.movementText(movement),
        '   This week +'+fmt(weekly)+' • Starting bonus +'+fmt(bonus)+' • Seed #'+r.seed);
    });
    return lines.join('\n');
  }
  async function refreshAfterAction() {
    await loadData();await load(currentSeason(),null,true);renderHome();
    if(!$('commissioner').classList.contains('hidden'))await window.renderCommissioner();
    if(!$('playoffs').classList.contains('hidden'))await renderPage();
  }
  async function handle(action,b) {
    if(action==='calendar'){showPage('seasoncalendar',document.querySelector('[data-page="seasoncalendar"]'));return;}
    if(action==='playoffs'){showPage('playoffs',$('playoffsNav'));return;}
    if(action==='history'){openHistoryWeek(b.dataset.week);return;}
    if(action==='refresh'){await renderPage();return;}
    if(action==='preview-start'){preview=await act('preview_start');$('postseasonStartPreview').innerHTML=startPreviewHtml(preview);return;}
    if(action==='start'){
      if(!preview)return;
      const tied_seeds={};
      for(const choice of $('postseasonStartPreview').querySelectorAll('[data-tied-player]')){
        if(!choice.value || Object.values(tied_seeds).includes(Number(choice.value))){
          choice.focus();
          throw new Error('Choose a different seed for each tied player.');
        }
        tied_seeds[choice.dataset.tiedPlayer]=Number(choice.value);
      }
      if($('psPreparation')?.dataset.dirty==='true')throw Error('Save the playoff questions before starting this round.');
      const plan=window.PlayoffSchedule.read($('postseasonStartPreview'));
      if(!confirm('Freeze regular-season standings, award the 10/8/7/5/4/3/2/0 starting bonuses and create the private playoff draft?'))return;
      await act('start',{...plan,revision:preview.revision,tied_seeds});preview=null;await refreshAfterAction();return;
    }
    if(action==='create-round'){
      const plan=window.PlayoffSchedule.read($('psNextRound'));
      if(!confirm('Create '+plan.name+' with a '+stamp(plan.lock_at)+' deadline? Questions stay private until release.'))return;
      await act('create_round',plan);step=0;await refreshAfterAction();return;
    }
    if(action==='save-tiebreaker'){
      const value=$('psActual').value;if(value===''||!Number.isFinite(Number(value)))throw new Error('Enter the actual tiebreaker number.');
      await db('weeks?id=eq.'+week.id,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({tiebreaker_result:Number(value)})});cache.clear();await refreshAfterAction();return;
    }
    if(action==='preview-round'){
      const current=await act('preview_round',{week_id:week.id});preview=current;
      const data=await load(currentSeason(),week.id,true);
      $('postseasonRoundPreview').innerHTML=raceTable(data,current)+(current.ready?button('Finalize round · '+(current.round.participants_after===1?'crown champion':'eliminate 2'),'finalize','',false):'<p class="notice">'+(current.schedule_pending?'Semifinals continue through '+date(current.ends_on)+'. Finalize from '+stamp(current.finalize_not_before)+'.':'Enter all scored results and the actual tiebreaker, then calculate again.')+'</p>');return;
    }
    if(action==='finalize'){
      if(!preview?.revision)return;if(!confirm('Finalize these standings? The cut becomes official and eliminated members’ championship totals freeze.'))return;
      await act('finalize',{week_id:preview.week.id,revision:preview.revision});preview=null;await refreshAfterAction();return;
    }
    if(action==='edit-correction'){
      showPage('playoffs',$('playoffsNav'));await renderPage();await beginCorrection(b.dataset.week);return;
    }
    if(action==='cancel-correction'){$('postseasonCorrection')?.remove();correction=null;return;}
    if(action==='preview-correction'){
      if(!correction)return;const results={};
      $('postseasonCorrection').querySelectorAll('[data-ps-question]').forEach(select=>{const q=correction.questions.find(q=>q.id===select.dataset.psQuestion);results[q.id]=q.answer_options[Number(select.value)];});
      const raw=$('psCorrectionActual').value;if(raw===''||!Number.isFinite(Number(raw)))throw new Error('Enter a valid actual tiebreaker.');
      const p=await act('preview_correction',{week_id:correction.weekId,results,tiebreaker_result:Number(raw)});
      correction.payload={week_id:correction.weekId,results,tiebreaker_result:Number(raw),revision:p.revision};correction.preview=p;
      $('postseasonCorrectionPreview').innerHTML=raceTable(correction.data,{...correction.data.current,week:{...correction.data.current.week,tiebreaker_result:Number(raw)},round:{...p.round,status:'live'},rows:p.rows})+(p.rebuild_required?'<div class="notice">A later round exists. Rebuilding removes every later playoff round, including its picks and results. You will recreate those cards with the corrected survivors.</div>':'')+button(p.rebuild_required?'Rebuild playoffs from this round':'Save corrected standings','apply-correction','',false);return;
    }
    if(action==='apply-correction'){
      if(!correction?.payload)return;
      let confirmation;
      if(correction.preview.rebuild_required){confirmation=prompt('Type REBUILD PLAYOFFS FROM THIS ROUND to invalidate every later round and apply this correction.');if(confirmation!=='REBUILD PLAYOFFS FROM THIS ROUND')return;}
      else if(!confirm('Save these corrected results and recalculate this round’s survivors?'))return;
      await act('correct',{...correction.payload,confirmation});correction=null;$('postseasonCorrection')?.remove();await refreshAfterAction();return;
    }
    if(action==='reset'){
      const confirmation=prompt('This resets the entire postseason and unlocks regular-season corrections. Type RESET ALL PLAYOFFS to continue.');if(confirmation!=='RESET ALL PLAYOFFS')return;
      await act('reset',{confirmation});await refreshAfterAction();return;
    }
    if(action==='copy'){
      const text=copyText(await load(currentSeason(),null,true));
      try{await navigator.clipboard.writeText(text);b.textContent='Copied';}catch{const box=$('playoffCopyFallback');box.hidden=false;box.value=text;box.focus();box.select();}return;
    }
  }
  document.addEventListener('click',event=>{
    const b=event.target.closest('[data-ps-action]');if(!b||b.disabled)return;
    b.disabled=true;handle(b.dataset.psAction,b).catch(e=>alert(e.message||'Couldn’t complete that action.')).finally(()=>{b.disabled=false;});
  });
  document.addEventListener('submit',async event=>{
    const form=event.target;if(!form.matches('[data-ps-calendar]'))return;event.preventDefault();
    const submit=form.querySelector('button');submit.disabled=true;
    try{
      const slot=Number(form.dataset.psCalendar),plan=window.PlayoffSchedule.read(form);
      await act('save_calendar',{slot,...plan});
      await renderCalendar();
      const row=$('psSlot'+slot);
      if(row){
        row.open=true;
        row.querySelector('form')?.insertAdjacentHTML('beforeend','<p role="status">Schedule saved.</p>');
        row.scrollIntoView({block:'nearest'});
      }
    }catch(e){alert(e.message||'Couldn’t save the week.');}finally{submit.disabled=false;}
  });
  const oldShow=window.showPage;
  window.showPage=function(id){const out=oldShow.apply(this,arguments);if(id==='playoffs')renderPage();if(id==='seasoncalendar')renderCalendar();return out;};
  const oldCommissioner=window.renderCommissioner;
  window.renderCommissioner=async function(){const out=await oldCommissioner.apply(this,arguments);try{await renderCommissioner();}catch{$('commissionerBox')?.insertAdjacentHTML('afterbegin','<div class="notice">Season calendar is unavailable. Reopen Commissioner to retry.</div>');}return out;};
  const oldHome=window.renderHome;
  window.renderHome=function(){const out=oldHome.apply(this,arguments);load().then(data=>{
    $('postseasonHome')?.remove();if(!data||data.settings.status==='scheduled')return;
    const card=document.createElement('div');card.id='postseasonHome';card.innerHTML=personal(data)+button('Open playoff race','playoffs','',false);$('home').prepend(card);
  }).catch(()=>{});return out;};
  const oldPicks=window.renderPicks;
  window.renderPicks=function(){const out=oldPicks.apply(this,arguments);$('postseasonPicksNotice')?.remove();if(week?.phase==='playoff')load().then(data=>{
    const e=member(data),note=document.createElement('div');note.id='postseasonPicksNotice';note.className='notice';
    note.textContent=e?.status==='active'?'Playoff card: every correct scored pick adds 1 championship point.':'Picks for fun: your championship total is frozen, but you can still pick with the league until lock.';$('picks').prepend(note);
  }).catch(()=>{});return out;};
  const oldProfile=window.renderPlayerProfile;
  window.renderPlayerProfile=async function(id){const out=await oldProfile.apply(this,arguments);try{const data=await load();$('postseasonProfile')?.remove();if(data?.settings.status!=='scheduled'&&member(data,id))$('playerBox').insertAdjacentHTML('beforeend','<div id="postseasonProfile">'+personal(data,id)+'</div>');}catch{}return out;};
  const oldStandings=window.renderStandings;
  window.renderStandings=async function(){
    const out=await oldStandings.apply(this,arguments);
    try{
      const data=await load();
      if(!data?.settings.frozen_at)return out;
      const box=$('standingsBox'),copyButton=$('copySeasonStandingsBtn');
      const chart=[...box.querySelectorAll('.card')].find(c=>c.querySelector('.eyebrow')?.textContent==='SEASON MOVEMENT');
      const titleHistory=box.querySelector('#championshipHistoryBox');
      const winner=data.entries.find(e=>e.seed===1);
      box.innerHTML='<div id="psStandingsLive">'+raceTable(data)+'</div>'+
        '<section class="card ps-frozen"><div class="eyebrow">FINAL REGULAR SEASON STANDINGS</div>'+
        '<h2>Regular-season champion: '+esc(winner?.display_name||'')+'</h2>'+
        '<table class="table ps-archive"><thead><tr><th>Score</th><th>Player</th><th>Starting bonus</th></tr></thead><tbody>'+
        data.entries.map(e=>'<tr><td><strong>'+fmt(e.regular_season_points)+'</strong></td><td>#'+e.seed+' '+
          window.MemberNames.marker(e)+esc(e.display_name)+'</td><td>+'+fmt(e.starting_bonus??seedBonus(e.seed))+'</td></tr>').join('')+
        '</tbody></table></section>';
      if(chart)box.append(chart);
      if(titleHistory)box.append(titleHistory);
      if(copyButton)box.querySelector('.ps-frozen').append(copyButton);
    }catch(error){console.debug('Playoff standings unavailable',error);}
    return out;
  };
  async function refreshStandings(){
    const host=$('psStandingsLive');
    if(!host||document.hidden||!session||$('standings').classList.contains('hidden'))return;
    try{
      const data=await load(currentSeason(),null,true);
      if(!data||host!==$('psStandingsLive'))return;
      if(!data.settings.frozen_at){window.renderStandings();return;}
      const markup=raceTable(data);
      if(host.innerHTML!==markup)host.innerHTML=markup;
    }catch(error){console.debug('Playoff standings refresh failed',error);}
  }
  setInterval(refreshStandings,20000);
  document.addEventListener('visibilitychange',refreshStandings);
  const oldStats=window.renderStats;
  window.renderStats=async function(){const out=await oldStats.apply(this,arguments);try{const data=await load();$('postseasonStats')?.remove();if(data&&data.settings.status!=='scheduled')$('statsBox').insertAdjacentHTML('beforeend','<div id="postseasonStats">'+personal(data,$('statsViewSelect')?.value==='league'?session.user.id:$('statsViewSelect')?.value)+'</div>');}catch{}return out;};
  setInterval(()=>{if(!document.hidden&&session&&!$('playoffs').classList.contains('hidden')&&!correction)renderPage();},20000);
  async function createRegularWeek(payload={}) {
    if(profile?.role!=='commissioner') throw new Error('Commissioner access required.');
    if(!payload.name || !payload.lock_at) throw new Error('Choose the new week name and lock time.');
    const result=await rpc('commissioner_start_regular_week',{
      p_season_id:currentSeason(),
      p_name:payload.name,
      p_lock_at:payload.lock_at,
      p_tiebreaker_prompt:payload.tiebreaker_prompt||null
    });
    cache.clear();
    await refreshAfterAction();
    return result;
  }

  window.Postseason={load,raceTable,personal,badge,copyText,live,renderCommissioner,createNext:createRegularWeek,gamedayHtml:data=>personal(data)+raceTable(data)};
  // The original login boot may finish while the extension scripts are loading.
  if(session&&week) window.renderHome();
})();
