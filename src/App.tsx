import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sound } from './audio/Sound';
import { match } from './game/Match';
import { settings } from './game/saved';
import type { LocalConfig } from './game/Table';
import { useStore } from './lib/store';
import { online, useOnline } from './online/online';
import { PlainStage } from './scene/PlainStage';
import { Stage } from './scene/Stage';
import type { GameStage, View } from './scene/types';
import { HistoryDialog, NoServerDialog, PauseDialog, ReplacedDialog, RulesDialog, SettingsDialog } from './ui/Dialogs';
import { Game } from './ui/Game';
import { Menu } from './ui/Menu';
import { Account } from './ui/online/Account';
import { Friends } from './ui/online/Friends';
import { Leaderboard } from './ui/online/Leaderboard';
import { InvitationCard } from './ui/online/MyFriends';
import { Profile } from './ui/online/Profile';
import { Versus } from './ui/online/Versus';
import { Setup } from './ui/Setup';
import { TableContext } from './ui/table';

if (import.meta.env.DEV) Object.assign(window, { __match: match, __online: online });

type Screen = 'menu' | 'cpu' | 'duel' | 'account' | 'versus' | 'friends' | 'leaderboard' | 'profile' | 'game';
type DialogName = 'rules' | 'settings' | 'pause' | 'history' | 'noserver';
/** Pages that need an account. */
type Members = 'versus' | 'friends' | 'profile';

const WHY: Record<Members, string> = {
  versus: 'Pick a name and you can play anybody in the world.',
  friends: 'Pick a name, so your friend knows who they’re playing.',
  profile: 'An account keeps your wins, your rank and your match history.',
};

/** The room code in an invitation link, taken out of the address so a reload does not join again. */
function takeInvite() {
  const code = new URLSearchParams(location.search).get('room');
  if (!code || !/^\d{6}$/.test(code)) return null;
  history.replaceState(null, '', location.pathname);
  return code;
}

