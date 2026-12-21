const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
test('graph accumulates published season points including penalties and supports historical totals',async()=>{
 const selector={};
 const host={contains:()=>true,innerHTML:'',querySelector(){return selector;},querySelectorAll(){return [];}};
 const window={SeasonStandings:require('../season_standings.js'),MemberNames:require('../member_names.js'),renderStandings:async()=>{}};
 const context={window,document:{getElementById:()=>host},session:{user:{id:'a'}},week:{season_id:'current'},db:async path=>{
  if(path.startsWith('weeks?'))return [{id:'w1',name:'Week 1',number:1,season_id:'current'},{id:'w2',name:'Week 2',number:2,season_id:'current'},{id:'old',name:'Old',number:1,season_id:'old'}];
  if(path.startsWith('profiles?'))return [{id:'a',display_name:'Alice'}];
  return [{week_id:'w1',user_id:'a',total_points:10},{week_id:'w2',user_id:'a',total_points:-2.5},{week_id:'old',user_id:'a',total_points:999}];
 }};
 vm.runInNewContext(fs.readFileSync('season_points.js','utf8'),context);
 await window.renderStandings();
 assert.match(host.innerHTML,/7.5 total points/);
 assert.match(host.innerHTML,/-2.5 this week/);
 assert.doesNotMatch(host.innerHTML,/999/);
 selector.onchange({target:{value:'0'}});
 assert.match(host.innerHTML,/10 total points/);
 assert.match(host.innerHTML,/\+10 this week/);
});

test('a CFP deduction changes only season points, including when another week is published',async()=>{
 const read=file=>fs.readFileSync(file,'utf8');
 const box={innerHTML:''};
 const profiles=Array.from({length:8},(_,i)=>({id:'m'+i,display_name:'Member '+i}));
 const weeks=[1,2].map(number=>({id:'w'+number,name:'Week '+number,number,season_id:'current',phase:'regular',status:'published'}));
 const scores=weeks.flatMap(w=>profiles.map(({id},i)=>({
  user_id:id,week_id:w.id,total_points:i<2?(w.number===1?7.5-i:3):1,
  placement:i+1,correct_count:8-i,question_count:10,
  cfp_bracket_points:w.number===2 && i===0?-2:0
 })));
 const window={SeasonStandings:require('../season_standings.js'),MemberNames:require('../member_names.js'),PlayoffRaceModel:require('../playoff_race_model.js')};
 const ctx=vm.createContext({window,session:null,console,el:()=>box,esc:String,
  db:async path=>path.startsWith('profiles?')?profiles:path.startsWith('weeks?')?weeks:scores});
 vm.runInContext(read('index.html').match(/function seasonPoints\(s\).*$/m)[0],ctx);
 vm.runInContext(read('stats_v2.js'),ctx);
 ctx.session={user:{id:'m0'}};
 await window.renderStandings();
 const cards=()=>box.innerHTML.split('class="card season-score-row"').slice(1);
 assert.match(cards()[0],/<strong>9.5<\/strong>.*Member 1/);
 assert.match(cards()[1],/<strong>8.5<\/strong>.*Member 0.*CFP bracket -2 pts.*Week 2 pts<\/small><b>\+3<\/b>/);
 assert.equal(cards().filter(x=>x.includes('CFP bracket')).length,1);
 const model=require('../league_extras_model.js').build({profiles,weeks,scores,seasonId:'current'});
 assert.equal(model.rankings[1].points,8.5);
 assert.equal(model.rankings[1].averagePoints,5.25);
 assert.equal(model.rankings[1].weeks[1].points,3);
 weeks.push({...weeks[1],id:'w3',number:3,name:'Week 3'});
 scores.push(...scores.slice(-8).map(s=>({...s,week_id:'w3',cfp_bracket_points:0})));
 await window.renderStandings();
 assert.match(cards()[1],/<strong>11.5<\/strong>.*Member 0.*CFP bracket -2 pts.*Week 3 pts<\/small><b>\+3<\/b>/);
});

