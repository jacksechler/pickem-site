// Read-only championship presentation. All competitive values come from the final-round snapshot.
(function(root, factory){
  const api = factory(typeof module === 'object' && module.exports ? require('./member_names.js') : root.MemberNames);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChampionshipScoreboard = api;
})(typeof window === 'undefined' ? globalThis : window, function(members){
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
  const number = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const show = value => value == null ? '—' : escape(value);
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function answer(value){
    if (value == null) return 'No pick';
    if (typeof value !== 'object') return String(value);
    return String(value.label ?? value.name ?? value.display_name ?? value.value ?? JSON.stringify(value));
  }
  function schedule(data){
    const round = (data.calendar || []).find(slot => Number(slot.round_number) === 4);
    if (!round?.starts_on || !round.ends_on) return '';
    const start = new Date(round.starts_on+'T12:00:00Z'), end = new Date(round.ends_on+'T12:00:00Z');
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || end < start) return '';
    const format = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric', timeZone:'America/New_York'});
    return format.formatRange ? format.formatRange(start,end) : format.format(start)+' – '+format.format(end);
  }
  function lockTime(value){
    const instant = new Date(value);
    if (!value || !Number.isFinite(+instant)) return '';
    return new Intl.DateTimeFormat('en-US', {weekday:'short',hour:'numeric',minute:'2-digit',timeZone:'America/New_York',timeZoneName:'short'}).format(instant);
  }
  function matchup(model,state,forecast){
    const data = model.postseason, current = data.current, odds = forecast?.titleOdds || {};
    const players = state.finalists.map(row => {
      const entry = data.entries?.find(e => e.user_id === row.user_id);
      const profile = model.members?.find(m => m.id === row.user_id);
      const name = profile?.name || row.display_name || entry?.display_name || 'Finalist';
      const chance = forecast?.kind === 'estimate' ? number(odds[row.user_id]) : null;
      const guess = state.locked ? number(row.round_tiebreaker_answer) : null;
      return {id:row.user_id, name, color:members.color({id:row.user_id,name,username:profile?.username}), short:name.trim().split(/\s+/)[0], seed:number(row.seed ?? entry?.seed),
        score:state.locked ? number(row.round_correct) ?? number(row.cumulative_after) : 0,
        guess, chance:chance != null && chance>=0 && chance<=100 ? chance : null};
    }).sort((a,b) => (a.seed ?? 99)-(b.seed ?? 99) || String(a.id).localeCompare(String(b.id)));
    if (players.length===2 && players[0].short===players[1].short) players.forEach(p => { p.short = p.name; });
    const champion = state.kind === 'official' ? players.find(p => p.id===state.champion?.user_id) : null;
    const actual = state.locked ? number(current.week?.tiebreaker_result) : null;
    return {players, champion, actual};
  }
  function headline(state,players,champion,actual){
    const [a,b] = players;
    if (champion) {
      if (a.score!=null && a.score===b.score && actual!=null) {
        const distance = p => p.guess==null ? Infinity : Math.abs(p.guess-actual);
        return champion.short+(distance(a)===distance(b) ? ' wins on the higher seed' : ' wins on the tiebreaker');
      }
      return champion.short+' wins the championship';
    }
    if (!state.locked) return 'Both finalists start at zero';
    if (a.score==null || b.score==null) return 'Waiting for verified scores';
    if (state.decided===0) return 'Waiting for the first result';
    if (a.score===b.score) return state.remaining===0 ? (actual==null ? 'Tied on points · tiebreaker pending' : 'Tied on points · awaiting confirmation') : 'All square';
    const leader = a.score>b.score ? a : b;
    return leader.short+' leads by '+Math.abs(a.score-b.score);
  }
  function side(player,index,champion){
    const won = champion?.id===player.id;
    return '<div class="finals-side finals-side-'+index+'"><span class="finals-seed"><i aria-hidden="true"></i>'+
      (player.seed==null ? 'Finalist' : 'No. '+player.seed+' seed')+'</span><h2>'+escape(player.name)+'</h2>'+
      '<strong class="finals-points" aria-label="'+escape(player.name)+' finals points">'+show(player.score)+'</strong>'+
      '<span class="finals-unit">'+(won ? 'League champion' : 'Finals points')+'</span></div>';
  }
  function probability(players,state){
    const [a,b] = players, complete = state.kind==='official' || (state.locked && state.totalQuestions>0 && state.remaining===0);
    const title = complete ? 'Final pick accuracy' : 'Win probability';
    const metric = p => complete ? (state.totalQuestions>0 && p.score!=null ? 100*p.score/state.totalQuestions : null) : p.chance;
    const [av,bv] = players.map(metric);
    const format = n => n == null ? '—' : Number(n.toFixed(1))+'%';
    const both = av!=null && bv!=null;
    let graphic = '';
    if (!complete && both && av+bv>0) {
      graphic='<div class="finals-odds-bar" aria-hidden="true"><i style="width:'+100*av/(av+bv)+'%"></i></div>';
    }
    return '<section class="finals-card"><div class="finals-card-head"><h3>'+title+'</h3>'+
      (!complete && both ? '<span class="finals-micro">Estimate</span>' : '')+'</div>'+
      '<div class="finals-chances">'+[a,b].map((p,i)=>'<div><span class="finals-player-label"><i class="finals-dot-'+i+'"></i>'+escape(p.short)+'</span>'+
      '<b>'+format(i?bv:av)+'</b></div>').join('')+'</div>'+graphic+
      (!complete && !both ? '<small class="finals-note">Forecast unavailable</small>' : '')+'</section>';
  }
  function tiebreaker(current,state,players,actual){
    const prompt = current.week?.tiebreaker_prompt || 'Closest guess wins';
    return '<section class="finals-card"><div class="finals-card-head"><h3>Tiebreaker</h3>'+
      '<span class="finals-micro">'+(!state.locked?'Opens at lock':actual==null?'Actual pending':'Actual · '+show(actual))+'</span></div>'+
      '<p class="finals-question">'+escape(prompt)+'</p>'+
      (state.locked ? '<div class="finals-guesses">'+players.map((p,i)=>
        '<span><i class="finals-dot-'+i+'"></i>'+escape(p.short)+' <b>'+ (p.guess==null?'No entry':show(p.guess))+'</b>'+(actual!=null&&p.guess!=null?'<small>('+Math.abs(p.guess-actual)+' away)</small>':'')+'</span>').join('')+'</div>' :
        '<small class="finals-note">Finalists’ guesses appear at lock.</small>')+
      '<small class="finals-note">Closest guess wins. Equal distance goes to the higher seed.</small></section>';
  }
  function comparison(players,state,picks){
    if (!state.locked) return '<section class="finals-card finals-compare"><h3>Pick comparison</h3><p>Answers stay private until the championship card locks.</p></section>';
    if (!Array.isArray(picks) || (state.totalQuestions!=null && picks.length!==state.totalQuestions))
      return '<section class="finals-card finals-compare"><h3>Pick comparison</h3><p>Pick details are currently unavailable.</p></section>';
    const finished = state.kind==='official' || state.remaining===0;
    const featured = q => q.split && (finished || !q.decided);
    const count=picks.filter(featured).length;
    const tabs='<fieldset class="finals-filters"><legend class="finals-sr">Show picks</legend>'+
      [['splits',finished?'Split picks':'Remaining splits',count],['all','Full card',picks.length]].map(([value,caption,n])=>
        '<label><input type="radio" name="finals-filter" value="'+value+'"'+(value===(finished?'all':'splits')?' checked':'')+'>'+
        '<span>'+caption+' <b>'+n+'</b></span></label>').join('')+'</fieldset>';
    const rows=picks.map(q=>{
      const choices=players.map((p,i)=>{
        const value=q.answers[p.id], correct=q.decided && value!=null && same(value,q.result);
        return '<td class="finals-choice"><span class="finals-mobile-name"><i class="finals-dot-'+i+'"></i>'+escape(p.short)+'</span><b>'+escape(answer(value))+'</b>'+
          (correct?'<span class="finals-check" aria-label="Correct">✓</span>':'')+'</td>';
      }).join('');
      return '<tr'+(featured(q)?' data-featured':'')+'><th scope="row"><small>'+escape(q.sport)+'</small><b>'+escape(q.prompt)+'</b></th>'+choices+
        '<td class="finals-outcome">'+(q.decided?'<small>Result</small><b>'+escape(answer(q.result))+'</b>':'<span>Pending</span>')+'</td></tr>';
    }).join('');
    return '<section class="finals-card finals-compare"><div class="finals-table-head"><h3>Pick comparison</h3>'+tabs+'</div>'+
      (!count?'<p class="finals-no-splits">'+(finished?'Both finalists picked the same answers.':'No remaining picks separate the finalists.')+'</p>':'')+
      (picks.length?'<table class="finals-pick-table"><thead><tr><th scope="col">Matchup</th>'+
        players.map((p,i)=>'<th scope="col"><i class="finals-dot-'+i+'"></i>'+escape(p.short)+'</th>').join('')+
        '<th scope="col">Result</th></tr></thead><tbody>'+rows+'</tbody></table>':'<p class="finals-note">No scored questions on this card yet.</p>')+'</section>';
  }
  function render(model,state,forecast,picks){
    if (state.finalists?.length!==2) return '';
    const data=model.postseason,current=data.current;
    const {players,champion,actual}=matchup(model,state,forecast);
    const official=!!champion;
    const status=official?'Official final':!state.locked?'Before lock':state.remaining===0?'Awaiting final':'Live';
    const dates=schedule(data), deadline=lockTime(current.week?.lock_at);
    const progress=state.decided!=null && state.totalQuestions!=null;
    const marker=progress && state.totalQuestions>0 ? Math.max(0,Math.min(100,100*state.decided/state.totalQuestions)) : 0;
    const blackSide=players.findIndex(player=>player.color==='#000000');
    const contrast=blackSide<0?'':' data-black-side="'+blackSide+'"';
    return '<div class="finals-shell"'+contrast+' style="--f-a:'+players[0].color+';--f-b:'+players[1].color+'" data-finals-week="'+escape(state.weekId)+'" data-finals-phase="'+(state.remaining===0?'finished':'open')+'">'+
      '<header class="finals-title"><div><div class="finals-series"><i aria-hidden="true"></i>Pick’em postseason</div><h1>Championship</h1></div>'+
      (dates?'<span class="finals-dates">'+escape(dates)+'</span>':'')+'</header>'+
      '<section class="finals-board" aria-label="Championship scoreboard"><div class="finals-board-top">'+
      '<div class="finals-network"><img src="ltspn-logo.png" width="66" height="16" alt="LTSPN"><span>Finals week</span></div>'+
      '<div class="finals-status" data-live="'+(status==='Live')+'"><i aria-hidden="true"></i>'+escape(status)+'</div></div>'+
      '<div class="finals-arena">'+side(players[0],0,champion)+
      '<div class="finals-center" aria-hidden="true"><img src="playoff-assets/championship-cup.svg" alt="" width="124" height="112"></div>'+
      side(players[1],1,champion)+'</div>'+
      '<div class="finals-strip"><strong>'+escape(headline(state,players,champion,actual))+'</strong><span>'+
      (!state.locked?(deadline?'Locks '+escape(deadline):'Awaiting lock'):progress?
        '<b>'+state.decided+' of '+state.totalQuestions+'</b> scored'+(state.remaining>0?' · '+state.remaining+' left':''):'Awaiting scoring details')+
      '</span></div><div class="finals-progress" aria-hidden="true"><i style="width:'+marker+'%"></i></div></section>'+
      (state.mathematical && !official ? '<p class="finals-clinch">The lead is out of reach on points. Official result pending.</p>':'')+
      '<div class="finals-info">'+probability(players,state)+tiebreaker(current,state,players,actual)+'</div>'+
      comparison(players,state,picks)+'</div>';
  }
  return {render};
});
