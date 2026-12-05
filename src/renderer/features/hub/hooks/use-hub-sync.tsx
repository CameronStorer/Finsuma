import { useCallback, useEffect, useRef, useState } from 'react';

import {
    fetchSongs,
    getDeviceId,
    hubApi,
    hubAvailable,
    HubDevice,
    toHubSong,
} from '/@/renderer/features/hub/api/hub-api';
import { ContinueSessionCard } from '/@/renderer/features/hub/components/continue-session-card';
import { useSmoothAutoDJ } from '/@/renderer/features/hub/hooks/use-smooth-auto-dj';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import {
    useCurrentServerId,
    usePlayerStoreBase,
    useSettingsStore,
    useSettingsStoreActions,
    useTimestampStoreBase,
} from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { LibraryItem, Song } from '/@/shared/types/domain-types';
import { PlayerStatus } from '/@/shared/types/types';

// Keeps this device in step with the Finsuma server hub:
//  - reports what is playing (so other devices can continue it),
//  - offers to continue a newer session from another device,
//  - shares the Auto DJ settings with the other apps.

const HEARTBEAT_MS = 15_000;
const BACKOFF_MS = 5 * 60_000;
const RESUME_RECHECK_MS = 2 * 60_000;
const SETTINGS_SYNCED_KEY = 'finsuma_hub_settings_synced';

let pausedUntil = 0;

const hubCall = async <T,>(call: () => Promise<T>): Promise<T | undefined> => {
    if (Date.now() < pausedUntil || !hubAvailable()) return undefined;
    try {
        return await call();
    } catch (error) {
        // The hub is optional: an older or unreachable Finsuma server just means no sync.
        pausedUntil = Date.now() + BACKOFF_MS;
        logger.debug('Finsuma hub unavailable, retrying in 5 minutes', {
            error: (error as Error).message,
        });
        return undefined;
    }
};

const currentState = () => {
    const state = usePlayerStoreBase.getState();
    const queue = state.getQueue().items.filter((item) => item._itemType === LibraryItem.SONG);
    const song = state.getCurrentSong();
    const isSong = song?._itemType === LibraryItem.SONG;
    const index = isSong
        ? Math.max(
              0,
              queue.findIndex((item) => item._uniqueId === song._uniqueId),
          )
        : 0;
    return {
        index,
        playing: isSong && state.player.status === PlayerStatus.PLAYING,
        position: useTimestampStoreBase.getState().timestamp,
        queue: queue.map((item) => item.id),
        song: isSong ? toHubSong(song) : null,
    };
};

export const reportDevice = () => hubCall(() => hubApi.putDevice(currentState()));

export const recordHubPlay = (song: Song) => {
    void hubCall(() => hubApi.addPlay(song));
};

const useDeviceHeartbeat = () => {
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const soon = () => {
            clearTimeout(timer);
            timer = setTimeout(reportDevice, 1000);
        };
        const unsubscribe = usePlayerStoreBase.subscribe(
            (state) => `${state.getCurrentSong()?._uniqueId}|${state.player.status}`,
            soon,
        );
        const interval = setInterval(() => {
            if (usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING) {
                reportDevice();
            }
        }, HEARTBEAT_MS);
        soon();
        return () => {
            unsubscribe();
            clearInterval(interval);
            clearTimeout(timer);
        };
    }, []);
};

const useSharedSettings = () => {
    const { setSettings } = useSettingsStoreActions();

    useEffect(() => {
        let ready = false;
        hubCall(() => hubApi.settings()).then((remote) => {
            const remoteAutoDj = remote?.settings.autoDJ as Record<string, unknown> | undefined;
            const syncedAt = Number(localStorage.getItem(SETTINGS_SYNCED_KEY) || 0);
            if (remoteAutoDj && remote?.updated && remote.updated > syncedAt) {
                const local = useSettingsStore.getState().autoDJ;
                setSettings({ autoDJ: { ...local, ...remoteAutoDj } });
                localStorage.setItem(SETTINGS_SYNCED_KEY, String(remote.updated));
            }
            ready = true;
        });

        return useSettingsStore.subscribe(
            (state) => state.autoDJ,
            (autoDJ) => {
                if (!ready) return;
                hubCall(() => hubApi.putSettings({ autoDJ })).then((saved) => {
                    if (saved) localStorage.setItem(SETTINGS_SYNCED_KEY, String(saved.updated));
                });
            },
            { equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
        );
    }, [setSettings]);
};

export const useContinueSession = () => {
    const serverId = useCurrentServerId();
    const player = usePlayer();
    const [candidate, setCandidate] = useState<HubDevice | null>(null);
    const [loading, setLoading] = useState(false);
    const lastCheck = useRef(0);
    const dismissed = useRef<null | number>(null);

    const check = useCallback(async () => {
        if (!serverId || Date.now() - lastCheck.current < RESUME_RECHECK_MS) return;
        lastCheck.current = Date.now();
        if (usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING) return;
        const found = await hubCall(() => hubApi.resume());
        if (found && found.updated !== dismissed.current) setCandidate(found);
    }, [serverId]);

    useEffect(() => {
        const startup = setTimeout(check, 3000);
        window.addEventListener('focus', check);
        return () => {
            clearTimeout(startup);
            window.removeEventListener('focus', check);
        };
    }, [check]);

    const dismiss = useCallback(() => {
        dismissed.current = candidate?.updated ?? null;
        setCandidate(null);
    }, [candidate]);

    const accept = useCallback(async () => {
        if (!candidate || !serverId) return;
        setLoading(true);
        try {
            const ids = candidate.queue.length ? candidate.queue : [candidate.song!.id];
            const start = Math.max(0, candidate.index - 50);
            const songs = await fetchSongs(serverId, ids.slice(start, candidate.index + 200));
            const index = songs.findIndex((song) => song.id === candidate.song?.id);
            if (songs.length) {
                player.setQueue(songs, Math.max(0, index), candidate.position);
            }
            logger.info('Continued playback from another device', {
                device: candidate.name,
                songs: songs.length,
            });
        } finally {
            setLoading(false);
            dismiss();
        }
    }, [candidate, dismiss, player, serverId]);

    return { accept, candidate, dismiss, loading };
};

export const HubSyncHook = () => {
    useDeviceHeartbeat();
    useSharedSettings();
    useSmoothAutoDJ();
    const { accept, candidate, dismiss, loading } = useContinueSession();

    if (!candidate || candidate.id === getDeviceId()) return null;
    return (
        <ContinueSessionCard
            device={candidate}
            loading={loading}
            onAccept={accept}
            onDismiss={dismiss}
        />
    );
};
