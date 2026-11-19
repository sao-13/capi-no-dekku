import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { showToast } from '../lib/toast';

// Once per page load: after the learner dismisses it, the waiting worker takes over on the next full load.
let updateToastShown = false;

/** Registers the service worker (a no-op in `npm run dev`) and announces offline readiness and updates. */
export function PwaUpdates() {
  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady],
    updateServiceWorker,
  } = useRegisterSW();

  useEffect(() => {
    if (!needRefresh || updateToastShown) return;
    updateToastShown = true;
    showToast('A new version of Capi’s Deck is ready.', {
      action: { label: 'Reload', onClick: () => void updateServiceWorker() },
      duration: 0,
    });
  }, [needRefresh, updateServiceWorker]);

  useEffect(() => {
    if (offlineReady) showToast('Capi’s Deck now works offline.');
  }, [offlineReady]);

  return null;
}
