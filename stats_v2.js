// Standings + league/player stats upgrade.
(() => {
  let statsView = 'league';

  const n = v => Number(v || 0);
  const fmt = v => n(v).toFixed(1).replace(/\.0$/, '');
  const pct = (correct,total) => total ? (correct / total * 100) : 0;

  async function loadPublishedData(){
    const [profiles, weeks, scores] = await Promise.all([
      db('profiles?select=id,display_name,username,role'),
      db('weeks?phase=eq.regular&status=eq.published&select=id,number,name,published_at,status,season_id,tiebreaker_result&order=number.asc'),
      db('week_scores?select=*,weeks!inner(phase)&weeks.phase=eq.regular')
    ]);
    const table=window.SeasonStandings.build(weeks,scores,typeof week==='undefined'?null:week?.season_id);
    return {profiles,...table};
  }

  function explainTies(order,nameOfId) {
    const host=typeof document!=='undefined' && document.getElementById('seasonTieNotes');
    if(!host)return;
    const lines=[];
    for(let i=1;i<order.length;i++){
      const a=order[i-1], b=order[i];
      if(a.total!==b.total)continue;
      const pair=fmt(a.total)+' points · '+nameOfId(a.id);
      if(a.rank===b.rank){
        lines.push(pair+' and '+nameOfId(b.id)+' share #'+a.rank+' after all five rules.');
        continue;
      }
      let reason;
      if(a.correct!==b.correct)reason='correct picks ('+a.correct+' to '+b.correct+')';
      else if(a.wins!==b.wins)reason='weekly wins ('+a.wins+' to '+b.wins+')';
      else if(a.headToHead!==b.headToHead)reason='head-to-head record ('+a.ahead+'–'+a.behind+'–'+a.draws+' vs. '+b.ahead+'–'+b.behind+'–'+b.draws+')';
      else {
        const delta=p=>p.averageDelta==null?'no valid guesses':Number(p.averageDelta.toFixed(4));
        reason='lower average Δ ('+delta(a)+' vs. '+delta(b)+')';
      }
      lines.push(pair+' ranks ahead of '+nameOfId(b.id)+' on '+reason+'.');
    }
    host.textContent=lines.join(String.fromCharCode(10));
    host.hidden=!lines.length;
  }

  function profileName(p){ return window.MemberNames?.full(p)||p?.display_name||p?.username||'Player'; }

  window.renderStandings = async function(){
    if(!session) return;
    const box = el('standingsBox');
    if(!box) return;
    explainTies([]);
    box.innerHTML = '<div class="muted">Loading standings…</div>';
    try{
      const {profiles,weeks,scores,current,previousRank,history:rankHistory} = await loadPublishedData();
      if(!weeks.length || !scores.length){
        box.innerHTML = '<h2>No published scores yet</h2><p class="muted">Season standings appear after the first week is scored and published.</p>';
        window.ChampionshipHistory?.render({profiles,weeks,scores},box);
        return;
      }

      const latestWeek = weeks[weeks.length-1];
      const nameOfId = id => profileName(profiles.find(p=>p.id===id));
      const currentIds = current.map(p=>p.id);
      explainTies(current,nameOfId);
      const movementHtml = (id,currentRank) => {
        if(weeks.length<2 || !previousRank[id]) return '<span class="muted">—</span>';
        const move = previousRank[id]-currentRank;
        if(move>0) return '<span style="color:var(--green);font-weight:950">↑ '+move+'</span>';
        if(move<0) return '<span style="color:var(--red);font-weight:950">↓ '+Math.abs(move)+'</span>';
        return '<span class="muted" style="font-weight:850">—</span>';
      };

      let h = '<div class="notice"><b>Season standings</b><div class="muted">Through '+
        esc(latestWeek.name||('Week '+latestWeek.number))+'. Starting bonuses are projected from the current playoff seeds.</div></div>';
      h += '<div class="season-score-list">';
      current.forEach(row=>{
        const {id,rank,last,bracket,correct,questions}=row;
        const player=profiles.find(p=>p.id===id);
        const seasonPct=questions ? correct/questions*100 : 0;
        const weekPoints=last?.total_points;
        const weekLabel = weekPoints==null?'—':(Number(weekPoints)>0?'+':'')+fmt(weekPoints);
        const seed = rank;
        const bonus = window.PlayoffRaceModel.seedBonus(seed);
        h += '<div class="card season-score-row">'+
          '<div class="season-score"><strong>'+fmt(row.total)+'</strong><small>Season pts</small></div>'+
          '<div class="season-member"><b>'+(row.shared?'T':'#')+rank+' '+window.MemberNames.marker(player)+'<span>'+esc(profileName(player))+'</span></b>'+
          '<small>'+seasonPct.toFixed(1)+'% correct' + (last?.placement?' · Finished #'+last.placement+' in Week '+latestWeek.number:'')+'</small>'+
          (bracket?'<small>CFP bracket '+(bracket>0?'+':'')+fmt(bracket)+' pts</small>':'')+'</div>'+
          '<div><small>Week '+latestWeek.number+' pts</small><b>'+weekLabel+'</b></div>'+
          '<div><small>Movement</small><b>'+movementHtml(id,rank)+'</b></div>'+
          '<div><small>Starting bonus</small>'+(row.shared?'<b>Pending</b>':'<b title="Projected seed #'+seed+'">+'+bonus+'</b>')+'</div>'+
          '</div>';
      });
      h += '</div>';

      const colorOf=Object.fromEntries(profiles.map(p=>[p.id,window.MemberNames.color(p)]));
      const W=760,H=390,L=44,R=22,T=24,B=58;
      const PW=W-L-R, PH=H-T-B;
      const xAt = i => weeks.length===1 ? L+PW/2 : L+(i/(weeks.length-1))*PW;
      const yAt = rank => T+((rank-1)/Math.max(currentIds.length-1,1))*PH;

      let svg = '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Season movement chart" style="display:block;width:100%;min-width:650px;height:auto">';
      for(let rank=1;rank<=currentIds.length;rank++){
        const y=yAt(rank);
        svg += '<line x1="'+L+'" y1="'+y+'" x2="'+(W-R)+'" y2="'+y+'" stroke="currentColor" opacity="0.10" stroke-width="1"/>'+
               '<text x="8" y="'+(y+5)+'" fill="currentColor" opacity="0.6" font-size="13" font-weight="800">#'+rank+'</text>';
      }
      weeks.forEach((w,i)=>{
        const x=xAt(i);
        svg += '<line x1="'+x+'" y1="'+T+'" x2="'+x+'" y2="'+(H-B)+'" stroke="currentColor" opacity="0.06" stroke-width="1"/>'+
               '<text x="'+x+'" y="'+(H-18)+'" text-anchor="middle" fill="currentColor" opacity="0.65" font-size="13" font-weight="800">W'+w.number+'</text>';
      });

      currentIds.forEach(id=>{
        const hist=rankHistory[id];
        const pts=[];
        hist.forEach((rank,i)=>{ if(rank) pts.push(xAt(i)+','+yAt(rank)); });
        if(pts.length){
          svg += window.MemberNames.chartLine(colorOf[id],4,'points',pts.join(' '));
          hist.forEach((rank,i)=>{
            if(!rank) return;
            const x=xAt(i), y=yAt(rank);
            svg += '<circle cx="'+x+'" cy="'+y+'" r="5.5" fill="'+colorOf[id]+'" stroke="var(--card)" stroke-width="2"><title>'+esc(nameOfId(id))+' · Week '+weeks[i].number+' · #'+rank+'</title></circle>';
          });
        }
      });
      svg += '</svg>';

      const legend = currentIds.map(id=>
        '<div style="display:flex;align-items:center;gap:8px;min-width:0">'+
          '<span class="rank-team-swatch" style="'+window.MemberNames.teamStyle({id,name:nameOfId(id)})+'"></span>'+
          '<span style="font-size:13px;font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(nameOfId(id))+'</span>'+
        '</div>'
      ).join('');

      h += '<div class="card" style="margin-top:18px;padding:18px">'+
        '<div class="eyebrow">SEASON MOVEMENT</div>'+
        '<h2 style="margin:4px 0 4px">Rank Tracker</h2>'+
        '<div class="muted" style="margin-bottom:12px">Cumulative season rank after every published week. #1 is best.</div>'+
        '<div style="overflow-x:auto;-webkit-overflow-scrolling:touch">'+svg+'</div>'+
        '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px 14px;margin-top:12px">'+legend+'</div>'+
      '</div>';

      box.innerHTML = h;
      // The history chart is reconstructed from the same finalized weekly scores.
      // It runs in a worker so the standings page remains responsive on phones.
      window.ChampionshipHistory?.render({profiles,weeks,scores},box);
    }catch(e){
      console.error(e);
      box.innerHTML = '<div class="notice">Standings unavailable.</div>';
    }
  };

  window.setStatsView = function(value){
    statsView = value || 'league';
    renderStats();
  };

  function selectorHtml(profiles){
    const players = [...profiles].sort((a,b) => profileName(a).localeCompare(profileName(b)));
    return '<div class="card"><label style="margin-top:0">View stats for</label><select id="statsViewSelect" onchange="setStatsView(this.value)">' +
      '<option value="league" '+(statsView==='league'?'selected':'')+'>League Overview</option>' +
      players.map(p => '<option value="'+p.id+'" '+(statsView===p.id?'selected':'')+'>'+esc(profileName(p))+'</option>').join('') +
      '</select></div>';
  }

  function leagueStatsHtml(profiles,weeks,scores,rank){
    const totalCorrect = scores.reduce((a,s)=>a+n(s.correct_count),0);
    const totalQuestions = scores.reduce((a,s)=>a+n(s.question_count),0);
    const totalPoints = scores.reduce((a,s)=>a+n(s.total_points),0);
    const perfect = scores.filter(s=>n(s.question_count)>0 && n(s.correct_count)===n(s.question_count)).length;
    const unicorns = scores.reduce((a,s)=>a+n(s.unicorn_count),0);
    const upsets = scores.reduce((a,s)=>a+n(s.upset_count),0);
    const longest = Math.max(0,...scores.map(s=>n(s.opening_streak)));
    const avgWeekPts = scores.length ? totalPoints/scores.length : 0;
    const bestScore = scores.length ? [...scores].sort((a,b)=>n(b.total_points)-n(a.total_points))[0] : null;
    const names = Object.fromEntries(profiles.map(p=>[p.id,profileName(p)]));
    const weekMap = Object.fromEntries(weeks.map(w=>[w.id,w]));

    const playerRows = profiles.map(p => {
      const ps = scores.filter(s=>s.user_id===p.id);
      const correct = ps.reduce((a,s)=>a+n(s.correct_count),0);
      const q = ps.reduce((a,s)=>a+n(s.question_count),0);
      return {
        p, points:ps.reduce((a,s)=>a+seasonPoints(s),0), correct, q,
        wins:ps.filter(s=>n(s.placement)===1).length,
        perfect:ps.filter(s=>n(s.question_count)>0&&n(s.correct_count)===n(s.question_count)).length,
        unicorns:ps.reduce((a,s)=>a+n(s.unicorn_count),0),
        upsets:ps.reduce((a,s)=>a+n(s.upset_count),0)
      };
    }).filter(r=>r.q>0).sort((a,b)=>rank[a.p.id]-rank[b.p.id]);

    let h = '<div class="grid three">' +
      '<div class="card"><div class="muted">League Pick Rate</div><div class="big">'+pct(totalCorrect,totalQuestions).toFixed(1)+'%</div></div>' +
      '<div class="card"><div class="muted">Total Correct Picks</div><div class="big">'+totalCorrect+'</div><div class="mini">'+totalQuestions+' total picks</div></div>' +
      '<div class="card"><div class="muted">Points Awarded</div><div class="big">'+fmt(totalPoints)+'</div></div>' +
      '<div class="card"><div class="muted">Published Weeks</div><div class="big">'+weeks.length+'</div></div>' +
      '<div class="card"><div class="muted">Perfect Rounds</div><div class="big">'+perfect+'</div></div>' +
      '<div class="card"><div class="muted">Unicorns</div><div class="big">'+unicorns+'</div></div>' +
      '<div class="card"><div class="muted">Upsets</div><div class="big">'+upsets+'</div></div>' +
      '<div class="card"><div class="muted">Avg Points / Player Week</div><div class="big">'+fmt(avgWeekPts)+'</div></div>' +
      '<div class="card"><div class="muted">Longest Opening Streak</div><div class="big">'+longest+'</div></div>' +
      '</div>';

    if(bestScore){
      const bw = weekMap[bestScore.week_id];
      h += '<div class="notice"><b>Best single week:</b> '+esc(names[bestScore.user_id]||'Player')+' — '+fmt(bestScore.total_points)+' pts in '+esc(bw?.name||'a published week')+'.</div>';
    }

    h += '<div class="card tablewrap"><h2>League Player Stats</h2><table class="table"><thead><tr><th>Player</th><th>Points</th><th>Pick %</th><th>Correct</th><th>Wins</th><th>Perfect</th><th>Unicorns</th><th>Upsets</th></tr></thead><tbody>' +
      playerRows.map(r => '<tr><td><b>'+esc(profileName(r.p))+'</b></td><td><b>'+fmt(r.points)+'</b></td><td>'+pct(r.correct,r.q).toFixed(1)+'%</td><td>'+r.correct+'/'+r.q+'</td><td>'+r.wins+'</td><td>'+r.perfect+'</td><td>'+r.unicorns+'</td><td>'+r.upsets+'</td></tr>').join('') +
      '</tbody></table></div>';

    const weekRows = weeks.map(w => {
      const ws = scores.filter(s=>s.week_id===w.id);
      const c = ws.reduce((a,s)=>a+n(s.correct_count),0);
      const q = ws.reduce((a,s)=>a+n(s.question_count),0);
      const pts = ws.reduce((a,s)=>a+n(s.total_points),0);
      return '<tr><td><b>'+esc(w.name||('Week '+w.number))+'</b></td><td>'+pct(c,q).toFixed(1)+'%</td><td>'+c+'/'+q+'</td><td>'+fmt(pts)+'</td></tr>';
    }).join('');
    h += '<div class="card tablewrap"><h2>League by Week</h2><table class="table"><thead><tr><th>Week</th><th>League Pick %</th><th>Correct</th><th>Total Points</th></tr></thead><tbody>'+weekRows+'</tbody></table></div>';
    return h;
  }

  function playerStatsHtml(target,profiles,weeks,scores,rank){
    const ps = scores.filter(s=>s.user_id===target.id);
    const names = Object.fromEntries(profiles.map(p=>[p.id,profileName(p)]));
    const weekMap = Object.fromEntries(weeks.map(w=>[w.id,w]));
    if(!ps.length){
      return '<div class="card"><h2>'+esc(profileName(target))+'</h2><p class="muted">No published stats yet.</p></div>';
    }

    const points = ps.reduce((sum,s)=>sum+seasonPoints(s),0);
    const correct = ps.reduce((a,s)=>a+n(s.correct_count),0);
    const q = ps.reduce((a,s)=>a+n(s.question_count),0);
    const wins = ps.filter(s=>n(s.placement)===1).length;
    const perfect = ps.filter(s=>n(s.question_count)>0&&n(s.correct_count)===n(s.question_count)).length;
    const unicorns = ps.reduce((a,s)=>a+n(s.unicorn_count),0);
    const upsets = ps.reduce((a,s)=>a+n(s.upset_count),0);
    const longest = Math.max(0,...ps.map(s=>n(s.opening_streak)));
    const pcts = ps.map(s=>s.pick_percentage!=null?n(s.pick_percentage):pct(n(s.correct_count),n(s.question_count)));
    const bestPct = Math.max(...pcts), worstPct = Math.min(...pcts);
    const avgPts = ps.reduce((a,s)=>a+n(s.total_points),0)/ps.length;

    let h = '<div class="card"><div class="eyebrow">PLAYER STATS</div><h2 style="margin-bottom:0">'+esc(profileName(target))+'</h2></div>';
    h += '<div class="grid three">' +
      '<div class="card"><div class="muted">Season Rank</div><div class="big">#'+rank+'</div></div>' +
      '<div class="card"><div class="muted">Season Points</div><div class="big">'+fmt(points)+'</div></div>' +
      '<div class="card"><div class="muted">Pick Rate</div><div class="big">'+pct(correct,q).toFixed(1)+'%</div></div>' +
      '<div class="card"><div class="muted">Correct Picks</div><div class="big">'+correct+'/'+q+'</div></div>' +
      '<div class="card"><div class="muted">Weekly Wins</div><div class="big">'+wins+'</div></div>' +
      '<div class="card"><div class="muted">Perfect Rounds</div><div class="big">'+perfect+'</div></div>' +
      '<div class="card"><div class="muted">Unicorns</div><div class="big">'+unicorns+'</div></div>' +
      '<div class="card"><div class="muted">Upsets</div><div class="big">'+upsets+'</div></div>' +
      '<div class="card"><div class="muted">Avg Points / Week</div><div class="big">'+fmt(avgPts)+'</div></div>' +
      '<div class="card"><div class="muted">Best / Worst Pick %</div><div class="big">'+bestPct.toFixed(0)+'% / '+worstPct.toFixed(0)+'%</div></div>' +
      '<div class="card"><div class="muted">Longest Opening Streak</div><div class="big">'+longest+'</div></div>' +
      '</div>';

    const rows = [...ps].sort((a,b)=>n(weekMap[b.week_id]?.number)-n(weekMap[a.week_id]?.number));
    h += '<div class="card tablewrap"><h2>Week-by-Week</h2><table class="table"><thead><tr><th>Week</th><th>Finish</th><th>Correct</th><th>Pick %</th><th>Place Pts</th><th>Bonuses</th><th>Total</th></tr></thead><tbody>' +
      rows.map(r=>{
        const w=weekMap[r.week_id]||{};
        const rp=r.pick_percentage!=null?n(r.pick_percentage):pct(n(r.correct_count),n(r.question_count));
        const bonus=n(r.perfect_bonus)+n(r.unicorn_bonus)+n(r.upset_bonus)+n(r.streak_bonus)+n(r.cold_bonus);
        return '<tr><td><b>'+esc(w.name||('Week '+(w.number||'')))+'</b></td><td>#'+r.placement+'</td><td>'+n(r.correct_count)+'/'+n(r.question_count)+'</td><td>'+rp.toFixed(1)+'%</td><td>'+fmt(r.placement_points)+'</td><td>'+fmt(bonus)+'</td><td><b>'+fmt(r.total_points)+'</b></td></tr>';
      }).join('') + '</tbody></table></div>';
    return h;
  }

  window.renderStats = async function(){
    if(!session) return;
    const box = el('statsBox');
    if(!box) return;
    box.innerHTML = '<div class="muted">Loading stats…</div>';
    try{
      const {profiles,weeks,scores,rank} = await loadPublishedData();
      if(statsView!=='league' && !profiles.some(p=>p.id===statsView)) statsView='league';
      let h = selectorHtml(profiles);
      if(!weeks.length || !scores.length){
        box.innerHTML = h + '<div class="card"><h2>No published stats yet</h2><p class="muted">Stats appear after the first week is scored and published.</p></div>';
        return;
      }
      if(statsView==='league') h += leagueStatsHtml(profiles,weeks,scores,rank);
      else {
        const target=profiles.find(p=>p.id===statsView);
        h += playerStatsHtml(target,profiles,weeks,scores,rank[target.id]);
      }
      box.innerHTML = h;
    }catch(e){
      console.error(e);
      box.innerHTML = '<div class="notice">Could not load stats.</div>';
    }
  };

  // Refresh if this file arrives after the initial page boot.
  if(session){
    const standingsPage=el('standings');
    const statsPage=el('stats');
    if(standingsPage && !standingsPage.classList.contains('hidden')) renderStandings();
    if(statsPage && !statsPage.classList.contains('hidden')) renderStats();
  }
})();
