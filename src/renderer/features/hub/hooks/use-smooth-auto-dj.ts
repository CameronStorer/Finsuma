import { useEffect } from 'react';

import { useAutoDJSettings, usePlayerActions, usePlayerStoreBase } from '/@/renderer/store';
import { PlayerStyle } from '/@/shared/types/types';

// Finsuma: while Auto DJ is on (and "Smooth transitions" is too), songs crossfade into each
// other like a DJ mix. The transition you had before comes back when Auto DJ is turned off.

const PREVIOUS_KEY = 'finsuma_transition_before_auto_dj';

export const useSmoothAutoDJ = () => {
    const { enabled, smoothTransitions } = useAutoDJSettings();
    const { setTransitionType } = usePlayerActions();
    const smooth = enabled && smoothTransitions !== false;

    useEffect(() => {
        const current = usePlayerStoreBase.getState().player.transitionType;
        const previous = localStorage.getItem(PREVIOUS_KEY) as null | PlayerStyle;
        if (smooth && previous === null && current !== PlayerStyle.CROSSFADE) {
            localStorage.setItem(PREVIOUS_KEY, current);
            setTransitionType(PlayerStyle.CROSSFADE);
        } else if (!smooth && previous !== null) {
            localStorage.removeItem(PREVIOUS_KEY);
            setTransitionType(previous);
        }
    }, [smooth, setTransitionType]);
};
