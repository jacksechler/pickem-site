-- A calendar row is a plan. A week is an actual card. Keep historical cards intact.
alter table public.postseason_seasons
  alter column start_not_before drop not null,
  add column opener_release_at timestamptz;

update public.postseason_seasons p
set regular_season_end = date '2027-01-10', start_not_before = null,
    opener_release_at = timestamptz '2027-01-11 10:00 America/New_York', updated_at = now()
from public.seasons s
where s.id=p.season_id and s.year=2026 and p.status='scheduled';

with plan as (
  select c.season_id, c.slot,
    date '2027-01-11' + 7 * (c.week_number - 21 + case when c.round_number=4 then 1 else 0 end) as mon
  from public.season_calendar c join public.postseason_seasons p using(season_id)
  where p.opener_release_at is not null and c.week_number between 1 and 24
)
update public.season_calendar c set
  setup_date=plan.mon,
  -- Last two cards keep their special game windows inside the weekly plan.
  starts_on=case when c.round_number in (3,4) then c.starts_on else plan.mon end,
  ends_on=case when c.round_number in (3,4) then c.ends_on else plan.mon+6 end,
  finalize_not_before=null,
  suggested_lock_at=case when c.round_number=1 then timestamptz '2027-01-11 14:32 America/New_York'
    else c.suggested_lock_at end,
  lock_confirmed=case when c.phase='playoff' then c.round_number=1 else c.lock_confirmed end,
  notes=case
    when c.week_number=20 then 'Publish the final regular-season results before the playoff opener.'
    when c.round_number=1 then 'Eight players enter. The top six advance. Questions open Monday, January 11 at 10 AM ET.'
    when c.round_number=2 then 'Six players enter. The top four advance.'
    when c.round_number=3 then 'Four players enter. The top two advance to the championship.'
    when c.round_number=4 then 'Both finalists start at zero. The most correct picks this week wins the title.'
    else 'The saved pick deadline applies to this week.' end
from plan where c.season_id=plan.season_id and c.slot=plan.slot;

-- Keep advance preparation separate from the active card and all player-facing RPCs.
create table private.playoff_opener_drafts (
  season_id uuid primary key references public.postseason_seasons(season_id) on delete cascade,
  saved_by uuid not null references public.profiles(id),
  saved_at timestamptz not null default clock_timestamp(),
  tiebreaker_prompt text not null,
  questions jsonb not null check (jsonb_typeof(questions)='array' and jsonb_array_length(questions)>0)
);
alter table private.playoff_opener_drafts enable row level security;
revoke all on private.playoff_opener_drafts from public, anon, authenticated;
create policy no_direct_access on private.playoff_opener_drafts as restrictive
  for all to public using (false) with check (false);

-- Dates and deadlines are independent, including for the long semifinal.
create function private.plan_playoff_week(sid uuid, rn integer, deadline timestamptz, title text, game_start date, game_end date)
returns void language plpgsql set search_path='' as $$
declare
  mon date := date_trunc('week',game_start::timestamp)::date;
  opens timestamptz;
begin
  if deadline is null or not isfinite(deadline) or deadline<=clock_timestamp() then
    raise exception 'Choose a future pick deadline.';
  end if;
  if game_start is null or game_end is null or not isfinite(game_start) or not isfinite(game_end) or game_end<game_start then
    raise exception 'Check the start and end dates.';
  end if;
  if rn=1 then
    select opener_release_at into opens from public.postseason_seasons where season_id=sid;
    if opens is not null and deadline<=opens then
      raise exception 'Choose a deadline after the Monday release.';
    end if;
  end if;
  update public.season_calendar set setup_date=mon,starts_on=game_start,ends_on=game_end,
    suggested_lock_at=deadline,lock_confirmed=true,finalize_not_before=null,
    label=coalesce(nullif(btrim(title),''),label)
  where season_id=sid and round_number=rn and phase='playoff';
  if not found then raise exception 'Choose a playoff week.'; end if;
  if rn=4 then
    update public.postseason_seasons set championship_date=game_end where season_id=sid;
  end if;
end $$;
revoke all on function private.plan_playoff_week(uuid,integer,timestamptz,text,date,date) from public,anon,authenticated;

-- Week settings and auto-lock changes must also be visible on the schedule.
create function private.sync_playoff_deadline()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.playoff_round=1 and new.questions_released_at is null and exists (
    select 1 from public.postseason_seasons p where p.season_id=new.season_id
    and p.opener_release_at is not null and new.lock_at<=p.opener_release_at
  ) then raise exception 'The pick deadline must be after the scheduled release.'; end if;
  update public.season_calendar set suggested_lock_at=new.lock_at,lock_confirmed=true
  where season_id=new.season_id and round_number=new.playoff_round;
  return new;
