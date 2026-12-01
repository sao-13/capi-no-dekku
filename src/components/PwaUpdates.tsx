import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { showToast } from '../lib/toast';

// Once per page load: after the learner dismisses it, the waiting worker takes over on the next full load.
let updateToastShown = false;
// Only the tab where Reload was clicked reloads; other open tabs keep their state (an open Card studio file, a half-written card).
let reloadAsked = false;

function onNeedReload() {
  if (reloadAsked) {
    window.location.reload();
    return;
  }
  showToast('Capi’s Deck was updated in another tab. Reload this one when you’re ready.', {
    action: { label: 'Reload', onClick: () => window.location.reload() },
    duration: 0,
  });
}

/** Registers the service worker (a no-op in `npm run dev`) and announces offline readiness and updates. */
export function PwaUpdates() {
  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady],
    updateServiceWorker,
  } = useRegisterSW({ onNeedReload });

  useEffect(() => {
    if (!needRefresh || updateToastShown) return;
    updateToastShown = true;
    showToast('A new version of Capi’s Deck is ready.', {
      action: {
        label: 'Reload',
        onClick: () => {
          reloadAsked = true;
          void updateServiceWorker();
        },
      },
      duration: 0,
    });
  }, [needRefresh, updateServiceWorker]);

  useEffect(() => {
    if (offlineReady) showToast('Capi’s Deck now works offline.');
  }, [offlineReady]);

  return null;
}
