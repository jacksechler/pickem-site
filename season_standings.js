// Keep the five comparisons in sync with private.playoff_seed_preview.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeasonStandings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const valid = v => v != null && String(v).trim() !== '' && Number.isFinite(Number(v));
  const number = v => valid(v) ? Number(v) : 0;
  // Match decimal scoring without letting binary floating-point noise break a tie.
  const round = v => Number(v.toFixed(10));
  const primary = (a,b) => b.total-a.total || b.correct-a.correct || b.wins-a.wins;
  const error = p => p.averageDelta == null ? Infinity : round(p.averageDelta);
  function compare(a,b) {
    return primary(a,b) || b.headToHead-a.headToHead || error(a)-error(b) || 0;
  }

  // A direct pairwise sort can cycle in a three-way tie. Compare all players
  // tied on the first three criteria against the same group at this checkpoint.
  function rankRows(players, records) {
    const order = players.map(p => {
      let ahead=0, behind=0, draws=0;
      for (const other of players) {
        if (p.id===other.id || primary(p,other)) continue;
        const h = records.get(p.id)?.get(other.id);
        if (h) { ahead+=h.wins; behind+=h.losses; draws+=h.ties; }
      }
      return {...p,ahead,behind,draws,headToHead:ahead-behind};
    }).sort(compare);
    const rank = {};
    order.forEach((p,i) => {
      p.shared = (i>0 && compare(p,order[i-1])===0) ||
        (i+1<order.length && compare(p,order[i+1])===0);
      p.rank = i && compare(p,order[i-1])===0 ? order[i-1].rank : i+1;
      rank[p.id]=p.rank;
    });
    return {order,rank};
  }

  function build(weekRows, scoreRows, seasonId) {
    const weeks = weekRows.filter(w => (!w.phase || w.phase==='regular') &&
      (!w.status || w.status==='published') && (!seasonId || !w.season_id || w.season_id===seasonId))
      .sort((a,b) => a.number-b.number);
    const byWeek = new Map(weeks.map(w => [w.id,new Map()]));
    const scores = scoreRows.filter(s => byWeek.has(s.week_id));
    for (const s of scores) byWeek.get(s.week_id).set(s.user_id,s);
    const players = new Map(), records = new Map(), snapshots = [];
    for (const w of weeks) {
      const latest = byWeek.get(w.id);
      for (const [id,score] of latest) {
        const p = players.get(id) || {id,total:0,bracket:0,correct:0,questions:0,wins:0,deltaSum:0,deltaCount:0};
        const adjustment = number(score.cfp_bracket_points);
        p.total=round(p.total+number(score.total_points)+adjustment);
        p.bracket+=adjustment;
        p.correct+=number(score.correct_count);
        p.questions+=number(score.question_count);
        if (number(score.placement)===1) p.wins++;
        if (valid(score.tiebreaker_answer) && valid(w.tiebreaker_result)) {
          p.deltaSum=round(p.deltaSum+Math.abs(Number(score.tiebreaker_answer)-Number(w.tiebreaker_result)));
          p.deltaCount++;
        }
        p.averageDelta=p.deltaCount ? p.deltaSum/p.deltaCount : null;
        players.set(id,p);
        if (!records.has(id)) records.set(id,new Map());
        const opponents=records.get(id);
        for (const [opponent,other] of latest) {
          if (id===opponent || !(Number(score.placement)>0 && Number(other.placement)>0)) continue;
          const record=opponents.get(opponent) || {wins:0,losses:0,ties:0};
          const margin=Number(other.placement)-Number(score.placement);
          if (margin>0) record.wins++;
          else if (margin<0) record.losses++;
          else record.ties++;
          opponents.set(opponent,record);
        }
      }
      const rows=[...players.values()].map(p=>({...p,last:latest.get(p.id)}));
      snapshots.push({week:w,...rankRows(rows,records)});
    }
    const current=snapshots.at(-1)?.order || [];
    const previousRank=snapshots.at(-2)?.rank || {};
    const rank=snapshots.at(-1)?.rank || {};
    const history=Object.fromEntries(current.map(p=>[p.id,snapshots.map(s=>s.rank[p.id] ?? null)]));
    return {weeks,scores,snapshots,current,rank,previousRank,history,records};
  }
  return {build,compare,rankRows};
});
