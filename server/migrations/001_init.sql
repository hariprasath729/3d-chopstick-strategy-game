-- Players, their sessions and pictures, and every finished online match.
-- The server applies this by itself when it starts.

create table avatars (
  hash        text primary key,
  image       bytea not null,
  created_at  timestamptz not null default now()
);

create table users (
  id             integer generated always as identity primary key,
  player_id      text not null unique,            -- shown to players, safe to share
  username       text not null,
  email          text,
  password_hash  text,                            -- null when the account only uses Google
  google_sub     text unique,
  country        text not null check (country ~ '^[A-Z]{2}$'),
  avatar         text references avatars (hash),

  -- every online match, friends included
  wins    integer not null default 0,
  losses  integer not null default 0,
  draws   integer not null default 0,

  -- matchmaking only: this is what the leaderboard counts
  ranked_wins    integer not null default 0,
  ranked_losses  integer not null default 0,
  ranked_draws   integer not null default 0,
  streak         integer not null default 0,
  best_streak    integer not null default 0,

  created_at  timestamptz not null default now(),
  banned_at   timestamptz,                        -- set this to lock somebody out
  constraint users_can_log_in check (password_hash is not null or google_sub is not null)
);
create unique index users_username_key on users (lower(username));
create unique index users_email_key on users (lower(email));
create index users_world_rank on users (ranked_wins desc, ranked_losses, id)
  where ranked_wins + ranked_losses + ranked_draws > 0;
create index users_country_rank on users (country, ranked_wins desc, ranked_losses, id)
  where ranked_wins + ranked_losses + ranked_draws > 0;

create table sessions (
  token_hash  text primary key,                   -- the token itself only exists in the player's cookie
  user_id     integer not null references users (id) on delete cascade,
  expires_at  timestamptz not null
);
create index sessions_user on sessions (user_id);

create table matches (
  id          uuid primary key,
  friend      boolean not null,
  ranked      boolean not null,
  variant     text not null check (variant in ('rollover', 'cutoff', 'exact')),
  sacrifice   boolean not null,
  reason      text not null,
  turns       integer not null,
  winner_id   integer references users (id) on delete set null,
  low_id      integer not null,                   -- both players, smaller id first
  high_id     integer not null,
  log         jsonb not null,                     -- every move, enough to replay the match
  started_at  timestamptz not null,
  ended_at    timestamptz not null
);
create index matches_pair on matches (low_id, high_id, ended_at) where ranked;

create table match_players (
  match_id  uuid not null references matches (id) on delete cascade,
  seat      smallint not null check (seat in (0, 1)),
  user_id   integer not null references users (id) on delete cascade,
  result    text not null check (result in ('win', 'loss', 'draw')),
  ranked    boolean not null,
  ended_at  timestamptz not null,
  primary key (match_id, seat)
);
create index match_players_recent on match_players (user_id, ended_at desc);

-- Ranked results per player per day (UTC), so weekly and monthly boards never scan all matches.
create table player_days (
  user_id  integer not null references users (id) on delete cascade,
  day      date not null,
  wins     integer not null default 0,
  losses   integer not null default 0,
  draws    integer not null default 0,
  primary key (user_id, day)
);
create index player_days_day on player_days (day);

create table reports (
  id           integer generated always as identity primary key,
  reporter_id  integer not null references users (id) on delete cascade,
  reported_id  integer not null references users (id) on delete cascade,
  match_id     uuid,
  reason       text not null,
  created_at   timestamptz not null default now()
);

-- Supabase publishes every table in this schema through its web API. Row level security without
-- any policy shuts that door; the game server owns the tables, so it is not affected.
alter table avatars           enable row level security;
alter table users             enable row level security;
alter table sessions          enable row level security;
alter table matches           enable row level security;
alter table match_players     enable row level security;
alter table player_days       enable row level security;
alter table reports           enable row level security;
alter table schema_migrations enable row level security;