const seasonStandings=require('../season_standings.js');
test('season order uses points, correct picks, weekly wins, tied opponents and mean absolute error',()=>{
 const weeks=[1,2,3].map(number=>({id:number,number,status:'published',phase:'regular',season_id:'current',tiebreaker_result:10}));
 const score=(user_id,week_id,placement,tiebreaker_answer)=>({
  user_id,week_id,placement,total_points:3,correct_count:5,tiebreaker_answer
 });
 const a=[score('a',1,3,10),score('a',2,3,10),score('a',3,3,10)];
 const b=[score('b',1,2,20),score('b',2,2,20),score('b',3,4,20)];
 const c=[score('c',1,4,11),score('c',2,4,11),score('c',3,2,11)];
 const rows=()=>seasonStandings.build(weeks,[...a,...b,...c],'current').current;
 assert.deepEqual(rows().map(p=>[p.id,p.headToHead]),[['b',2],['a',0],['c',-2]]);
 a[2].placement=1;
 assert.equal(rows()[0].id,'a');
 b[0].correct_count++;
 assert.equal(rows()[0].id,'b');
 c[0].total_points++;
 assert.equal(rows()[0].id,'c');
 b[0].correct_count--;
 a[2].placement=b[2].placement=1;
 assert.deepEqual(rows().map(p=>[p.id,p.wins,p.headToHead]),[['c',0,0],['b',1,2],['a',1,-2]]);
 a[1].placement=2;b[1].placement=3;
 b[0].tiebreaker_answer=9;b[1].tiebreaker_answer=11;b[2].tiebreaker_answer=null;
 a[0].tiebreaker_answer=0;
 assert.deepEqual(rows().map(p=>[p.id,p.averageDelta]),[['c',1],['b',1],['a',10/3]]);
 b.forEach(s=>s.tiebreaker_answer=null);
 assert.deepEqual(rows().map(p=>p.id),['c','a','b']);
 a.forEach(s=>s.tiebreaker_answer=null);
 c[0].total_points=2;
 assert.deepEqual(rows().map(p=>[p.rank,p.shared]),[[1,true],[1,true],[3,false]]);
});

test('published ranks, graph history, displayed seed bonuses and copied standings agree',async()=>{
 const profiles=[{id:'a',display_name:'Alice'},{id:'z',display_name:'Zoe'}];
 const weeks=[{}, {},{status:'open'},{phase:'playoff'},{season_id:'old'}].map((fields,i)=>({
   id:i,number:i+1,status:'published',phase:'regular',season_id:'current',...fields
 }));
 const scores=weeks.flatMap(w=>profiles.map(({id},i)=>({
   user_id:id,week_id:w.id,total_points:w.id>1 && !i ? 99 : 5,placement:i+1,
   correct_count:w.id===1?5+i:5,question_count:8
 })));
 const table=seasonStandings.build(weeks,scores,'current');
 assert.deepEqual(table.history.z,[2,1]);
 const box={innerHTML:'',querySelector:()=>true,insertAdjacentElement(){}},notes={};
 let copy;
 const document={getElementById:id=>id==='seasonTieNotes'?notes:null,body:{contains:()=>true},
   createElement:()=>({style:{},dataset:{},appendChild(b){copy=b;}})};
 const window={SeasonStandings:seasonStandings,MemberNames:require('../member_names.js'),PlayoffRaceModel:require('../playoff_race_model.js')};
 const ctx=vm.createContext({window,document,session:null,week:weeks[1],el:id=>id==='standingsBox'?box:null,
   esc:String,console,setTimeout(){},db:async path=>path.startsWith('profiles?')?profiles:path.startsWith('weeks?')?weeks:scores});
 for(const file of ['stats_v2.js','copy_standings.js'])vm.runInContext(fs.readFileSync(file,'utf8'),ctx);
 ctx.session={user:{id:'a'}};
 await window.renderStandings();
 await new Promise(setImmediate);
 assert.match(box.innerHTML,/#1 .*Zoe.*Projected seed #1">\+10.*#2 .*Alice.*Projected seed #2">\+8/);
 assert.match(notes.textContent,/Zoe ranks ahead of Alice on correct picks \(11 to 10\)/);
 assert.match(copy._pickemCopyText,/#1 Zoe — 10 pts[\s\S]*#2 Alice — 10 pts/);
 const html=fs.readFileSync('index.html','utf8');
 const page=html.slice(html.indexOf('<section id="standings"'),html.indexOf('<section id="stats"')).trim();
 const rules=page.slice(page.indexOf('id="seasonTieRules"'));
 assert.match(rules,/<\/ol>\s*<\/section>\s*<\/section>$/);
 assert.deepEqual([...rules.matchAll(/<li><strong>(.*?)<\/strong>/g)].map(m=>m[1]),
  ['Season points','Season correct picks','Season wins','Head-to-head','Average weekly tiebreaker Δ']);
});
