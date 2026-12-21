-- Season standings use only published, regular-season scores. Head-to-head
-- matchups count only within the group still tied after points, correct and wins.
create or replace function private.playoff_seed_preview(sid uuid)
returns jsonb language sql stable security definer set search_path='' as $$
with scores as (
  select s.user_id,s.week_id,s.placement,s.correct_count,
    s.total_points+s.cfp_bracket_points points,
    case when private.playoff_number_ok(s.tiebreaker_answer)
          and private.playoff_number_ok(w.tiebreaker_result)
         then abs(s.tiebreaker_answer-w.tiebreaker_result) end delta
  from public.week_scores s join public.weeks w on w.id=s.week_id
  where w.season_id=sid and w.phase='regular' and w.status='published'
), totals as (
  select r.user_id,p.display_name,coalesce(sum(s.points),0) points,
    coalesce(sum(s.correct_count),0)::integer correct,
    count(*) filter(where s.placement=1)::integer wins,
    avg(s.delta) average_delta
  from private.playoff_roster() r join public.profiles p on p.id=r.user_id
  left join scores s on s.user_id=r.user_id
  group by r.user_id,p.display_name
), records as (
  select a.user_id, sum(sign(y.placement-x.placement))::integer head_to_head
  from totals a join totals b using (points,correct,wins)
  join scores x on x.user_id=a.user_id
  join scores y on y.user_id=b.user_id and y.week_id=x.week_id
  where a.user_id<>b.user_id and x.placement>0 and y.placement>0
  group by a.user_id
), ranked as (
  select t.*,coalesce(h.head_to_head,0) head_to_head,
    rank() over(order by points desc,correct desc,wins desc,
      coalesce(h.head_to_head,0) desc,average_delta asc nulls last)::integer seed
  from totals t left join records h using(user_id)
), ready as (
  select *,count(*) over(partition by seed)::integer tie_count from ranked
)
select coalesce(jsonb_agg(to_jsonb(ready) || jsonb_build_object('starting_bonus',
  case when tie_count=1 then private.playoff_start_bonus(seed) end)
  order by seed,display_name,user_id),'[]'::jsonb) from ready;
$$;

-- A complete five-way criteria match shares a rank. Playoff slots must be
-- unique. Accept an explicit order only among still-tied members, after the
-- existing commissioner, season, schedule and stale-preview checks.
do $migration$
declare
  body text := pg_get_functiondef('private.postseason_action_schedule_legacy(text,jsonb)'::regprocedure);
  anchor text := 'for item in select value from jsonb_array_elements(rows) loop';
  addition text := $insert$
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
  $insert$;
begin
  if array_length(string_to_array(body,anchor),1)<>2 then
    raise exception 'Expected a single playoff seed insertion loop';
  end if;
  execute replace(body,anchor,addition || anchor);
end
$migration$;
