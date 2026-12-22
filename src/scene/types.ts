import type { Board, Fingers, Player, Side } from '../game/rules';

/** 0 A-left, 1 A-right, 2 B-left, 3 B-right. */
export type HandId = 0 | 1 | 2 | 3;
export const HANDS: HandId[] = [0, 1, 2, 3];
export const handId = (p: Player, s: Side) => (p * 2 + s) as HandId;
export const playerOf = (h: HandId) => (h >> 1) as Player;
export const sideOf = (h: HandId) => (h & 1) as Side;

export type View = 'menu' | 'setup' | 'versus' | 'game' | 'win';
/** Pixels of the viewport covered by interface on each edge. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Hints {
  selectable: HandId[];
  selected: HandId | null;
}

export interface Strike {
  from: HandId;
  to: HandId;
  /** Target before + attacker. */
  sum: number;
  /** What the target is left with. */
  after: number;
}

export interface SplitPlay {
  player: Player;
  before: Fingers;
  after: Fingers;
}

export interface StageEvents {
  onPick(hand: HandId): void;
  /** Dragged from one hand and let go over another. */
  onDrop(from: HandId, to: HandId): void;
}

export type Quality = 'auto' | 'high' | 'medium' | 'low';
/** How steeply the camera looks down on a match. */
export type Angle = 'low' | 'classic' | 'above';
export interface StageSettings {
  quality: Quality;
  /** Camera moves, shake and parallax. */
  motion: boolean;
  /** Bring the view round to whoever's turn it is. */
  turnView: boolean;
  tones: [number, number];
  angle: Angle;
}

/** What the match needs from the table. Implemented in 3D by Stage and without WebGL by PlainStage. */
export interface GameStage {
  readonly plain: boolean;
  bind(events: StageEvents): void;
  configure(s: StageSettings): void;
  setInsets(view: View, i: Insets): void;
  setLogo(el: HTMLElement | null): void;
  /** An element that should follow a hand on screen. */
  anchor(hand: HandId, el: HTMLElement | null): void;
  show(view: View, winner?: Player | null): void;
  reset(hands: Board['hands']): void;
  setTurn(p: Player | null): void;
  setHints(h: Hints): void;
  setFocus(h: HandId | null): void;
  strike(s: Strike, onImpact: () => void): Promise<void>;
  split(s: SplitPlay, onKnock: () => void): Promise<void>;
  celebrate(winner: Player | null): Promise<void>;
  /** Whether somebody sits on that side yet. An empty side is two resting fists in the dark. */
  seat(p: Player, taken: boolean): void;
  /** A reaction rising from a player's hands. */
  emote(p: Player, symbol: string): void;
  /** A score popping off a hand, in the colour of whoever earned it. */
  float(hand: HandId, text: string, by: Player): void;
  dispose(): void;
}
