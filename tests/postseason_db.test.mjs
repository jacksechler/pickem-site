import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const pglitePath=process.env.PGLITE_MODULE;
if(!pglitePath) throw new Error('Set PGLITE_MODULE to the installed @electric-sql/pglite/dist/index.js path.');
const {PGlite}=await import(pathToFileURL(pglitePath));
const db=new PGlite();
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
const base=await fs.readFile(new URL('./postseason_base.sql',import.meta.url),'utf8');
const migration=await fs.readFile(new URL('../database/postseason.sql',import.meta.url),'utf8');
await db.exec(base);
const sid=(await q("insert into seasons(year,name) values(2026,'Test season') returning id"))[0].id;
const players=[];
for(let i=0;i<8;i++) {
 const p=(await q('insert into profiles(username,display_name,role) values($1,$2,$3) returning id',[`member${i}`,`Member ${i}`,i===0?'commissioner':'player']))[0].id;
 players.push(p);
 if(i) await q('insert into player_slots(slot,display_name,claimed_by) values($1,$2,$3)',[i,`Member ${i}`,p]);
}
await db.exec(migration);
await db.exec(await fs.readFile(new URL('../database/postseason_calendar_revision.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20260915142048_playoff_seed_starting_bonus.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20260915162406_playoff_seed_bonus_10_8_7_5_4_3_2_0.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20260918143825_align_playoff_seed_bonus_constraint.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20260914104006_allow_week_creation_after_completion.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261005080900_regular_schedule_blueprint_and_frozen_playoffs.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261005081500_finalize_week_blueprint_and_freeze_playoffs.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261005083000_restore_postseason_action_execution.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261109153527_championship_fresh_start.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261219042744_cfp_bracket_season_points.sql',import.meta.url),'utf8'));
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261221111716_season_standings_tiebreakers.sql',import.meta.url),'utf8'));
for (const filename of ['20261109093000_question_batch_release','20261109093500_grandfather_existing_question_edits']) {
 await db.exec(await fs.readFile(new URL('../supabase/migrations/'+filename+'.sql',import.meta.url),'utf8'));
}
// Record the installed cron expression and run its actual SQL in the isolated database.
await db.exec(`
 alter table public.questions add column created_at timestamptz default now();
 create schema cron;
 create table cron.jobs(name text primary key, timing text, command text);
 create function cron.schedule(text,text,text) returns int language sql as $$
  insert into cron.jobs values($1,$2,$3) returning 1
 $$;
 create function cron.unschedule(text) returns boolean language sql as $$
  delete from cron.jobs where name=$1 returning true
 $$;
`);
await db.exec(await fs.readFile(new URL('../supabase/migrations/20261231141643_flexible_playoff_weeks_and_scheduled_opener.sql',import.meta.url),'utf8'));
await db.exec('grant usage on schema public to authenticated');
await db.exec('grant execute on all functions in schema public to authenticated');
await db.exec('grant execute on function public.postseason_action(text,jsonb) to authenticated');
await db.exec('grant execute on function public.commissioner_start_regular_week(uuid,text,timestamptz,text) to authenticated');
await db.exec('create trigger submissions_auto_lock_week after insert or update on submissions for each row execute function private.auto_lock_week_if_full();');
async function asUser(id,fn) {
 await db.exec('begin; set local role authenticated;');
 await q("select set_config('request.jwt.claim.sub',$1,true)",[id]);
 try { const v=await fn();await db.exec('commit');return v; } catch(e) {await db.exec('rollback');throw e;}
}
const action=(name,payload={})=>asUser(players[0],async()=> (await q('select postseason_action($1,$2::jsonb) value',[name,JSON.stringify({season_id:sid,...payload})]))[0].value);
const state=(user=players[0],wid=null)=>asUser(user,async()=> (await q('select postseason_state($1,$2) value',[sid,wid]))[0].value);

