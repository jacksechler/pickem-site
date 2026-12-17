-- The notification worker reads one consistent, released, locked playoff card.
-- Access is restricted to the server. The browser receives only derived alerts.
create or replace function public.pickem_playoff_watch_snapshot(p_week_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with live as (
    select w.id as week_id, w.season_id, w.tiebreaker_result as actual,
           r.id as round_id, r.label, r.round_number, r.participants_after, r.participants_before
    from public.weeks w
    join public.playoff_rounds r on r.week_id = w.id and r.season_id = w.season_id
    join public.postseason_seasons s on s.season_id = w.season_id
    where w.id = p_week_id and w.is_active and w.phase = 'playoff'
      and w.questions_released_at is not null and w.lock_at <= now() and w.status <> 'published'
      and s.status = 'live' and r.status = 'live'
  ), people as (
    select e.user_id, p.display_name, p.username, e.seed, e.current_total,
           s.user_id is not null as submitted,
           case when s.tiebreaker_answer::text not in ('NaN','Infinity','-Infinity')
             then trim_scale(s.tiebreaker_answer)::text end as guess,
           dense_rank() over (order by case when l.actual::text not in ('NaN','Infinity','-Infinity')
             and s.tiebreaker_answer::text not in ('NaN','Infinity','-Infinity')
             then abs(s.tiebreaker_answer - l.actual) end asc nulls last) as tie_rank
    from live l
    join public.playoff_entries e on e.season_id = l.season_id and e.status = 'active'
    join public.profiles p on p.id = e.user_id
    left join public.submissions s on s.week_id = l.week_id and s.user_id = e.user_id
  ), card as (
    select q.id, q.position, q.prompt, q.sport, q.answer_options, q.result,
           coalesce((select jsonb_object_agg(p.user_id::text, p.answer)
             from public.picks p join people m on m.user_id = p.user_id and m.submitted
             where p.week_id = q.week_id and p.question_id = q.id
               and p.answer is not null and p.answer <> 'null'::jsonb), '{}'::jsonb) as picks
    from live l join public.questions q on q.week_id = l.week_id and q.counts_for_score
  ), snapshot as (
    select jsonb_build_object(
      'roundId', l.round_id, 'weekId', l.week_id, 'label', l.label, 'round', l.round_number,
      'cut', l.participants_after, 'field', l.participants_before,
      'actualKnown', coalesce(l.actual::text not in ('NaN','Infinity','-Infinity'),false),
      'people', (select jsonb_agg(jsonb_build_object('id',user_id,'name',display_name,'username',username,
          'seed',seed,'base',current_total,'guess',guess,'tieRank',tie_rank) order by seed) from people),
      'questions', coalesce((select jsonb_agg(jsonb_build_object('id',id,'sport',sport,'prompt',prompt,
          'options',answer_options,'result',result,'picks',picks) order by position,id) from card),'[]'::jsonb)
    ) as value from live l
  )
  select value || jsonb_build_object('revision',md5(value::text)) from snapshot;
$$;
revoke all on function public.pickem_playoff_watch_snapshot(uuid) from public, anon, authenticated;
grant execute on function public.pickem_playoff_watch_snapshot(uuid) to service_role;

-- Claims and source revision are checked at the same database statement snapshot.
create or replace function public.pickem_claim_playoff_watch(p_week_id uuid, p_revision text, p_events jsonb)
returns table(event_key text) language sql volatile security invoker set search_path = '' as $$
  with snapshot as materialized (select public.pickem_playoff_watch_snapshot(p_week_id) as card),
  fresh as (
    select card from snapshot where card->>'revision' = p_revision
  ), events as (
    select item->>'key' as key, (item->>'userId')::uuid as user_id
    from fresh cross join lateral jsonb_array_elements(p_events) as e(item)
    where item->>'key' like ('playoff-watch:' || (card->>'roundId') || ':%')
  )
  insert into public.notification_automation_log(event_key,kind,week_id,user_id)
  select key,'playoff_elimination_watch',p_week_id,user_id from events
  on conflict on constraint notification_automation_log_pkey do nothing
  returning notification_automation_log.event_key;
$$;
revoke all on function public.pickem_claim_playoff_watch(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.pickem_claim_playoff_watch(uuid,text,jsonb) to service_role;
notify pgrst, 'reload schema';
