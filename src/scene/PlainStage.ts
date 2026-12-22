import { sound } from '../audio/Sound';
import type { GameStage, HandId, SplitPlay, Strike } from './types';

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
/** Where each hand sits, as a share of the screen. */
const PLACES = [[36, 58], [64, 58], [64, 34], [36, 34]];

/** Stands in when the browser cannot give us WebGL: same rules, same timing, flat hands. */
export class PlainStage implements GameStage {
  readonly plain = true;
  bind() {}
  configure() {}
  setInsets() {}
  setLogo() {}
  show() {}
  reset() {}
  setTurn() {}
  setHints() {}
  setFocus() {}
  seat() {}
  emote() {}
  float() {}
  dispose() {}

  anchor(hand: HandId, el: HTMLElement | null) {
    if (!el) return;
    el.style.left = `${PLACES[hand][0]}%`;
    el.style.top = `${PLACES[hand][1]}%`;
    el.style.transform = 'translate(-50%, -50%)';
  }

  async strike(s: Strike, onImpact: () => void) {
    await wait(260);
    onImpact();
    sound.play('hit');
    if (s.after === 0) sound.play('knockout');
    await wait(520);
  }

  async split(_: SplitPlay, onKnock: () => void) {
    await wait(200);
    onKnock();
    sound.play('split');
    await wait(460);
  }

  async celebrate() {
    await wait(700);
  }
}
