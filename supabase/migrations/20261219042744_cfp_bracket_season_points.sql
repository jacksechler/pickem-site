-- Keep the optional bracket result separate from weekly points and placement.
-- Record it once on the most recent published regular-season score at decision time.
alter table public.week_scores add column cfp_bracket_points integer not null default 0;
comment on column public.week_scores.cfp_bracket_points is
  'One-time CFP bracket change to the season total. Excluded from weekly results.';

CREATE OR REPLACE FUNCTION private.playoff_seed_preview(sid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with last_week as (
   select id,tiebreaker_result
   from public.weeks
   where season_id=sid and phase='regular' and status='published'
   order by number desc
   limit 1
 ),
 totals as (
   select r.user_id,p.display_name,
     coalesce(sum(sc.total_points + sc.cfp_bracket_points),0) points,
     coalesce(sum(sc.correct_count),0)::integer correct,
     count(*) filter(where sc.placement=1)::integer wins,
     (select case
        when private.playoff_number_ok(s.tiebreaker_answer) and private.playoff_number_ok(w.tiebreaker_result)
        then abs(s.tiebreaker_answer-w.tiebreaker_result)
      end
      from last_week w
      left join public.submissions s on s.week_id=w.id and s.user_id=r.user_id) distance
   from private.playoff_roster() r
   join public.profiles p on p.id=r.user_id
   left join public.week_scores sc on sc.user_id=r.user_id
     and sc.week_id in (
       select id from public.weeks
       where season_id=sid and phase='regular' and status='published'
     )
   group by r.user_id,p.display_name
 ),
 ranked as (
   select *,
     row_number() over(order by points desc,correct desc,wins desc,distance asc nulls last,user_id)::integer seed
   from totals
 )
 select coalesce(
   jsonb_agg(
     to_jsonb(ranked) || jsonb_build_object('starting_bonus',private.playoff_start_bonus(seed))
     order by seed
   ),
   '[]'::jsonb
 )
 from ranked;
$function$;
