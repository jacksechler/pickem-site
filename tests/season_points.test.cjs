const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
test('graph accumulates published season points including penalties and supports historical totals',async()=>{
 const selector={};
 const host={contains:()=>true,innerHTML:'',querySelector(){return selector;},querySelectorAll(){return [];}};
 const window={MemberNames:require('../member_names.js'),renderStandings:async()=>{}};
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
 const window={MemberNames:require('../member_names.js'),PlayoffRaceModel:require('../playoff_race_model.js')};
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