test('postseason acceptance cases in isolated PostgreSQL',async t=>{
 t.after(()=>db.close());
 await t.test('migration is inactive and creates a complete season calendar',async()=>{
  const s=await state(); assert.equal(s.settings.status,'scheduled'); assert.equal(s.entries.length,0); assert.equal(s.rounds.length,0);
  assert.equal(s.calendar.filter(c=>c.phase==='regular').length,20); assert.equal(s.calendar.filter(c=>c.phase==='playoff').length,4);
  assert.equal(s.calendar.some(c=>c.phase==='break'),false);
  assert.equal(s.calendar.length,24);
  assert.deepEqual(s.calendar.filter(c=>c.phase==='playoff').map(c=>c.label),['Playoff Week 1','Quarterfinals','Semifinals','Championship']);
  const semi=s.calendar.find(c=>c.round_number===3);
  assert.equal(semi.starts_on,'2027-01-28');assert.equal(semi.ends_on,'2027-02-08');
  assert.equal(semi.finalize_not_before,null);
  assert.equal(s.calendar.find(c=>c.round_number===4).starts_on,'2027-02-11');
  assert.equal(s.settings.regular_season_end,'2027-01-10');
  assert.equal(s.settings.start_not_before,null);
  assert.equal(new Date(s.settings.opener_release_at).toISOString(),'2027-01-11T15:00:00.000Z');
  const opener=s.calendar.find(c=>c.round_number===1);
  assert.equal(new Date(opener.suggested_lock_at).toISOString(),'2027-01-11T19:32:00.000Z');
  assert.equal(opener.starts_on,'2027-01-11');
  for(const c of s.calendar.filter(c=>c.slot<=22)){
    assert.equal(c.setup_date,c.starts_on);
    assert.equal(new Date(c.starts_on).getUTCDay(),1);
    assert.equal(new Date(c.ends_on).getUTCDay(),0);
  }
  assert.equal((await q('select timing from cron.jobs'))[0].timing,'* 15 11 1 *');
  assert.equal(s.calendar.find(c=>c.round_number===4).ends_on,'2027-02-14');
  assert.ok(s.calendar.find(c=>c.week_number===10).sports.includes('CBB'));

 });
 await t.test('calendar and engine are read-only to members, and anonymous RPC access is denied',async()=>{
  await assert.rejects(asUser(players[1],()=>q("update postseason_seasons set status='live'")),/permission denied/);
  await assert.rejects(asUser(players[1],()=>q("select postseason_action('start',$1::jsonb)",[JSON.stringify({season_id:sid})])),/Commissioner/);
  await db.exec('set role anon'); await assert.rejects(q('select postseason_state($1)',[sid]),/permission denied/); await db.exec('reset role');
 });
 // Test dates below are changed only inside this isolated database.
 await q("update postseason_seasons set start_not_before=now()+interval '4 months' where season_id=$1",[sid]);
 await t.test('unpublished weeks block the start regardless of the old date',async()=>{
  assert.equal((await action('preview_start')).date_ready,true);
  await assert.rejects(action('start'),/Publish all regular-season/);
  assert.equal((await state()).entries.length,0);
 });
 await t.test('regular-season schedule is only a blueprint and weeks can start whenever the commissioner chooses',async()=>{
  // The blueprint may still be unconfirmed or already stale; it must not gate regular-week creation.
  await q("update season_calendar set setup_date=current_date+20,starts_on=current_date+22,ends_on=current_date+26,suggested_lock_at=now()-interval '2 days',lock_confirmed=false where season_id=$1 and slot=1",[sid]);
  const first=(await asUser(players[0],()=>q(
    'select commissioner_start_regular_week($1,$2,$3,$4) value',
    [sid,'Week 1 — Commissioner Choice',new Date(Date.now()+2*86400000).toISOString(),'Total points?']
  )))[0].value.week_id;
  assert.equal((await q('select number from weeks where id=$1',[first]))[0].number,1);
  assert.equal((await q('select name from weeks where id=$1',[first]))[0].name,'Week 1 — Commissioner Choice');
  assert.equal((await q('select is_active from weeks where id=$1',[first]))[0].is_active,true);
  assert.equal((await state()).calendar.find(c=>c.slot===1).lock_confirmed,false,'Blueprint confirmation is informational only');

  await assert.rejects(
    asUser(players[0],()=>q('select commissioner_start_regular_week($1,$2,$3,$4)',
      [sid,'Week 2 too soon',new Date(Date.now()+3*86400000).toISOString(),'Total points?'])),
    /Finish or publish the current regular-season week first/
  );

  await q("update weeks set status='published',published_at=now() where id=$1",[first]);
  await q("update season_calendar set setup_date=current_date+30,starts_on=current_date+32,ends_on=current_date+36,suggested_lock_at=now()-interval '1 day',lock_confirmed=false where season_id=$1 and slot=2",[sid]);

  const second=(await asUser(players[0],()=>q(
    'select commissioner_start_regular_week($1,$2,$3,$4) value',
    [sid,'Week 2 — Started Early',new Date(Date.now()+4*86400000).toISOString(),'Total points?']
  )))[0].value.week_id;
  assert.equal((await q('select number from weeks where id=$1',[second]))[0].number,2);
  assert.equal((await q('select is_active from weeks where id=$1',[second]))[0].is_active,true);
  assert.equal((await q('select is_active from weeks where id=$1',[first]))[0].is_active,false);
  assert.equal(new Date((await q('select setup_date from season_calendar where season_id=$1 and slot=2',[sid]))[0].setup_date).toISOString().slice(0,10),(await q("select (current_date+30)::text as date"))[0].date.slice(0,10));

  await assert.rejects(
    asUser(players[1],()=>q('select commissioner_start_regular_week($1,$2,$3,$4)',
      [sid,'Member cannot start',new Date(Date.now()+5*86400000).toISOString(),'Total points?'])),
    /Commissioner/
  );

  const changed={slot:22,name:'Round two',lock_at:new Date(Date.now()+7*86400000).toISOString(),starts_on:'2027-01-18',ends_on:'2027-01-24'};
  await assert.rejects(asUser(players[1],()=>q("select postseason_action('save_calendar',$1::jsonb)",[JSON.stringify({season_id:sid,...changed})])),/Commissioner/);
  await action('save_calendar',changed);
  const row=(await state()).calendar.find(c=>c.slot===22);
  assert.equal(row.label,changed.name);
  assert.equal(new Date(row.suggested_lock_at).toISOString(),changed.lock_at);
  await assert.rejects(action('save_calendar',{...changed,ends_on:'2027-01-02'}),/dates/);

  await q('delete from weeks where id in ($1,$2)',[first,second]);
  assert.equal((await q('select count(*)::integer n from weeks'))[0].n,0);
 });

 // All dates changed below belong only to this isolated test database.
 await q("update postseason_seasons set opener_release_at=now()+interval '1 hour' where season_id=$1",[sid]);
 for(let n=1;n<=20;n++) {
  const wid=(await q("insert into weeks(season_id,number,name,lock_at,status,tiebreaker_result,published_at) values($1,$2,$3,now()-interval '1 day','published',48,now()) returning id",[sid,n,`Week ${n}`]))[0].id;
  for(let i=0;i<8;i++) await q('insert into week_scores(week_id,user_id,placement,correct_count,question_count,pick_percentage,placement_points,total_points) values($1,$2,$3,5,10,50,0,$4)',[wid,players[i],i+1,[104,100,96,94,91,88,85,81][i]/20]);
 }
 await q("update season_calendar set setup_date=current_date-2,starts_on=current_date,ends_on=current_date+10,suggested_lock_at=now()+interval '1 day',lock_confirmed=true where season_id=$1 and phase='playoff'",[sid]);
 const runOpener=async()=> (await q('select private.release_playoff_opener() result'))[0].result;
 const plan={
   questions:[{sport:'NFL',prompt:'First question?',answer_options:['Yes','No']},{sport:'CFB',prompt:'Second?',answer_options:['A','B']}],
   lock_at:(await state()).calendar.find(c=>c.round_number===1).suggested_lock_at,
   tiebreaker_prompt:'How many points?'
 };
 await t.test('preparing the scheduled card is private and cannot start playoffs early',async()=>{
   await assert.rejects(asUser(players[1],()=>q("select postseason_action('opener_draft',$1::jsonb)",[JSON.stringify({season_id:sid})])),/Commissioner/);
   await assert.rejects(asUser(players[0],()=>q('select private.release_playoff_opener()')),/permission denied/);
   await assert.rejects(asUser(players[1],()=>q('select * from private.playoff_opener_drafts')),/permission denied/);
   await assert.rejects(action('save_opener',{...plan,questions:[]}),/at least one/);
   await assert.rejects(action('save_opener',{...plan,questions:[{...plan.questions[0],answer_options:['A','a']}]}),/different choices/);
   await assert.rejects(action('save_calendar',{slot:21,lock_at:new Date(Date.now()+30*60000).toISOString()}),/after the Monday release/);
   const saved=await action('save_opener',plan);
   assert.equal((await action('opener_draft')).questions.length,2);
   assert.equal(JSON.stringify(await state(players[1])).includes('First question?'),false);
   await assert.rejects(action('save_opener',plan),/saved questions changed/);
   assert.equal(await runOpener(),'early');
   assert.equal((await state()).entries.length,0);
   await action('clear_opener',{saved_at:saved.saved_at});
   assert.deepEqual(await action('opener_draft'),{});
   await action('save_opener',plan);
 });
 const due=async()=>{
   await q("update private.playoff_opener_drafts set saved_at=now()-interval '1 minute'");
   await q("update postseason_seasons set opener_release_at=now()-interval '1 second'");
 };
 await t.test('the scheduled job creates and releases one valid opener atomically',async()=>{
   await db.exec('begin');
   try {
     await due();
     await q("update weeks set status='draft' where number=20");
     assert.equal(await runOpener(),'regular season pending');
     assert.equal((await q('select * from playoff_entries')).length,0);
     await q("update weeks set status='published' where number=20");
     const job=(await q('select command from cron.jobs'))[0];
     await db.exec(job.command);
     assert.equal((await q('select * from cron.jobs')).length,0);
     const [w]=await q("select * from weeks where is_active");
     assert.equal(w.playoff_round,1);
     assert.ok(w.questions_released_at);
     assert.equal(w.tiebreaker_prompt,plan.tiebreaker_prompt);
     assert.equal(new Date(w.lock_at).toISOString(),new Date(plan.lock_at).toISOString());
     assert.equal((await q('select * from playoff_entries')).length,8);
     assert.equal((await q('select * from questions where week_id=$1',[w.id])).length,2);
     assert.equal(await runOpener(),'already released');
     assert.equal((await q('select * from private.playoff_opener_drafts')).length,0);
   } finally { await db.exec('rollback'); }
 });
 await t.test('starting early imports saved questions but cannot expose them until release',async()=>{
   const p=await action('preview_start');
   await db.exec('begin');
   try {
     await q("select set_config('request.jwt.claim.sub',$1,true)",[players[0]]);
     const w=(await q("select postseason_action('start',$1::jsonb) as r",[JSON.stringify({season_id:sid,revision:p.revision})]))[0].r.week_id;
     assert.equal((await q('select * from questions where week_id=$1',[w])).length,2);
     await db.exec('savepoint before_release');
     await assert.rejects(q('select commissioner_release_week_questions($1)',[w]),/cannot be released early/);
     await db.exec('rollback to before_release');
     await q("select set_config('request.jwt.claim.sub',$1,true)",[players[1]]);
     await db.exec('set local role authenticated');
     assert.equal((await q('select * from questions where week_id=$1',[w])).length,0);
     assert.equal((await q('select postseason_state($1,$2) as ps',[sid,w]))[0].ps.current,null);
     await db.exec('reset role');
     await q("select set_config('request.jwt.claim.sub','',true)");
     await q('update postseason_seasons set opener_release_at=clock_timestamp()');
     assert.equal(await runOpener(),'released');
     assert.equal(await runOpener(),'already released');
   } finally { await db.exec('rollback'); }
 });
 await t.test('one bracket result affects only one season total and the seed preview without changing weekly results',async()=>{
  const {id}= (await q("select id from weeks where number=20 and season_id=$1",[sid]))[0];
  const before=await q("select to_jsonb(s)-'cfp_bracket_points' as score from week_scores s order by week_id,user_id");
  const adjust=points=>q("update week_scores set cfp_bracket_points=$3 where week_id=$1 and user_id=$2",[id,players[0],points]);
  await adjust(-2);
  const preview=await action('preview_start');
  assert.deepEqual(preview.rows.map(r=>Number(r.points)),[102,100,96,94,91,88,85,81]);
  assert.deepEqual(await q("select to_jsonb(s)-'cfp_bracket_points' as score from week_scores s order by week_id,user_id"),before);
  await adjust(0);
 });
 await t.test('seeds use season totals, correct, wins, weekly finishes and average absolute error in order',async()=>{
  const a=players[1],b=players[2];
  const pair=async()=> (await action('preview_start')).rows.filter(r=>[a,b].includes(r.user_id));
  await q("update week_scores set total_points=5, tiebreaker_answer=48 where user_id=$1",[b]);
  await q("update week_scores set tiebreaker_answer=68 where user_id=$1",[a]);
  assert.equal((await pair())[0].user_id,a,'better weekly finishes beat smaller errors');
  await q("update week_scores set placement=1 where user_id=$1 and week_id in (select id from weeks where number=1)",[b]);
  assert.equal((await pair())[0].user_id,b,'a weekly win precedes head-to-head');
  await q("update week_scores set correct_count=4 where user_id=$1 and placement=1",[b]);
  assert.equal((await pair())[0].user_id,a,'correct picks precede wins');
  await q("update week_scores set placement=case when w.number<=10 then 2 else 3 end,correct_count=5,tiebreaker_answer=case when w.number=20 then 48 when w.number=1 then null else 53 end from weeks w where w.id=week_id and user_id=$1",[a]);
  await q("update week_scores set placement=case when w.number<=10 then 3 else 2 end,correct_count=5,tiebreaker_answer=case when w.number=20 then 58 when w.number%2=0 then 47 else 49 end from weeks w where w.id=week_id and user_id=$1",[b]);
  const rows=await pair();
  assert.deepEqual(rows.map(r=>r.user_id),[b,a]);
  assert.equal(rows[0].head_to_head,0);
  assert.equal(rows[0].average_delta,1.45);
  assert.ok(Math.abs(rows[1].average_delta-90/19)<1e-9);
  await q('update week_scores set tiebreaker_answer=null where user_id=any($1::uuid[])',[[a,b]]);
  const tied=await action('preview_start');
  await db.exec('begin');
  try { await due(); assert.equal(await runOpener(),'seed decision required'); }
  finally { await db.exec('rollback'); }
  await action('clear_opener',{saved_at:(await action('opener_draft')).saved_at});
  await due();
  assert.equal(await runOpener(),'no draft');
  assert.deepEqual(tied.rows.slice(1,3).map(r=>[r.seed,r.tie_count,r.starting_bonus]),[[2,2,null],[2,2,null]]);
  for (const choices of [{},{[a]:2,[b]:2},{[a]:1,[b]:3}]) {
    await assert.rejects(action('start',{revision:tied.revision,tied_seeds:choices}),/different seed/);
  }
  await db.exec('begin; set local role authenticated;');
  try {
    await q("select set_config('request.jwt.claim.sub',$1,true)",[players[0]]);
    await q("select postseason_action('start',$1::jsonb)",[JSON.stringify({season_id:sid,revision:tied.revision,tied_seeds:{[a]:3,[b]:2}})]);
    const assigned=await q('select user_id from playoff_entries where seed in (2,3) order by seed');
    assert.deepEqual(assigned.map(p=>p.user_id),[b,a]);
  } finally { await db.exec('rollback'); }
  await q('update week_scores set placement=2 where user_id=$1',[a]);
  await q('update week_scores set placement=3,total_points=4.8 where user_id=$1',[b]);
 });
 let wildcard;
 await t.test('start snapshots exactly eight fixed seeds and points and is idempotent',async()=>{
  await q("update weeks set number=99 where season_id=$1 and number=20",[sid]);
  await assert.rejects(action('start'),/Publish all regular-season/);
  await q("update weeks set number=20 where season_id=$1 and number=99",[sid]);
  const preview=await action('preview_start'); assert.deepEqual(preview.rows.map(r=>Number(r.points)),[104,100,96,94,91,88,85,81]);
  await assert.rejects(action('start',{revision:'stale'}),/changed/);
  wildcard=(await action('start',{revision:preview.revision})).week_id;
  const s=await state(); assert.equal(s.entries.length,8); assert.deepEqual(s.entries.map(r=>r.seed),[1,2,3,4,5,6,7,8]);
  assert.equal(s.entries[0].regular_season_points,104); assert.deepEqual(s.entries.map(r=>Number(r.starting_bonus)),[10,8,7,5,4,3,2,0]); assert.deepEqual(s.entries.map(r=>Number(r.current_total)),[10,8,7,5,4,3,2,0]); assert.equal(s.settings.status,'live');
  await assert.rejects(action('start',{revision:preview.revision}),/already started/);
  await assert.rejects(action('create_round'),/Finalize the current round/);
 });
 await t.test('regular-season corrections and direct playoff scoring are blocked',async()=>{
  const regular=(await q("select id from weeks where phase='regular' limit 1"))[0].id;
  await assert.rejects(asUser(players[0],()=>q('update week_scores set total_points=99 where week_id=$1',[regular])),/frozen/);
  await assert.rejects(asUser(players[0],()=>q("update weeks set status='published' where id=$1",[wildcard])),/finalize/);
  const question=(await q("insert into questions(week_id,position,sport,question_type,prompt,answer_options) values($1,1,'CFB','custom','Frozen result','[\"A\",\"B\"]') returning id",[regular]))[0].id;
  await assert.rejects(asUser(players[0],()=>q('update questions set week_id=$1 where id=$2',[wildcard,question])),/cannot be moved/);
  // Existing commissioner RPCs are also SECURITY DEFINER. They must not bypass the freeze.
  await db.exec("create function public.test_legacy_editor(qid uuid) returns void language sql security definer set search_path='' as $$ update public.questions set prompt='Changed through legacy editor' where id=qid $$; grant execute on function public.test_legacy_editor(uuid) to authenticated;");
  await assert.rejects(asUser(players[0],()=>q('select test_legacy_editor($1)',[question])),/frozen/);
 });
 async function prepareCard(wid) {
  const questions=[];
  for(let j=0;j<14;j++) questions.push((await q("insert into questions(week_id,position,sport,question_type,prompt,answer_options,counts_for_score) values($1,$2,'NFL','custom',$3,'[\"A\",\"B\"]',$4) returning id",[wid,j+1,`Pick ${j+1}`,j<13]))[0].id);
  await asUser(players[0],()=>q('select commissioner_release_week_questions($1)',[wid]));
  return questions;
 }
 async function card(wid,counts,missing=[],prepared=null) {
  const questions=prepared||await prepareCard(wid);
  const entries=(await state()).entries;
  const order=Array.from({length:8},(_,i)=>i).sort((a,b)=>Number(entries.find(e=>e.user_id===players[a]).status==='active')-Number(entries.find(e=>e.user_id===players[b]).status==='active'));
  for(const i of order) {
   if(missing.includes(i))continue;
   await asUser(players[i],async()=>{
    for(let j=0;j<14;j++) await q('insert into picks(week_id,question_id,user_id,answer) values($1,$2,$3,$4::jsonb)',[wid,questions[j],players[i],JSON.stringify(j<counts[i]?'A':'B')]);
    await q('insert into submissions(week_id,user_id,tiebreaker_answer) values($1,$2,$3)',[wid,players[i],40+i]);
   });
   if(entries.find(e=>e.user_id===players[i]).status!=='active') assert.equal((await q('select auto_locked_at from weeks where id=$1',[wid]))[0].auto_locked_at,null,'Fun submissions cannot trigger early lock');
  }
  return questions;
 }
 const qs=await card(wildcard,[8,9,8,8,8,8,8,8]);
 await t.test('all contenders trigger early lock and non-scored questions add zero',async()=>{
  assert.ok((await q('select auto_locked_at from weeks where id=$1',[wildcard]))[0].auto_locked_at);
  await q("update questions set result='\"A\"' where week_id=$1",[wildcard]);
  await q('update weeks set tiebreaker_result=48 where id=$1',[wildcard]);
  const p=await action('preview_round',{week_id:wildcard});
  assert.equal(p.ready,true); assert.equal(p.question_count,13);
  assert.deepEqual(p.rows.map(r=>Number(r.cumulative_after)),[18,17,15,13,12,11,10,8]);
 });
 await t.test('multi-way cut ties wait for the actual tiebreaker, then use distance and fixed seed',async()=>{
  await db.exec('begin');
  const rid=(await q('select id from playoff_rounds where week_id=$1',[wildcard]))[0].id;
  const project=async()=> (await q('select private.playoff_projection($1) value',[rid]))[0].value;
  const current=await project();
  for(const row of current) await q('update playoff_entries set playoff_points=$1 where user_id=$2',[20-Number(row.cumulative_after),row.user_id]);
  await q('update weeks set tiebreaker_result=null where id=$1',[wildcard]);
  assert.ok((await project()).every(r=>r.round_rank===1 && r.cut_tie && r.projected_status==='tiebreaker_pending'));
  await q('update weeks set tiebreaker_result=44 where id=$1',[wildcard]);
  const sorted=await project();assert.deepEqual(sorted.map(r=>r.user_id),[4,3,5,2,6,1,7,0].map(i=>players[i]));
  assert.equal(sorted.find(r=>r.user_id===players[1]).projected_status,'projected_advance');
  assert.equal(sorted.find(r=>r.user_id===players[7]).projected_status,'projected_out');
  await q('update submissions set tiebreaker_answer=null where week_id=$1 and user_id in ($2,$3)',[wildcard,players[0],players[7]]);
  const missing=await project();assert.deepEqual(missing.slice(-2).map(r=>r.user_id),[players[0],players[7]]);
  await db.exec('rollback');
 });
 await t.test('finalization is atomic, persists elimination and awards only correct-pick points',async()=>{
  const p=await action('preview_round',{week_id:wildcard});
  await assert.rejects(action('finalize',{week_id:wildcard,revision:'stale'}),/changed after your preview/);
  assert.equal((await state()).entries.filter(e=>e.status==='active').length,8);
  await assert.rejects(action('finalize',{week_id:wildcard,revision:'stale'}),/changed/);
  assert.equal((await state()).entries.filter(e=>e.status==='active').length,8);
  await action('finalize',{week_id:wildcard,revision:p.revision});
  const s=await state(players[1]); assert.equal(s.entries.filter(e=>e.status==='active').length,6);
  assert.equal(s.entries.find(e=>e.user_id===players[7]).current_total,8);
  const scores=await q('select * from week_scores where week_id=$1',[wildcard]);
  assert.equal(scores.length,8);
  assert.ok(scores.every(x=>Number(x.total_points)===x.correct_count && ['placement_points','perfect_bonus','unicorn_bonus','upset_bonus','streak_bonus','cold_bonus'].every(k=>Number(x[k])===0)));
  assert.equal(s.history.length,8); assert.equal(s.current.round.status,'finalized');
  await assert.rejects(action('finalize',{week_id:wildcard,revision:p.revision}),/already finalized/);
 });
 let divisional;
 await t.test('the next playoff card opens after finalization even before its planned setup date',async()=>{
  await q("update season_calendar set setup_date=current_date+2,starts_on=current_date+3,ends_on=current_date+7,suggested_lock_at=now()+interval '3 days',lock_confirmed=false where season_id=$1 and round_number=2",[sid]);
  const lock_at=new Date(Date.now()+4*86400000).toISOString();
  await assert.rejects(action('create_round',{round_number:3,lock_at}),/round changed/);
  divisional=(await action('create_round',{round_number:2,lock_at,name:'Next round',tiebreaker_prompt:'Your total?'})).week_id;
  const card=(await state()).current.week;
  assert.equal(card.name,'Next round');
  assert.equal(card.tiebreaker_prompt,'Your total?');
  assert.equal(new Date(card.lock_at).toISOString(),lock_at);
  await assert.rejects(action('save_calendar',{slot:22,lock_at}),/already exists/);
  assert.equal((await state()).current.round.round_number,2);
 });
 const divQuestions=await prepareCard(divisional);
 await t.test('unlocked live state does not reveal other members’ tiebreaker guesses',async()=>{
  await asUser(players[0],()=>q('insert into submissions(week_id,user_id,tiebreaker_answer) values($1,$2,999)',[divisional,players[0]]));
  const s=await state(players[1]); assert.ok(s.current.rows.every(r=>r.round_tiebreaker_answer===null));
  await q('delete from submissions where week_id=$1',[divisional]);
 });
 await card(divisional,[1,1,1,1,1,1,13,13],[],divQuestions);
 await t.test('six contenders lock Quarterfinals without eliminated members; eliminated scores freeze',async()=>{
  assert.ok((await q('select auto_locked_at from weeks where id=$1',[divisional]))[0].auto_locked_at);
  await q("update questions set result='\"A\"' where week_id=$1",[divisional]);await q('update weeks set tiebreaker_result=44 where id=$1',[divisional]);
  const p=await action('preview_round',{week_id:divisional});assert.equal(p.rows.length,6);
  await action('finalize',{week_id:divisional,revision:p.revision});
  const s=await state(); assert.equal(s.entries.filter(e=>e.status==='active').length,4);
  assert.equal(s.entries.find(e=>e.user_id===players[7]).current_total,8);
  assert.equal(Number((await q('select total_points from week_scores where week_id=$1 and user_id=$2',[divisional,players[7]]))[0].total_points),13);
 });
 let conference=(await action('create_round')).week_id;
 await q("update season_calendar set finalize_not_before=now()+interval '7 days' where season_id=$1 and round_number=3",[sid]);
 await card(conference,[0,0,0,0,0,0,0,0],[3,4,5,6,7]);
 await q('update weeks set lock_at=now()-interval \'1 second\',tiebreaker_result=44 where id=$1',[conference]);
 await q("update questions set result='\"A\"' where week_id=$1",[conference]);
 await t.test('semifinals cannot eliminate anyone before the extended round ends',async()=>{
  const p=await action('preview_round',{week_id:conference});assert.equal(p.schedule_pending,true);assert.equal(p.ready,false);
  await assert.rejects(action('finalize',{week_id:conference,revision:p.revision}),/extended semifinals are still in progress/);
  assert.equal((await state()).entries.filter(e=>e.status==='active').length,4);
  await assert.rejects(action('create_round'),/Finalize the current round/);
  await q("update season_calendar set finalize_not_before=now()-interval '1 second' where season_id=$1 and round_number=3",[sid]);
 });
 await t.test('missing submissions earn zero and do not block finalization',async()=>{
  const p=await action('preview_round',{week_id:conference}); assert.equal(p.rows.length,4); assert.equal(p.ready,true);
  const missing=p.rows.find(r=>r.user_id===players[3]); assert.equal(missing.round_correct,0);assert.equal(missing.round_tiebreaker_distance,null);
  await action('finalize',{week_id:conference,revision:p.revision});
  const after=await state();
  const finalists=after.entries.filter(e=>e.status==='active');
  assert.equal(finalists.length,2);
  assert.ok(finalists.every(e=>Number(e.current_total)===0));
  assert.ok(finalists.every(e=>Number(e.championship_offset)>0));
  assert.ok(after.history.filter(h=>h.round_number===3&&h.advanced).every(h=>Number(h.cumulative_after)>0));
 });
 let superbowl=(await action('create_round')).week_id;
 await t.test('finals open at zero regardless of earlier playoff advantage',async()=>{
  const s=await state();
  assert.ok(s.current.rows.every(r=>Number(r.cumulative_before)===0&&Number(r.cumulative_after)===0));
 });
 await card(superbowl,[5,6,0,0,0,0,0,0],[2,3,4,5,6,7]);
 await q("update questions set result='\"A\"' where week_id=$1",[superbowl]); await q('update weeks set tiebreaker_result=45 where id=$1',[superbowl]);
 await t.test('two contenders lock the final; champion and runner-up persist',async()=>{
  assert.ok((await q('select auto_locked_at from weeks where id=$1',[superbowl]))[0].auto_locked_at);
  const p=await action('preview_round',{week_id:superbowl});
  assert.equal(Number(p.rows.find(r=>r.user_id===players[0]).cumulative_after),5);
  assert.equal(Number(p.rows.find(r=>r.user_id===players[1]).cumulative_after),6);
  assert.ok(p.rows.every(r=>Number(r.cumulative_before)===0));
  await action('finalize',{week_id:superbowl,revision:p.revision});
  const s=await state(players[7]); assert.equal(s.settings.status,'complete');assert.equal(s.entries.filter(e=>e.status==='champion').length,1);assert.equal(s.entries.filter(e=>e.status==='runner_up').length,1);
  assert.equal(s.entries.find(e=>e.status==='champion').user_id,players[1]);assert.equal(s.history.length,20);
  assert.equal(Number(s.entries.find(e=>e.status==='champion').current_total),6);
  assert.deepEqual(s.entries.map(e=>Number(e.regular_season_points)),[104,100,96,94,91,88,85,81]);
 });
 await t.test('correcting a finalized championship retains the zero baseline',async()=>{
  const p=await action('preview_correction',{week_id:superbowl,results:{},tiebreaker_result:46});
  await action('correct',{week_id:superbowl,results:{},tiebreaker_result:46,revision:p.revision});
  const s=await state();
  assert.ok(s.current.rows.every(r=>Number(r.cumulative_before)===0));
  assert.equal(Number(s.entries.find(e=>e.status==='champion').current_total),6);
 });
 await t.test('earlier corrections require an explicit rebuild and invalidate later rounds safely',async()=>{
  const results={[qs[0]]:'B'}; const p=await action('preview_correction',{week_id:wildcard,results,tiebreaker_result:48});
  assert.equal(p.rebuild_required,true);
  await assert.rejects(action('correct',{week_id:wildcard,results,tiebreaker_result:48,revision:p.revision}),/Explicitly rebuild/);
  assert.equal((await state()).rounds.length,4);
  await action('correct',{week_id:wildcard,results,tiebreaker_result:48,revision:p.revision,confirmation:'REBUILD PLAYOFFS FROM THIS ROUND'});
  const s=await state();assert.equal(s.rounds.length,1);assert.equal(s.entries.filter(e=>e.status==='active').length,6);assert.equal(s.entries.filter(e=>e.status==='champion').length,0);assert.equal(s.history.length,8);
  assert.equal((await q('select count(*)::integer n from private.playoff_rebuild_audit'))[0].n,2);
  assert.ok(s.entries.every(e=>Number(e.championship_offset)===0));
  assert.ok(s.entries.every(e=>Number(e.current_total)===Number(e.starting_bonus)+Number(e.playoff_points)));
 });
 await t.test('reset also requires exact explicit confirmation',async()=>{
  await assert.rejects(action('reset'),/Type RESET ALL PLAYOFFS/);
  assert.equal((await state()).entries.length,8);
 });
});
