import { useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { sound } from '../audio/Sound';
import { settings, setup } from '../game/saved';
import type { Rules, Side } from '../game/rules';
import { SERVER, api, sessionToken } from './api';
import { OnlineMatch, type Link } from './OnlineMatch';
import { isEmote, merge, wordText, type Closed, type FriendList, type Hello, type Invitation, type Me, type Message, type Moved, type PastMatch, type Refused, type Reply, type ReportReason, type RoomView, type Status } from './protocol';

const WORDS: Partial<Record<Refused, string>> = {
  offline: 'You’re not connected right now. Give it a moment.',
  timeout: 'The server is slow to answer. Try again.',
  slow_down: 'Not so fast. Wait a few seconds.',
  no_room: 'There’s no open room with that code.',
  full: 'That room already has two players.',
  started: 'They have already started without you.',
  removed: 'The host has removed you from that room.',
  not_ready: 'Your friend isn’t ready yet.',
  opponent_left: 'Your opponent has left.',
  busy: 'You’re still in another match.',
  no_links: 'Links and addresses aren’t allowed in chat.',
  not_friends: 'You can only invite friends.',
  friend_offline: 'They’ve just gone offline.',
  friend_busy: 'They’re in a match right now.',
};
class Problem extends Error {
  constructor(readonly code: Refused) {
    super(WORDS[code] ?? 'That didn’t work. Try again.');
  }
}

const CLOSED: Partial<Record<Closed, string>> = {
  removed: 'The host removed you from the room.',
  expired: 'The room closed because nobody was using it.',
  fell_through: 'They left before the match began. Looking for somebody else.',
};

export interface Said {
  id: number;
  /** 0 you, 1 your opponent. */
  by: 0 | 1;
  message: Message;
}

export interface OnlineState {
  /** Whether the game server has answered. */
  server: 'asking' | 'up' | 'down';
  googleClientId: string | null;
  /** Players online right now. */
  count: number | null;
  /** Undefined until we know. */
  me: Me | null | undefined;
  link: 'off' | 'connecting' | 'live' | 'lost' | 'replaced';
  rtt: number | null;
  search: { since: number } | null;
  room: RoomView | null;
  /** The conversation with the current opponent. */
  talk: Said[];
  /** Player ID of somebody you do not want to hear from. */
  muted: string | null;
  friends: FriendList | null;
  invitation: Invitation | null;
  toast: { id: number; text: string } | null;
}

/** Steady even if the computer's own clock is changed. */
const local = () => performance.timeOrigin + performance.now();
const INVITATION_MS = 60_000;

/** Your account, the connection to the game server and the room you are in. */
class Online implements Link {
  readonly table = new OnlineMatch(this);
  private state: OnlineState = {
    server: 'asking', googleClientId: null, count: null, me: undefined, link: 'off', rtt: null, search: null, room: null, talk: [], muted: null, friends: null, invitation: null, toast: null,
  };
  private readonly subs = new Set<() => void>();
  private socket: Socket | null = null;
  /** Server time minus ours, taken from the quickest of the last few round trips. */
  private offset = 0;
  private samples: { rtt: number; offset: number }[] = [];
  private pulse = 0;
  private toastTimer = 0;
  private invitationTimer = 0;
  private ids = 0;
  private waiting: (() => void)[] = [];

  readonly get = () => this.state;
  readonly subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  private set(patch: Partial<OnlineState>) {
    this.state = { ...this.state, ...patch };
    this.subs.forEach((f) => f());
  }

  now() {
    return local() + this.offset;
  }

  toast(text: string) {
    window.clearTimeout(this.toastTimer);
    this.set({ toast: { id: ++this.ids, text } });
    this.toastTimer = window.setTimeout(() => this.set({ toast: null }), 4500);
  }

  /* ---- the server and your account ---- */

  /** Asks whether there is a server, how many people are on it, and who we are. */
  async check(): Promise<boolean> {
    try {
      const s = await api<Status>('GET', '/status');
      if (this.state.me === undefined || this.state.server === 'down') this.enter((await api<{ user: Me | null }>('GET', '/me')).user);
      this.set({ server: 'up', count: s.online, googleClientId: s.googleClientId });
      return true;
    } catch {
      this.set({ server: 'down', count: null });
      return false;
    }
  }

  /** Logged in, or found to be logged in already. */
  enter(me: Me | null) {
    this.set({ me });
    if (me) this.connect();
  }

  async reload() {
    this.enter((await api<{ user: Me | null }>('GET', '/me')).user);
  }

  async logOut() {
    await api('POST', '/auth/logout').catch(() => {});
    window.google?.accounts.id.disableAutoSelect();
    this.disconnect();
    this.set({ me: null });
  }

  /* ---- the connection ---- */

  connect() {
    if (this.socket) return void (this.state.link === 'replaced' && (this.set({ link: 'connecting' }), this.socket.connect()));
    this.set({ link: 'connecting' });
    const s = (this.socket = io(SERVER || window.location.origin, {
      auth: (send) => send({ token: sessionToken() ?? undefined }),
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnectionDelay: 300,
      reconnectionDelayMax: 3000,
      timeout: 8000,
    }));
    s.on('hello', (h: Hello) => this.welcome(h));
    s.on('room', (room: RoomView | null, why?: Closed) => this.take(room, why));
    s.on('moved', (m: Moved) => this.moved(m));
    s.on('aim', (side: Side | null) => this.table.showAim(side));
    s.on('said', (m: Message) => this.heard(m));
    s.on('friends', () => void this.loadFriends());
    s.on('invited', (i: Invitation) => this.invited(i));
    s.on('replaced', () => this.set({ link: 'replaced', search: null }));
    s.on('disconnect', (why) => {
      if (this.state.link === 'replaced') return;
      this.set({ link: 'lost' });
      // the server is restarting: spread out, so everybody does not come back in the same instant
      if (why === 'io server disconnect') window.setTimeout(() => s.connect(), 200 + Math.random() * 1000);
    });
    s.on('connect_error', (e) => {
      if (e.message === 'login') {
        this.disconnect();
        this.set({ me: null });
      } else if (!s.active) window.setTimeout(() => s.connect(), 1500);
    });
    window.addEventListener('online', this.hurry);
    document.addEventListener('visibilitychange', this.hurry);
    this.pulse = window.setInterval(() => void this.sync(), 5000);
  }

  /** The network is back, or somebody is looking again: do not wait for the next attempt. */
  private readonly hurry = () => {
    const s = this.socket;
    if (document.hidden || !s || this.state.link === 'replaced') return;
    if (s.connected) void this.sync();
    else s.disconnect().connect();
  };

  private disconnect() {
    this.socket?.disconnect();
    this.socket = null;
    window.clearInterval(this.pulse);
    window.removeEventListener('online', this.hurry);
    document.removeEventListener('visibilitychange', this.hurry);
    this.table.leave();
    this.set({ link: 'off', rtt: null, search: null, room: null, talk: [], friends: null, invitation: null });
  }

  private welcome(h: Hello) {
    this.samples = [];
    this.offset = h.now - local();
    const lost = !h.room && this.state.room?.phase === 'playing' ? this.state.room.game?.id : undefined;
    this.set({ link: 'live', count: h.online });
    this.waiting.splice(0).forEach((f) => f());
    this.take(h.room);
    if (lost) void this.explain(lost);
    if (this.state.search && !h.room) this.askForMatch();
    void this.loadFriends();
    void this.sync().then(() => this.sync()).then(() => this.sync());
  }

  /** The match we were in is gone. Finds out whether it ended without us or the server lost it. */
  private async explain(game: string) {
    const { matches } = await api<{ matches: PastMatch[] }>('GET', '/me/history').catch(() => ({ matches: [] as PastMatch[] }));
    this.toast(matches.some((m) => m.id === game) ? 'You were away for too long and lost that match.' : 'The server restarted during your match, so it doesn’t count.');
  }

  /** Measures the round trip and sets our idea of the server's clock. */
  private async sync() {
    const sent = local();
    try {
      const r = await this.send<{ now: number; online: number }>('sync', { rtt: this.state.rtt });
      const rtt = local() - sent;
      this.samples = [...this.samples, { rtt, offset: r.now - (sent + rtt / 2) }].slice(-8);
      this.offset = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
      const recent = this.samples.slice(-5).map((x) => x.rtt).sort((a, b) => a - b);
      this.set({ rtt: Math.round(recent[recent.length >> 1]), count: r.online });
    } catch {
      /* the next one will tell */
    }
  }

  send<T = null>(event: string, data: object = {}): Promise<T> {
    return new Promise((done, fail) => {
      if (!this.socket?.connected || this.state.link !== 'live') return fail(new Problem('offline'));
      this.socket.timeout(5000).emit(event, data, (late: Error | null, r: Reply<T>) => (late ? fail(new Problem('timeout')) : r.ok ? done(r.data) : fail(new Problem(r.error))));
    });
  }

  /** Sends, waiting for the connection if it is just being made. Problems go to the player. */
  private async ask<T = null>(event: string, data?: object): Promise<{ data: T } | null> {
    try {
      if (this.state.link !== 'live') await Promise.race([new Promise<void>((r) => this.waiting.push(r)), new Promise<void>((r) => window.setTimeout(r, 6000))]);
      return { data: await this.send<T>(event, data) };
    } catch (e) {
      this.toast((e as Error).message);
      return null;
    }
  }

  refresh() {
    this.send<RoomView | null>('view').then((room) => this.take(room), () => {});
  }

  /* ---- the room ---- */

  private take(room: RoomView | null, why?: Closed) {
    const old = this.state.room;
    if (!room) {
      this.table.leave();
      this.set({ room: null, talk: [] });
      if (why && CLOSED[why]) this.toast(CLOSED[why]);
      if (why === 'fell_through') this.search();
      return;
    }
    if (old?.id === room.id && room.v < old.v) return; // overtaken by something newer
    const met = room.seats[1] && old?.seats[1]?.card.id !== room.seats[1].card.id;
    this.set({ room, search: null, invitation: null, ...(met ? { talk: [], muted: null } : {}) });
    if (met && room.phase !== 'playing') sound.play('found');
    this.table.sync(room);
  }

  private moved(m: Moved) {
    const old = this.state.room;
    const room = old && merge(old, m);
    if (!room) return this.refresh();
    if (room === old) return;
    this.set({ room });
    this.table.sync(room, m.playAt);
  }

  private heard(message: Message) {
    if (!settings.get().chat || this.state.room?.seats[1]?.card.id === this.state.muted) return;
    sound.play('message');
    this.show(1, message);
  }
  private show(by: 0 | 1, message: Message) {
    this.set({ talk: [...this.state.talk, { id: ++this.ids, by, message }].slice(-40) });
    if ('word' in message && isEmote(message.word)) this.table.emote(by, wordText(message.word));
  }

  /* ---- what the player can do ---- */

  search() {
    this.set({ search: { since: local() }, invitation: null });
    this.askForMatch();
  }
  /** Repeated with every reconnection, and when the wanted rules change. */
  askForMatch() {
    if (this.state.link === 'live') this.send('search', { variants: setup.get().online, tone: settings.get().tones[0] }).catch((e: Problem) => (e.code === 'busy' ? this.refresh() : this.toast(e.message)));
  }
  stopSearch() {
    this.set({ search: null });
    this.send('stop').catch(() => {});
  }
  searchedFor() {
    return this.state.search ? local() - this.state.search.since : 0;
  }

  create = (rules: Rules) => this.ask('create', { rules, tone: settings.get().tones[0] });
  join = (code: string) => this.ask('join', { code, tone: settings.get().tones[0] });
  setRules = (rules: Rules) => this.ask('rules', { rules });
  ready = (on: boolean) => this.ask('ready', { on });
  begin = () => this.ask('begin');
  kick = () => this.ask('kick');
  again = () => this.ask('again');
  backToLobby = () => this.ask('lobby');
  resign = () => this.ask('resign');
  report = async (reason: ReportReason) => (await this.ask('report', { reason })) && this.toast('Thanks. We’ll take a look.');

  async leave() {
    if (await this.ask('leave')) return;
    // no connection: let go here, the server notices by itself
    this.take(null);
  }

  /** Shows the message the way the server passed it on, so both sides read the same. */
  async say(message: Message) {
    const sent = await this.ask<Message>('say', message);
    if (sent) this.show(0, sent.data);
    return sent !== null;
  }

  mute(id: string | null) {
    this.set({ muted: id });
  }

  /* ---- friends ---- */

  async loadFriends() {
    if (this.state.me?.guest) {
      this.set({ friends: null });
      return;
    }
    const friends = await api<FriendList>('GET', '/friends').catch(() => null);
    if (friends) this.set({ friends });
  }

  /** All of these answer with the whole list. Problems are thrown, for the page to show next to the name. */
  private async change(call: Promise<FriendList & { result?: string }>) {
    const { result, ...friends } = await call;
    this.set({ friends });
    return result;
  }
  askFriend = (username: string) => this.change(api('POST', '/friends', { username }));
  acceptFriend = (id: string) => this.change(api('POST', `/friends/${id}/accept`));
  dropFriend = (id: string) => this.change(api('DELETE', `/friends/${id}`));

  relation(id: string): 'friend' | 'asked' | 'asks' | null {
    const f = this.state.friends;
    if (f?.friends.some((x) => x.card.id === id)) return 'friend';
    if (f?.outgoing.some((c) => c.id === id)) return 'asked';
    return f?.incoming.some((c) => c.id === id) ? 'asks' : null;
  }

  invite = (id: string) => this.ask('invite', { player: id });

  private invited(invitation: Invitation) {
    if (this.state.room) return;
    window.clearTimeout(this.invitationTimer);
    this.set({ invitation });
    sound.play('found');
    this.invitationTimer = window.setTimeout(() => this.set({ invitation: null }), INVITATION_MS);
  }
  answer(yes: boolean) {
    const i = this.state.invitation;
    this.set({ invitation: null });
    if (!yes || !i) return;
    if (this.state.search) this.stopSearch();
    void this.join(i.code);
  }
}

export const online = new Online();
export const useOnline = () => useSyncExternalStore(online.subscribe, online.get);
