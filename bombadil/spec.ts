// Bombadil specification: every exported property and action generator is used.
// Manual: https://antithesishq.github.io/bombadil/browser/3-specification-language.html
import {always, eventually} from '@antithesishq/bombadil';
import {actions, extract, registerCustomAction, type Point} from '@antithesishq/bombadil/browser';
import {isAction, type Range} from '@antithesishq/bombadil/actions';
import {clicks} from '@antithesishq/bombadil/browser/defaults/actions';
import {sessionToken} from './session.gen.ts';

// Default properties: no console errors, uncaught exceptions, unhandled rejections or HTTP 4xx/5xx.
export * from '@antithesishq/bombadil/browser/defaults/properties';
// Default actions, except `clicks`, which is exported filtered below.
export {back, forward, inputs, navigation, reload, scroll, waitOnce} from '@antithesishq/bombadil/browser/defaults/actions';

// Buttons that leave the test on purpose:
// - "Log out" revokes the session on the server, and the test wallet cannot sign in again.
// - "Connect" starts Twitch's real OAuth, which rejects the E2E client id with HTTP 400.
const excludedButtons = ['Log out', 'Connect'];
const excludedRects = extract(state => [...state.document.querySelectorAll('button')]
  .filter(button => excludedButtons.includes(button.textContent?.trim() ?? ''))
  .map(button => { const {left, top, right, bottom} = button.getBoundingClientRect(); return {left, top, right, bottom}; }));
const onExcluded = ({x, y}: Point<Range>) => typeof x === 'number' && typeof y === 'number' &&
  excludedRects.current.some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
export const safeClicks = clicks.filter(action => !(isAction(action, 'Click') && onExcluded(action.Click.point)));

// The sign-in screen only offers Phantom, which Bombadil cannot drive. This action stores the
// session that scripts/bombadil-session.ts created for a test wallet and reloads, as the real flow does.
const signInScreen = extract(state => [...state.document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Continue with Phantom'));
const signIn = registerCustomAction('signIn', async (_document, window, token: string) => {
  window.localStorage.setItem('pointsToken', token);
  window.location.replace('/app#markets');
  window.location.reload();
});
export const signInWithTestWallet = actions(() => (signInScreen.current ? [signIn(sessionToken)] : []));

// /app first loads a tiny entry and then the app code, so after a load or reload the page has nothing to click
// for a moment. `waitOnce` waits only once in a row and the run would end with "no actions available":
// keep Wait always on offer, and fail if the app never renders.
const interactive = extract(state => state.document.querySelectorAll('button, a[href], input, textarea, select, [role="button"]').length > 0);
export const waitWhileLoading = actions(() => ['Wait']);
export const appRenders = eventually(() => interactive.current).within(20, 'seconds');

// Mobile-first rules from AGENTS.md, checked in every state Bombadil reaches.
const horizontalOverflow = extract(state => state.document.documentElement.scrollWidth - state.window.innerWidth);
export const noHorizontalScroll = always(() => horizontalOverflow.current <= 0);

// Layout size (offsetHeight), not getBoundingClientRect: the hover squash of .plot-button is a transform.
const smallButtons = extract(state => [...state.document.querySelectorAll('button')].flatMap(button => {
  const {offsetWidth: width, offsetHeight: height} = button;
  const visible = width > 0 && height > 0 && state.window.getComputedStyle(button).visibility !== 'hidden';
  return visible && height < 44 ? [`${(button.getAttribute('aria-label') ?? button.textContent ?? '').trim().slice(0, 40)} (${height}px)`] : [];
}));
export const buttonsAreTouchSized = always(() => smallButtons.current.length === 0);
