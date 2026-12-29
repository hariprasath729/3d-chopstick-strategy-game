import { useEffect, useLayoutEffect, useRef } from 'react';
import { progress, totalScore } from '../game/saved';
import { logoLines } from '../lib/glyphs';
import { useStore } from '../lib/store';
import { online, useOnline } from '../online/online';
import { levelOf } from '../online/protocol';
import type { GameStage } from '../scene/types';
import { Button, StickButton } from './controls';
import { PersonIcon, RankIcon, RulesIcon, SettingsIcon } from './icons';
import { Avatar, OnlineDot } from './online/parts';
import { StickText } from './StickText';

const LOGO = logoLines();

export interface MenuActions {
  onOnline(): void;
  onFriends(): void;
  onComputer(): void;
  onLocal(): void;
  onLeaderboard(): void;
  onProfile(): void;
  onSettings(): void;
  onRules(): void;
}

export function Menu({ stage, ...go }: { stage: GameStage } & MenuActions) {
  const logo = useRef<HTMLHeadingElement>(null);
  const { levels } = useStore(progress);
  const { server, count, me, link, friends } = useOnline();
  const asking = friends?.incoming.length ?? 0;
  const beaten = Object.keys(levels).length;

  // the 3D logo is laid over this heading, so the page decides where it goes
  useLayoutEffect(() => {
    const el = logo.current;
    if (!el) return;
    stage.setLogo(el);
    const ro = new ResizeObserver(() => stage.setLogo(el));
    ro.observe(el);
    return () => {
      ro.disconnect();
      stage.setLogo(null);
    };
  }, [stage]);

  // keeps the number of players fresh while somebody is deciding
  useEffect(() => {
    void online.check();
    const t = window.setInterval(() => !document.hidden && void online.check(), 20_000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <main className="menu">
      <h1 ref={logo} className="menu-logo" style={{ aspectRatio: `${LOGO.width} / ${LOGO.height}` }}>
        <span className="sr-only">3D Chopsticks</span>
        {stage.plain && (
          <>
            <StickText text="3D CHOP" hidden className="w-full" />
            <StickText text="STICKS" hidden className="w-full" />
          </>
        )}
      </h1>
      <p className="menu-line">Tap your fingers onto theirs. A hand that reaches five is out.</p>
      <nav aria-label="Main menu">
        <div className="menu-nav">
          <StickButton wood onClick={go.onOnline}>
            Play online
            {server === 'up' && count !== null && count > 0 && (
              <span className="menu-count">
                <span className="dot" data-on /> {count.toLocaleString('en')} online
              </span>
            )}
            {server === 'down' && (
  <span
    className="menu-count"
    style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
  >
    <span
      aria-hidden="true"
      style={{
        width: "8px",
        height: "8px",
        borderRadius: "50%",
        backgroundColor: "#ef4444",
        flexShrink: 0,
        transform: "translateY(1px)",
      }}
    />
    server down
  </span>
)}

          </StickButton>
          <StickButton onClick={go.onFriends}>
            Play with friends
            {asking > 0 && (
              <span className="menu-count menu-asking">
                {asking} {asking === 1 ? 'request' : 'requests'}
              </span>
            )}
          </StickButton>
          <StickButton onClick={go.onComputer}>Play with computer</StickButton>
          <StickButton onClick={go.onLocal}>Local multiplayer</StickButton>
        </div>
        <div className="menu-more">
          {me && (
            <Button className="menu-me" onClick={go.onProfile}>
              <Avatar of={me} />
              <span>
                <span className="menu-me-name">
                  {me.name} <OnlineDot on={link === 'live'} />
                </span>
                <span className="menu-me-line">
                  {me.guest ? `Guest · ${me.wins + me.losses + me.draws} matches` : `Rating ${me.rating.toLocaleString('en')}, level ${levelOf(me)}, ${me.wins} ${me.wins === 1 ? 'win' : 'wins'}, ${me.losses} ${me.losses === 1 ? 'loss' : 'losses'}`}
                </span>
              </span>
              <span className="sr-only">My profile</span>
            </Button>
          )}
          <Button onClick={go.onLeaderboard}>
            <RankIcon /> Global leaderboard
          </Button>
          {!me && (
            <Button onClick={go.onProfile}>
              <PersonIcon /> My profile
            </Button>
          )}
          <Button onClick={go.onSettings}>
            <SettingsIcon /> Settings
          </Button>
          <Button onClick={go.onRules}>
            <RulesIcon /> Game rules
          </Button>
        </div>
      </nav>
      {beaten > 0 && (
        <p className="menu-best">
          Solo levels: <strong>{totalScore(levels).toLocaleString('en')}</strong> points, {beaten} of 12 beaten
        </p>
      )}
      {stage.plain && <p className="menu-best">This browser has 3D graphics switched off, so hands are shown as numbers. Everything else works.</p>}
    </main>
  );
}
