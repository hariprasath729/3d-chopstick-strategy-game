-- Short lived players have their own records. Upgraded match rows keep their history.
alter table users add column default_avatar smallint not null default 0 check (default_avatar between 0 and 5);

create table guest_players (
  id             integer generated always as identity primary key,
  player_id      text not null unique,
  username       text not null,
  country        text not null check (country ~ '^[A-Z]{2}$'),
  default_avatar smallint not null default 0 check (default_avatar between 0 and 5),
  wins           integer not null default 0,
  losses         integer not null default 0,
  draws          integer not null default 0,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null
);
create unique index guest_players_username_key on guest_players (lower(username));
create index guest_players_expiry on guest_players (expires_at);

create table guest_sessions (
  token_hash text primary key,
  guest_id   integer not null references guest_players (id) on delete cascade,
  expires_at timestamptz not null
);
create index guest_sessions_guest on guest_sessions (guest_id);

create table guest_matches (
  guest_id       integer references guest_players (id) on delete cascade,
  user_id        integer references users (id) on delete cascade,
  match_id       uuid not null,
  opponent_id    text not null,
  opponent_name  text not null,
  opponent_country text not null,
  opponent_avatar smallint not null default 0,
  result         text not null check (result in ('win', 'loss', 'draw')),
  reason         text not null,
  variant        text not null check (variant in ('rollover', 'cutoff', 'exact')),
  friend         boolean not null,
  turns          integer not null,
  ended_at       timestamptz not null,
  primary key (match_id, opponent_id),
  check ((guest_id is null) <> (user_id is null))
);
create index guest_matches_recent on guest_matches (guest_id, ended_at desc) where guest_id is not null;
create index guest_matches_user_recent on guest_matches (user_id, ended_at desc) where user_id is not null;

alter table guest_players enable row level security;
alter table guest_sessions enable row level security;
alter table guest_matches enable row level security;
