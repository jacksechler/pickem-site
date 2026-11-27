const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadHooks(db = async () => []){
  const context={
    console,
    JSON,
    Number,
    String,
    Object,
    Array,
    Math,
    Promise,
    setTimeout:()=>{},
    setInterval:()=>{},
    clearTimeout:()=>{},
    clearInterval:()=>{},
    document:{querySelector:()=>null,getElementById:()=>null},
    window:{GameDayModel: require('../gameday_model.js')},
    el:()=>null,
    esc:v=>String(v??''),
    db,
    week:null,
    session:null
  };
  context.globalThis=context;
  vm.createContext(context);
  for (const file of ['regular_scoring_core.js', 'weekly_standings_v2.js']) {
    new vm.Script(read(file), {filename: file}).runInContext(context);
  }
  assert.ok(context.window.WeeklyStandingsTestHooks);
  return context.window.WeeklyStandingsTestHooks;
}

const hooks=loadHooks();

test('live standings use correct picks and actual tiebreaker distance',()=>{
  const d={
    w:{tiebreaker_result:100},
    pmap:{a:{display_name:'Alice'},b:{display_name:'Bob'},c:{display_name:'Cara'}},
    subMap:{a:{tiebreaker_answer:97},b:{tiebreaker_answer:103},c:{tiebreaker_answer:103}},
    pickMap:{
      a:{q1:'A',q2:'B'},
      b:{q1:'A',q2:'A'},
      c:{q1:'B',q2:'A'}
    },
    users:['a','b','c'],
    scoredDecided:[
      {id:'q1',result:'A',result_order:2,position:1},
      {id:'q2',result:'A',result_order:1,position:2}
    ],
  };
  const out=hooks.liveRows(d);
  assert.deepEqual(Array.from(out.rows,r=>r.correct),[2,1,1]);
  assert.deepEqual(Array.from(out.rows,r=>r.rank),[1,2,2]);
  assert.equal(out.rows[0].tieDistance,3);
  assert.equal(out.rows[1].tieDistance,3);
  assert.equal(out.rows[1].exactTbTie,true);
  assert.equal(out.rows[2].exactTbTie,true);
});

test('final standings preserve stored placements and identify golf-style ties',()=>{
  const d={
    w:{tiebreaker_result:100},
    pmap:{a:{display_name:'Alice'},b:{display_name:'Bob'},c:{display_name:'Cara'}},
    subMap:{a:{tiebreaker_answer:100},b:{tiebreaker_answer:101},c:{tiebreaker_answer:120}},
    pickMap:{a:{},b:{},c:{}},
    users:['a','b','c'],
    scored:[],
    scoredDecided:[],
    scoreMap:{
      a:{placement:1,correct_count:10,question_count:20,total_points:8},
      b:{placement:1,correct_count:10,question_count:20,total_points:7.5},
      c:{placement:3,correct_count:9,question_count:20,total_points:6}
    },
    scores:[{user_id:'a'},{user_id:'b'},{user_id:'c'}]
  };
  const out=hooks.finalRows(d);
  assert.deepEqual(out.rows.map(r=>r.rank),[1,1,3]);
  assert.equal(out.rows[0].exactTbTie,true);
  assert.equal(out.rows[1].exactTbTie,true);
  assert.equal(out.rows[2].exactTbTie,false);
});

test('tiebreaker display stays transparent without inventing a distance',()=>{
  assert.equal(JSON.stringify(hooks.tbInfo({tiebreaker_answer:75},100)),JSON.stringify({answer:75,distance:25,label:'75 · Δ25'}));
  assert.equal(JSON.stringify(hooks.tbInfo({tiebreaker_answer:75},null)),JSON.stringify({answer:75,distance:null,label:'75'}));
});

const entry = id => ({user_id: id, tiebreaker_answer: 42});
const question = (id, order, result, answers, extra = {}) => ({
  id, result_order: order, position: order, result, counts_for_score: true,
  picks: Object.entries(answers).map(([user_id, answer]) => ({user_id, answer})), ...extra
});
const seasonWeek = (number, questions, members = ['a','b'], extra = {}) => ({
  id: 'week-' + number, name: 'Week ' + number, number, season_id: 'season', phase: 'regular',
  status: 'published', lock_at: '2026-01-01', questions_released_at: '2025-12-31',
  questions, submissions: members.map(entry), ...extra
});

function fixture(current, history = [], {scores = [], archiveError = false} = {}) {
  const calls = [];
  const db = async raw => {
    calls.push(raw);
    const [table, search] = raw.split('?');
    const params = new URLSearchParams(search);
    if (table === 'weeks' && params.has('id')) return [current];
    if (table === 'weeks') {
      if (archiveError) throw Error('Archive offline');
      const matches = history.filter(w => params.get('season_id') === 'eq.' + w.season_id &&
        params.get('phase') === 'eq.' + w.phase && params.get('status') === 'eq.' + w.status &&
        w.number < Number(params.get('number')?.slice(3))).sort((a,b) => b.number - a.number);
      return matches.slice(0, Number(params.get('limit')));
    }
    if (table === 'profiles') return [{id:'a',display_name:'Alice'}, {id:'b',display_name:'Bob'}];
    if (table === 'submissions') return current.submissions;
    if (table === 'questions') return current.questions;
    if (table === 'picks') return current.questions.flatMap(q => q.picks.map(p => ({...p, question_id:q.id})));
    if (table === 'week_scores') return scores;
    throw Error('Unexpected request: ' + raw);
  };
  const hooks = loadHooks(db);
  const data = () => hooks.loadStandingData(current.id);
  return {calls, data, view: async () => hooks.standingsView(await data())};
}