end $$;
revoke all on function private.sync_playoff_deadline() from public,anon,authenticated;
create trigger sync_playoff_deadline after update of lock_at on public.weeks
  for each row when (new.phase='playoff' and old.lock_at is distinct from new.lock_at)
  execute function private.sync_playoff_deadline();

-- A manual release and the scheduler both pass through the existing full-card checks.
create function private.guard_playoff_opener()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.postseason_seasons p where p.season_id=new.season_id
            and p.opener_release_at>clock_timestamp()) then
    raise exception 'Playoff Week 1 is scheduled. Its questions cannot be released early.';
  end if;
  return new;
end $$;
revoke all on function private.guard_playoff_opener() from public,anon,authenticated;
create trigger guard_playoff_opener before update of questions_released_at on public.weeks
  for each row when (new.playoff_round=1 and old.questions_released_at is null and new.questions_released_at is not null)
  execute function private.guard_playoff_opener();

-- Commissioner launches and scheduled launches use identical scoring, seed and cut checks.
-- The two callers take a season lock and pass the actual commissioner for the audit.
create function private.open_playoff_card(sid uuid, first_card boolean, payload jsonb, actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  settings public.postseason_seasons;
  cal public.season_calendar;
  draft private.playoff_opener_drafts;
  wid uuid;
  rows jsonb;
  item jsonb;
  n integer;
  expected text;
  next_round integer;
  before_count integer;
  after_count integer;
  deadline timestamptz;
  prompt text;
begin
  if not exists(select 1 from public.profiles where id=actor and role='commissioner') then
    raise exception 'Commissioner access required.' using errcode='42501';
  end if;
  perform set_config('app.postseason_write','on',true);
  select * into strict settings from public.postseason_seasons where season_id=sid for update;
  if first_card then
    if settings.status<>'scheduled' or exists(select 1 from public.playoff_entries where season_id=sid) then
      raise exception 'Playoffs have already started.';
    end if;
    rows:=private.playoff_seed_preview(sid);
    expected:=md5(rows::text);
    select count(*) into n from public.weeks where season_id=sid and phase='regular' and status='published';
  if n<>settings.regular_week_count or exists(select 1 from generate_series(1,settings.regular_week_count) needed where not exists(select 1 from public.weeks where season_id=sid and phase='regular' and number=needed and status='published')) or exists(select 1 from public.weeks where season_id=sid and phase='regular' and status<>'published') then raise exception 'Publish all regular-season weeks before starting playoffs.'; end if;
  if jsonb_array_length(rows)<>8 or exists(select 1 from public.player_slots where claimed_by is null) then raise exception 'Exactly eight activated league members are required.'; end if;
  if exists(select 1 from public.weeks w cross join private.playoff_roster() p where w.season_id=sid and w.phase='regular' and not exists(select 1 from public.week_scores s where s.week_id=w.id and s.user_id=p.user_id)) then raise exception 'A regular-season score is missing. Finish scoring before freezing seeds.'; end if;
  if payload->>'revision' is distinct from expected then raise exception 'Season standings changed. Review the starting standings again.'; end if;
  if exists(select 1 from jsonb_array_elements(rows) as e(seed_entry) where (seed_entry->>'tie_count')::int>1) then
    with choices as (
      select seed_entry, (seed_entry->>'seed')::int first_slot, (seed_entry->>'tie_count')::int slots,
        case when (seed_entry->>'tie_count')::int=1 then (seed_entry->>'seed')::int
             when (payload->'tied_seeds'->>(seed_entry->>'user_id')) ~ '^[1-8]$'
             then (payload->'tied_seeds'->>(seed_entry->>'user_id'))::int end chosen
      from jsonb_array_elements(rows) as e(seed_entry)
    )
    select case when count(distinct chosen)=8
      and bool_and(chosen>=first_slot and chosen<first_slot+slots)
      then jsonb_agg(seed_entry || jsonb_build_object('seed',chosen,'starting_bonus',
             private.playoff_start_bonus(chosen)) order by chosen) end
    into rows from choices;
    if rows is null then raise exception 'Assign each tied player a different seed within their tied group.'; end if;
  end if;
  for item in select value from jsonb_array_elements(rows) loop
   insert into public.playoff_entries(season_id,user_id,seed,regular_season_points,regular_correct,regular_wins) values(sid,(item->>'user_id')::uuid,(item->>'seed')::integer,(item->>'points')::numeric,(item->>'correct')::integer,(item->>'wins')::integer);
  end loop;
  update public.postseason_seasons set status='live',frozen_at=now(),updated_at=now() where season_id=sid;
  insert into public.commissioner_activity_log(actor_id,action_type,summary,details) values(actor,'playoffs_started','Regular season frozen; playoffs started',jsonb_build_object('season_id',sid,'seeds',rows));
    select * into draft from private.playoff_opener_drafts where season_id=sid for update;
  elsif settings.status<>'live' then
    raise exception 'Start playoffs first.';
  end if;
  if exists(select 1 from public.playoff_rounds where season_id=sid and status<>'finalized') then
    raise exception 'Finalize the current round first.';
  end if;
  select coalesce(max(round_number),0)+1 into next_round from public.playoff_rounds where season_id=sid;
  if next_round>4 then raise exception 'The championship is complete.'; end if;
  if (next_round=1)<>first_card then raise exception 'Review the starting standings first.'; end if;
  if payload ? 'round_number' and (payload->>'round_number')::int is distinct from next_round then
    raise exception 'The round changed. Reopen Commissioner and try again.';
  end if;
  select * into strict cal from public.season_calendar where season_id=sid and round_number=next_round for update;
  deadline:=coalesce((payload->>'lock_at')::timestamptz,cal.suggested_lock_at);
  perform private.plan_playoff_week(sid,next_round,deadline,payload->>'name',
    coalesce((payload->>'starts_on')::date,cal.starts_on),coalesce((payload->>'ends_on')::date,cal.ends_on));
  select * into strict cal from public.season_calendar where season_id=sid and round_number=next_round;
  before_count:=(array[8,6,4,2])[next_round];
  after_count:=(array[6,4,2,1])[next_round];
  if (select count(*) from public.playoff_entries where season_id=sid and status='active')<>before_count then
    raise exception 'Contender count is not ready for this round.';
  end if;
  prompt:=coalesce(nullif(btrim(payload->>'tiebreaker_prompt'),''),draft.tiebreaker_prompt,'Total points in the featured game?');
  update public.weeks set is_active=false where season_id=sid and is_active;
  insert into public.weeks(season_id,number,name,lock_at,is_active,phase,playoff_round,playoff_label,tiebreaker_prompt)
    values(sid,cal.week_number,cal.label,deadline,true,'playoff',next_round,cal.label,prompt) returning id into wid;
  insert into public.playoff_rounds(season_id,week_id,round_number,label,participants_before,participants_after)
    values(sid,wid,next_round,cal.label,before_count,after_count);
  if draft.season_id is not null then
    insert into public.questions(week_id,position,sport,question_type,prompt,answer_options,counts_for_score)
      select wid,ord::integer,q->>'sport','Multiple Choice',q->>'prompt',q->'answer_options',true
      from jsonb_array_elements(draft.questions) with ordinality as items(q,ord);
    delete from private.playoff_opener_drafts where season_id=sid;
  end if;
  return jsonb_build_object('week_id',wid,'round_number',next_round);
end $$;
revoke all on function private.open_playoff_card(uuid,boolean,jsonb,uuid) from public,anon,authenticated;

create or replace function private.postseason_action(action text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  sid uuid := (payload->>'season_id')::uuid;
  settings public.postseason_seasons;
  cal public.season_calendar;
  draft private.playoff_opener_drafts;
  rows jsonb;
  item jsonb;
  options jsonb;
  prompt text;
begin
  perform private.playoff_require_member();
  if not private.is_commissioner() then raise exception 'Commissioner access required.' using errcode='42501'; end if;
  if action is null or action not in ('start','preview_start','create_round','save_calendar','opener_draft','save_opener','clear_opener') then
    return private.postseason_action_schedule_legacy(action,payload);
  end if;
  if sid is null then raise exception 'Choose a season.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
  select * into settings from public.postseason_seasons where season_id=sid for update;
  if not found then raise exception 'No postseason calendar is configured for this season.'; end if;
  if action='preview_start' then
    return private.postseason_action_schedule_legacy(action,payload) || jsonb_build_object('date_ready',true);
  elsif action in ('start','create_round') then
    return private.open_playoff_card(sid,action='start',payload,auth.uid());
  elsif action='save_calendar' then
    select * into cal from public.season_calendar where season_id=sid and slot=(payload->>'slot')::integer for update;
    if not found or cal.phase<>'playoff' then
      return private.postseason_action_schedule_legacy(action,payload);
    end if;
    if exists(select 1 from public.weeks where season_id=sid and number=cal.week_number) then
      raise exception 'This card already exists. Use Week Settings to edit the deadline.';
    end if;
    perform private.plan_playoff_week(sid,cal.round_number,(payload->>'lock_at')::timestamptz,payload->>'name',
      coalesce((payload->>'starts_on')::date,cal.starts_on),coalesce((payload->>'ends_on')::date,cal.ends_on));
    return jsonb_build_object('saved',true);
  end if;

  if settings.status<>'scheduled' or settings.opener_release_at is null then
    raise exception 'Use the active playoff card to manage questions.';
  end if;
  select * into draft from private.playoff_opener_drafts where season_id=sid for update;
  if action='opener_draft' then return case when draft.season_id is null then '{}'::jsonb else to_jsonb(draft) end; end if;
  if draft.saved_at is distinct from (payload->>'saved_at')::timestamptz then
    raise exception 'The saved questions changed. Reopen Commissioner before editing.';
  end if;
  if action='clear_opener' then
    delete from private.playoff_opener_drafts where season_id=sid;
    return jsonb_build_object('cleared',true);
  end if;
  if settings.opener_release_at<=clock_timestamp() then raise exception 'Review the standings and start the opener manually.'; end if;
  select * into strict cal from public.season_calendar where season_id=sid and round_number=1;
  if (payload->>'lock_at')::timestamptz is distinct from cal.suggested_lock_at then
    raise exception 'The deadline changed. Check the season calendar.';
  end if;
  rows:=payload->'questions';
  prompt:=nullif(btrim(payload->>'tiebreaker_prompt'),'');
  if prompt is null then raise exception 'Add the tiebreaker prompt.'; end if;
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows)=0 then
    raise exception 'Add at least one question.';
  end if;
  for item in select value from jsonb_array_elements(rows) loop
    options:=item->'answer_options';
    if nullif(btrim(item->>'sport'),'') is null or nullif(btrim(item->>'prompt'),'') is null
       or jsonb_typeof(options) is distinct from 'array' or jsonb_array_length(options)<2
       or exists(select 1 from jsonb_array_elements(options) o where jsonb_typeof(o)<>'string' or btrim(o#>>'{}')='')
       or (select count(distinct lower(btrim(v))) from jsonb_array_elements_text(options) v)<>jsonb_array_length(options)
    then raise exception 'Finish every question with at least two different choices.'; end if;
  end loop;
  insert into private.playoff_opener_drafts(season_id,saved_by,tiebreaker_prompt,questions)
    values(sid,auth.uid(),prompt,rows)
    on conflict(season_id) do update set saved_by=excluded.saved_by,saved_at=excluded.saved_at,
      tiebreaker_prompt=excluded.tiebreaker_prompt,questions=excluded.questions
    returning * into draft;
  return to_jsonb(draft);
end $$;
revoke all on function private.postseason_action(text,jsonb) from public,anon;
grant execute on function private.postseason_action(text,jsonb) to authenticated;
revoke all on function private.postseason_action_schedule_legacy(text,jsonb) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.playoff_round_state(wid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.playoff_rounds; w public.weeks; rows jsonb; revision text; total integer; decided integer; submitted integer; fun integer; cal public.season_calendar; schedule_pending boolean;
begin
 select * into r from public.playoff_rounds where week_id=wid;
 if not found then return null; end if;
 select * into w from public.weeks where id=wid;
 -- This definer RPC must respect the same private draft boundary as the tables.
 if w.questions_released_at is null and not private.is_commissioner() then return null; end if;
 select * into cal from public.season_calendar where season_id=r.season_id and round_number=r.round_number;
 schedule_pending:=cal.finalize_not_before is not null and now()<cal.finalize_not_before;
 select count(*) filter(where counts_for_score),count(*) filter(where counts_for_score and result is not null and result<>'null'::jsonb) into total,decided from public.questions where week_id=wid;
 if r.status='finalized' then
   select coalesce(jsonb_agg(to_jsonb(rr)||jsonb_build_object('display_name',p.display_name,'sort_index',rr.round_rank) order by rr.round_rank),'[]') into rows from public.playoff_round_results rr join public.profiles p on p.id=rr.user_id where round_id=r.id;
 else rows:=private.playoff_projection(r.id); end if;
 select count(*) filter(where exists(select 1 from jsonb_array_elements(rows) entry where entry->>'user_id'=s.user_id::text)),count(*) filter(where not exists(select 1 from jsonb_array_elements(rows) entry where entry->>'user_id'=s.user_id::text)) into submitted,fun from public.submissions s join public.playoff_entries e on e.user_id=s.user_id and e.season_id=r.season_id where s.week_id=wid;
 select md5(jsonb_build_object('week',to_jsonb(w),'round',to_jsonb(r),'rows',rows,
 'questions',(select jsonb_agg(to_jsonb(q) order by q.id) from public.questions q where week_id=wid),
 'picks',(select jsonb_agg(to_jsonb(p) order by p.user_id,p.question_id) from public.picks p where week_id=wid),
 'submissions',(select jsonb_agg(to_jsonb(s) order by s.user_id) from public.submissions s where week_id=wid))::text) into revision;
 return jsonb_build_object('round',to_jsonb(r),'week',to_jsonb(w),'rows',rows,'revision',revision,'question_count',total,'decided_count',decided,
 'ends_on',cal.ends_on,'finalize_not_before',cal.finalize_not_before,'schedule_pending',schedule_pending,
 'submitted',submitted,'fun_submitted',fun,'locked',w.lock_at<=now() or w.status='published',
 'tiebreaker_pending',not private.playoff_number_ok(w.tiebreaker_result),
 'ready',not schedule_pending and total>0 and total=decided and private.playoff_number_ok(w.tiebreaker_result) and w.lock_at<=now());
end $function$;

-- Server-only. The clock, season id, actor and revision are never supplied by a client.
-- An absent/incomplete card, stale standings or unresolved ties leave the draft intact.
create function private.release_playoff_opener()
returns text language plpgsql set search_path='' as $$
declare
  sid uuid;
  settings public.postseason_seasons;
  draft private.playoff_opener_drafts;
  card public.weeks;
  seeds jsonb;
  launched jsonb;
begin
  select p.season_id into sid from public.postseason_seasons p join public.seasons s on s.id=p.season_id
    where s.year=2026 and p.opener_release_at is not null;
  if sid is null then return 'unconfigured'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
  select * into strict settings from public.postseason_seasons where season_id=sid for update;
  if clock_timestamp()<settings.opener_release_at then return 'early'; end if;
  if clock_timestamp()>=settings.opener_release_at+interval '1 hour' then return 'expired'; end if;
  if settings.status='scheduled' then
    select * into draft from private.playoff_opener_drafts where season_id=sid for update;
    if not found or draft.saved_at>settings.opener_release_at then return 'no draft'; end if;
    if (select count(*) from public.weeks where season_id=sid and phase='regular' and status='published')<>settings.regular_week_count then
      return 'regular season pending';
    end if;
    seeds:=private.playoff_seed_preview(sid);
    if exists(select 1 from jsonb_array_elements(seeds) x where (x->>'tie_count')::int>1) then
      return 'seed decision required';
    end if;
    launched:=private.open_playoff_card(sid,true,jsonb_build_object('revision',md5(seeds::text)),draft.saved_by);
  end if;
  select w.* into card from public.weeks w join public.playoff_rounds r on r.week_id=w.id and r.season_id=sid
    where w.season_id=sid and w.phase='playoff' and w.playoff_round=1 and w.is_active
      and w.status='draft' and r.round_number=1 and r.status='live' for update of w;
  if not found then raise exception 'No active playoff opener.'; end if;
  if card.questions_released_at is not null then return 'already released'; end if;
  if launched is null and not exists(select 1 from public.questions where week_id=card.id) then
    return 'no draft';
  end if;
  if launched is null and (card.created_at>settings.opener_release_at or
     exists(select 1 from public.questions where week_id=card.id and created_at>settings.opener_release_at)) then
    return 'late edits require manual release';
  end if;
  update public.weeks set questions_released_at=clock_timestamp()
    where id=card.id and questions_released_at is null;
  return 'released';
end $$;
revoke all on function private.release_playoff_opener() from public,anon,authenticated;

-- pg_cron runs in UTC. Start at 15:00 UTC / 10:00 EST January 11, with a
-- bounded retry window for transient failures. The release function also
-- checks the year and time. No browser or signed-in commissioner is required.
do $install$
begin
  if current_setting('cron.timezone',true) not in ('UTC','GMT') then
    raise exception 'Check the scheduler time zone before installing the opener.';
  end if;
  perform cron.schedule('pickem-2027-playoff-opener','* 15 11 1 *',$job$
    do $run$
    declare result text;
    begin
      result:=private.release_playoff_opener();
      if result in ('released','already released','expired') or clock_timestamp()>=timestamptz '2027-01-11 15:59:00+00' then
        perform cron.unschedule('pickem-2027-playoff-opener');
      end if;
    end $run$;
  $job$);
end $install$;
