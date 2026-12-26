import { ON_ITCH } from '../app/platform';

/**
 * Sends a headset to the VR version when the game is opened there. Kept apart
 * from the rest of `vr/` so the flat game loads nothing else of it.
 */

/** `?plano` in the address: play the flat version in the headset's browser. */
export const FLAT_PARAM = 'plano';

export async function vrSupported(): Promise<boolean> {
  try {
    return (await navigator.xr?.isSessionSupported('immersive-vr')) ?? false;
  } catch {
    return false;
  }
}

/** True when the page is on its way to the VR version. Only on Meta's headsets; invite links stay in the flat game. */
export async function goToVr(invited: boolean): Promise<boolean> {
  if (ON_ITCH || invited || !/OculusBrowser|Quest/i.test(navigator.userAgent)) return false;
  if (new URLSearchParams(location.search).has(FLAT_PARAM)) return false;
  if (!(await vrSupported())) return false;
  location.replace(`${import.meta.env.BASE_URL}vr/`);
  return true;
}