async function weeklyCopy(view) {
  let button;
  const row = {appendChild: b => {button = b;}};
  const card = {weeklyStandings: view, querySelector: () => row};
  const document = {
    getElementById: id => id === 'weeklyStandingsV2' ? card : null,
    createElement: () => ({dataset:{}, style:{}})
  };
  const window = {renderLeague:async () => {}};
  vm.runInNewContext(read('copy_standings.js'), {window, document, setTimeout() {}});
  await window.renderLeague();
  return button._pickemCopyText;
}

test('two prior misses plus three this week display as five in both layouts and the copied standings',async()=>{
  const prior = seasonWeek(2, [
    question('last', 3, 'A', {a:'B'}), question('hit', 1, 'A', {a:'A'}), question('middle', 2, 'A', {a:'B'})
  ]);
  const current = seasonWeek(3, [1,2,3].map(n => question('q'+n, n, 'A', {a:'B', b:'A'})), ['a','b'], {status:'draft'});
  const f = fixture(current, [prior]);
  const view = await f.view();
  assert.equal(view.rows.find(r => r.id === 'a').streak, '🧊 5 missed');
  assert.equal(view.rows.find(r => r.id === 'b').streak, '🔥 3 correct');
  const html = hooks.standingsHtml(view);
  assert.equal(html.split('🧊 5 missed').length - 1, 2);
  assert.match(await weeklyCopy(view), /Alice — 0\/3 correct\n   Pick streak: 🧊 5 missed/);
  // Correcting a prior result changes the carry; a new correct pick ends the run immediately.
  prior.questions[0].result = 'B';
  assert.equal((await f.view()).rows.find(r => r.id === 'a').streak, '🧊 3 missed');
  current.questions.push(question('next', 4, 'B', {a:'B', b:'B'}));
  const reads = f.calls.filter(p => p.includes('number=lt.')).length;
  assert.equal((await f.view()).rows.find(r => r.id === 'a').streak, '1 correct');
  assert.equal(f.calls.filter(p => p.includes('number=lt.')).length, reads);
});

test('a carried streak is visible at lock; pending, unscored, unpicked and unsubmitted answers are skipped', async()=>{
  const older = seasonWeek(1, [question('old', 1, 'A', {a:'B'})]);
  const dnp = seasonWeek(2, [question('draft-hit', 1, 'A', {a:'A', b:'B'})], ['b']);
  const prior = seasonWeek(3, [question('graded', 1, 'A', {a:'B'}),
    question('fun', 2, 'A', {a:'A'}, {counts_for_score:false}), question('absent', 3, 'A', {})]);
  const current = seasonWeek(4, [question('upcoming', 1, null, {a:'B'}),
    question('just-for-fun', 2, 'A', {a:'A'}, {counts_for_score:false})], ['a'], {status:'draft'});
  const f = fixture(current, [older, dnp, prior]);
  const view = await f.view();
  assert.equal(view.rows.length, 1);assert.equal(view.waiting, true);assert.equal(view.rows[0].rank, null);
  assert.equal(view.rows[0].streak, '🧊 2 missed');
  assert.match(hooks.standingsHtml(view), /Waiting for results/);
  assert.match(await weeklyCopy(view), /Pick streak: 🧊 2 missed/);
});

test('an archived week uses only earlier published regular-season weeks in the same season', async()=>{
  const miss = n => question('m'+n, n, false, {a:true});
  const current = seasonWeek(3, [miss(1)], ['a']);
  const f = fixture(current, [seasonWeek(1,[miss(1)]), seasonWeek(2,[miss(1)],['a'],{season_id:'another'}),
    seasonWeek(2,[miss(1)],['a'],{phase:'playoff'}), seasonWeek(2,[miss(1)],['a'],{status:'draft'}),
    seasonWeek(4,[miss(1)])], {scores:[{user_id:'a', placement:2, correct_count:0, question_count:1, total_points:-3}]});
  const view = await f.view();
  assert.equal(view.isFinal, true);assert.equal(view.rows[0].streak, '🧊 2 missed');
  assert.equal(view.rows[0].rank, 2);assert.equal(view.rows[0].points, -3);
});

test('a failed history read preserves known weekly ranks and marks only undetermined counts as lower bounds',async()=>{
  const current = seasonWeek(3,[question('q', 1, 'A', {a:'B', b:'A'})], ['a','b'], {status:'draft'});
  const view = await fixture(current, [], {archiveError:true}).view();
  assert.equal(view.rows[0].rank, 1);assert.equal(view.rows[0].streak, '1 correct');
  assert.equal(view.rows[1].streak, '🧊 1+ missed');assert.equal(view.incomplete, true);
});

test('an open or unreleased card does not read player answers or streaks',async()=>{
  for (const options of [{status:'draft',lock_at:'2099-01-01'}, {questions_released_at:null}]) {
    const f = fixture(seasonWeek(3, [], ['a'], options));
    assert.equal(await f.data(), null);assert.equal(f.calls.length, 1);
  }
});
