-- Skill ratings, friendships, a way back in after a forgotten password, and evidence for reports.

alter table users
  add column rating         integer not null default 1000,
  add column recovery_hash  text,                           -- of the code shown once at sign-up
  add column open_requests  boolean not null default true;  -- whether strangers may ask to be friends

drop index users_world_rank;
drop index users_country_rank;
create index users_world_rank on users (rating desc, ranked_wins desc, id)
  where ranked_wins + ranked_losses + ranked_draws > 0;
create index users_country_rank on users (country, rating desc, ranked_wins desc, id)
  where ranked_wins + ranked_losses + ranked_draws > 0;
create index users_name_search on users (lower(username) text_pattern_ops);

alter table match_players add column change integer not null default 0;  -- rating won or lost

create table friends (
  id           integer generated always as identity primary key,
  sender_id    integer not null references users (id) on delete cascade,
  receiver_id  integer not null references users (id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  check (sender_id <> receiver_id)
);
-- one row per pair, whoever asked first
create unique index friends_pair on friends (least(sender_id, receiver_id), greatest(sender_id, receiver_id));
create index friends_sender on friends (sender_id);
create index friends_receiver on friends (receiver_id);
alter table friends enable row level security;

alter table reports add column chat jsonb;  -- the last messages in the room
