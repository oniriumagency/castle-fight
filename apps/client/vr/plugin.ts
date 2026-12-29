import type { Plugin } from 'vite';

/**
 * On a Meta Quest the game opens in its VR version (`/vr/`). The jump is a few
 * lines at the very top of the flat page, so the headset does not download
 * the flat game first. Invite links (`?room=`) and `?plano` stay on the flat page.
 */
const JUMP = `(() => {
  const q = new URLSearchParams(location.search);
  if (/OculusBrowser|Quest/i.test(navigator.userAgent) && navigator.xr && !q.has('room') && !q.has('plano')) location.replace('__BASE__vr/');
})();`;

export function openInVr(): Plugin {
  let base = '/';
  return {
    name: 'cardcraft-open-in-vr',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: (_html, { path }) => (path.includes('/vr/') ? [] : [{ tag: 'script', children: JUMP.replace('__BASE__', base), injectTo: 'head-prepend' }]),
  };
}
