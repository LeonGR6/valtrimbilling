-- The Calendar's Day view map (11 Dec 2026) draws the drive between two visits by road. Google
-- Routes already returns the route with the minutes the planner and the day-before traffic
-- check ask for; its shape is now kept next to them as Google's encoded polyline, so the map
-- needs no request of its own. Legs saved before this, or entered by hand without a Google
-- route, have none and the map joins them with a straight dashed line.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table valtrim.service_travel_estimates
  add column route_polyline text
    constraint service_travel_estimates_route_polyline_length
      check (char_length(route_polyline) between 1 and 20000);

comment on column valtrim.service_travel_estimates.route_polyline is
  'Google encoded polyline of the driving route the minutes came from, drawn by the Calendar day map. Null when Google gave no route.';

notify pgrst, 'reload schema';
commit;