export default function App() {
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<GameStage | null>(null);
  const [screen, setScreen] = useState<Screen>('menu');
  // a stack, so closing Rules opened from Pause goes back to Pause
  const [dialogs, setDialogs] = useState<DialogName[]>([]);
  const [localMode, setLocalMode] = useState<LocalConfig['mode']>('duel');
  const [playingOnline, setPlayingOnline] = useState(false);
  const [after, setAfter] = useState<Members>('profile');
  const [savingGuest, setSavingGuest] = useState(false);
  const [invite, setInvite] = useState(takeInvite);
  const [hidden, setHidden] = useState(document.hidden);
  const prefs = useStore(settings);
  const o = useOnline();
  const { room, search, me } = o;
  const dialog = dialogs[dialogs.length - 1];
  const table = playingOnline ? online.table : match;

  useEffect(() => {
    let gone = false;
    let made: GameStage | null = null;
    Stage.create(host.current!, overlay.current!)
      .catch((e: unknown): GameStage => {
        console.warn('3D view unavailable, using the plain board.', e);
        return new PlainStage();
      })
      .then((s) => {
        if (gone) return s.dispose();
        made = s;
        match.attach(s);
        online.table.attach(s);
        setStage(s);
      });
    return () => {
      gone = true;
      made?.dispose();
    };
  }, []);

  // each player picks their own hands, and online the opponent brings theirs
  const theirTone = room?.seats[1]?.card.tone;
  useEffect(() => {
    stage?.configure({ ...prefs, turnView: prefs.turnView && !playingOnline && localMode === 'duel', tones: [prefs.tones[0], theirTone ?? prefs.tones[1]] });
    sound.setEffects(prefs.sfx, prefs.sfxVolume);
    sound.setMusic(prefs.music, prefs.musicVolume);
  }, [stage, prefs, playingOnline, localMode, theirTone]);

  useEffect(() => {
    if (!stage || screen === 'game') return;
    if (screen !== 'versus' && screen !== 'friends') stage.seat(1, true);
    stage.show(screen === 'menu' || screen === 'versus' ? screen : 'setup');
  }, [stage, screen]);

  // browsers hold audio until the first gesture
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useEffect(() => {
    const onChange = () => {
      setHidden(document.hidden);
      sound.suspend(document.hidden);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  useEffect(() => match.setPaused(hidden || Boolean(dialog)), [hidden, dialog]);

  const open = useCallback((d: DialogName) => setDialogs((all) => (all.includes(d) ? all : [...all, d])), []);
  const close = useCallback(() => setDialogs((all) => all.slice(0, -1)), []);
  const goTo = useCallback((s: Screen) => {
    setDialogs([]);
    if (s !== 'game') match.quit();
    setScreen(s);
  }, []);
  const start = (c: LocalConfig) => {
    setPlayingOnline(false);
    setLocalMode(c.mode);
    setScreen('game');
    match.start(c);
  };

  /* ---- online ---- */

  /** Opens a page for members, by way of the sign-up form if need be. */
  const enter = useCallback(
    async (to: Members) => {
      if (!(await online.check())) return open('noserver');
      if (!online.get().me) {
        setSavingGuest(false);
        setAfter(to);
        return goTo('account');
      }
      if (to === 'versus') online.search();
      goTo(to);
    },
    [goTo, open],
  );

  // just logged in: carry on to wherever they were going
  useEffect(() => {
    if (screen === 'account' && me && (!me.guest || !savingGuest)) {
      setSavingGuest(false);
      void enter(after);
    }
  }, [screen, me, after, enter, savingGuest]);

  useEffect(() => {
    if (stage && invite) void enter('friends');
    // once, when the table is ready
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // the room decides which page is up, also after a reload or on another device
  const roomId = room?.id;
  const phase = room?.phase;
  const gameId = room?.game?.id;
  useEffect(() => {
    if (!stage) return;
    if (!roomId) {
      setScreen((s) => (s === 'game' && playingOnline ? (search ? 'versus' : 'menu') : s === 'versus' && !search ? 'menu' : s));
      return;
    }
    setInvite(null);
    setDialogs((d) => (phase === 'over' ? d : []));
    if (phase === 'lobby') goTo('friends');
    else if (phase === 'starting') goTo('versus');
    else {
      match.quit();
      setPlayingOnline(true);
      setScreen('game');
    }
  }, [stage, roomId, phase, gameId, search, playingOnline, goTo]);

  // call people back from another tab
  const calling = hidden && (phase === 'starting' ? 'Opponent found' : phase === 'playing' && room?.game?.board.turn === 0 ? 'Your turn' : '');
  useEffect(() => {
    document.title = calling ? `${calling} | 3D Chopsticks` : '3D Chopsticks';
  }, [calling]);

  const leaveRoom = () => {
    if (room) void online.leave();
    goTo('menu');
  };

  return (
    <TableContext.Provider value={table}>
      <div className="app" data-screen={screen}>
        <div ref={host} className="stage" />
        <div className="vignette" />
        <Frames stage={stage} />
        <div ref={overlay} className="overlay" aria-hidden="true" />

        {!stage && (
          <div className="loading" role="status">
            <span className="loading-stick" />
            Loading
          </div>
        )}
        {stage && screen === 'menu' && (
          <Menu
            stage={stage}
            onOnline={() => void enter('versus')}
            onFriends={() => void enter('friends')}
            onComputer={() => goTo('cpu')}
            onLocal={() => goTo('duel')}
            onLeaderboard={() => goTo('leaderboard')}
            onProfile={() => void enter('profile')}
            onSettings={() => open('settings')}
            onRules={() => open('rules')}
          />
        )}
        {stage && (screen === 'cpu' || screen === 'duel') && <Setup key={screen} kind={screen} onBack={() => goTo('menu')} onStart={start} />}
        {stage && screen === 'account' && <Account why={WHY[after]} onBack={() => goTo('menu')} />}
        {stage && screen === 'versus' && (
          <Versus
            stage={stage}
            onCancel={() => {
              online.stopSearch();
              goTo('menu');
            }}
            onInvite={() => {
              online.stopSearch();
              goTo('friends');
            }}
          />
        )}
        {stage && screen === 'friends' && <Friends stage={stage} invite={invite} onBack={leaveRoom} />}
        {stage && screen === 'leaderboard' && <Leaderboard onBack={() => goTo('menu')} />}
        {stage && screen === 'profile' && <Profile onBack={() => goTo('menu')} onUpgrade={() => { setSavingGuest(true); setAfter('profile'); goTo('account'); }} />}
        {stage && screen === 'game' && (
          <Game
            stage={stage}
            onDialog={open}
            onSetup={() => goTo(localMode === 'duel' ? 'duel' : 'cpu')}
            onMenu={leaveRoom}
            onNext={() => void online.leave().then(() => enter('versus'))}
          />
        )}

        {stage && o.link === 'live' && <InvitationCard />}
        {o.toast && (
          <p key={o.toast.id} className="toast" role="status">
            {o.toast.text}
          </p>
        )}

        {o.link === 'replaced' ? (
          <ReplacedDialog />
        ) : (
          <>
            {dialog === 'rules' && <RulesDialog onClose={close} />}
            {dialog === 'settings' && <SettingsDialog onClose={close} />}
            {dialog === 'history' && <HistoryDialog onClose={close} />}
            {dialog === 'noserver' && <NoServerDialog onClose={close} onComputer={() => goTo('cpu')} onLocal={() => goTo('duel')} />}
            {dialog === 'pause' && (
              <PauseDialog opponent={playingOnline && phase === 'playing' ? (room?.seats[1]?.card.name ?? null) : null} onClose={close} onRules={() => open('rules')} onSettings={() => open('settings')} onLeave={leaveRoom} />
            )}
          </>
        )}
      </div>
    </TableContext.Provider>
  );
}

const VIEWS: View[] = ['menu', 'setup', 'versus', 'game', 'win'];

/**
 * Empty boxes positioned by the stylesheet, one per camera view. Whatever area a box covers is
 * where the camera frames the table, so responsive layout lives in CSS and nowhere else.
 */
function Frames({ stage }: { stage: GameStage | null }) {
  const refs = useRef<Partial<Record<View, HTMLDivElement | null>>>({});
  useLayoutEffect(() => {
    if (!stage) return;
    const measure = () =>
      VIEWS.forEach((v) => {
        const r = refs.current[v]?.getBoundingClientRect();
        if (r) stage.setInsets(v, { top: r.top, left: r.left, right: window.innerWidth - r.right, bottom: window.innerHeight - r.bottom });
      });
    measure();
    const ro = new ResizeObserver(measure);
    VIEWS.forEach((v) => refs.current[v] && ro.observe(refs.current[v]!));
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [stage]);
  return VIEWS.map((v) => <div key={v} ref={(el) => void (refs.current[v] = el)} className={`frame frame-${v}`} aria-hidden="true" />);
}
