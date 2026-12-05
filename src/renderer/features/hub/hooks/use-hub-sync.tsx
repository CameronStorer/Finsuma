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
import { toast } from '/@/shared/components/toast/toast';
import { LibraryItem, Song } from '/@/shared/types/domain-types';
import { PlayerStatus } from '/@/shared/types/types';

// Keeps this device in step with the Finsuma server hub:
//  - reports what is playing (so other devices can continue it),
//  - live sync (on by default): picks up a newer session from another device by itself,
//    pauses here when another device starts playing, and catches up on play,
//  - otherwise offers to continue a newer session from another device,
//  - shares the Auto DJ settings with the other apps.

const HEARTBEAT_MS = 15_000;
const BACKOFF_MS = 5 * 60_000;
const RESUME_RECHECK_MS = 2 * 60_000;
const SETTINGS_SYNCED_KEY = 'finsuma_hub_settings_synced';
const LIVE_POLL_MS = 5_000;
const LIVE_PICKUP_RECHECK_MS = 10_000;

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

const isPlayingHere = () => usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING;

// Where another device is in its song now, in seconds.
const livePosition = (device: HubDevice, serverNow: number) =>
    device.position + (device.playing ? Math.max(0, serverNow - device.updated) : 0);

// Loads another device's queue at its song. Paused, it waits here for you to press play.
const loadSession = async (
    serverId: string,
    device: HubDevice,
    position: number,
    options: {
        paused: boolean;
        setQueue: (songs: Song[], index: number, position: number) => void;
    },
) => {
    const ids = device.queue.length ? device.queue : [device.song!.id];
    const start = Math.max(0, device.index - 50);
    const songs = await fetchSongs(serverId, ids.slice(start, device.index + 200));
    if (!songs.length) return false;
    const index = Math.max(
        0,
        songs.findIndex((song) => song.id === device.song?.id),
    );
    if (options.paused) {
        usePlayerStoreBase.getState().setQueue(songs, index, position, true);
    } else {
        options.setQueue(songs, index, position);
    }
    logger.info('Continued playback from another device', {
        device: device.name,
        paused: options.paused,
        songs: songs.length,
    });
    return true;
};

const formatTime = (seconds: number) =>
    `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

// Live sync: one session that follows you. Whichever device started playing last keeps the
// music; the others pause and hold the same queue, so pressing play anywhere carries on.
const useLiveSync = (enabled: boolean) => {
    const serverId = useCurrentServerId();
    const player = usePlayer();
    const playerRef = useRef(player);
    playerRef.current = player;

    useEffect(() => {
        if (!enabled || !serverId) return undefined;
        // The device whose session is loaded here, so play can catch up with it.
        let followed: null | string = null;
        let busy = false;
        let lastPickup = 0;

        const holdSession = async (device: HubDevice, serverNow: number) => {
            followed = device.id;
            const current = usePlayerStoreBase.getState().getCurrentSong();
            if (current?.id === device.song?.id) return false;
            return loadSession(serverId, device, livePosition(device, serverNow), {
                paused: true,
                setQueue: playerRef.current.setQueue,
            });
        };

        // Playing here, but another device started after us: it has the music now.
        const poll = async () => {
            if (busy || !isPlayingHere()) return;
            busy = true;
            try {
                const reply = await hubCall(() => hubApi.devices());
                const me = reply?.devices.find((d) => d.id === getDeviceId());
                if (!reply || !me?.playing || !isPlayingHere()) return;
                const newer = reply.devices
                    .filter((d) => d.id !== me.id && d.online && d.playing && d.song)
                    .filter((d) => (d.started ?? 0) > (me.started ?? 0))
                    .sort((a, b) => (b.started ?? 0) - (a.started ?? 0))[0];
                if (!newer) return;
                playerRef.current.mediaPause();
                await holdSession(newer, reply.now);
                toast.info({ message: `Now playing on ${newer.name}` });
            } finally {
                busy = false;
            }
        };

        // Opened or focused while idle: pick up the newest session without asking.
        const pickup = async () => {
            if (busy || isPlayingHere() || Date.now() - lastPickup < LIVE_PICKUP_RECHECK_MS) {
                return;
            }
            busy = true;
            lastPickup = Date.now();
            try {
                const reply = await hubCall(() => hubApi.resume());
                const found = reply?.resume;
                if (!reply || !found?.song || found.id === getDeviceId() || isPlayingHere()) {
                    return;
                }
                if (await holdSession(found, reply.now)) {
                    const at = formatTime(livePosition(found, reply.now));
                    toast.info({ message: `Picked up from ${found.name} at ${at}` });
                }
            } finally {
                busy = false;
            }
        };

        // Pressing play on a held session: jump to where the other device is now.
        const catchUp = async () => {
            const from = followed;
            followed = null;
            reportDevice(); // claim the music right away, so the other device pauses
            if (!from) return;
            const reply = await hubCall(() => hubApi.devices());
            const device = reply?.devices.find((d) => d.id === from);
            const current = usePlayerStoreBase.getState().getCurrentSong();
            if (!reply || !device?.song || current?.id !== device.song.id) return;
            const target = livePosition(device, reply.now);
            const here = useTimestampStoreBase.getState().timestamp;
            if (Math.abs(target - here) > 2 && target < (current.duration || 0) / 1000) {
                playerRef.current.mediaSeekToTimestamp(target);
            }
        };

        const unsubscribe = usePlayerStoreBase.subscribe(
            (state) => state.player.status,
            (status, previous) => {
                if (status === PlayerStatus.PLAYING && previous !== PlayerStatus.PLAYING) {
                    void catchUp();
                }
            },
        );
        const startup = setTimeout(pickup, 3000);
        const interval = setInterval(poll, LIVE_POLL_MS);
        window.addEventListener('focus', pickup);
        return () => {
            unsubscribe();
            clearTimeout(startup);
            clearInterval(interval);
            window.removeEventListener('focus', pickup);
        };
    }, [enabled, serverId]);
};

export const useContinueSession = (enabled = true) => {
    const serverId = useCurrentServerId();
    const player = usePlayer();
    const [candidate, setCandidate] = useState<HubDevice | null>(null);
    const [loading, setLoading] = useState(false);
    const lastCheck = useRef(0);
    const dismissed = useRef<null | number>(null);

    const check = useCallback(async () => {
        if (!enabled || !serverId || Date.now() - lastCheck.current < RESUME_RECHECK_MS) return;
        lastCheck.current = Date.now();
        if (usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING) return;
        const found = (await hubCall(() => hubApi.resume()))?.resume;
        if (found && found.updated !== dismissed.current) setCandidate(found);
    }, [enabled, serverId]);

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
            await loadSession(serverId, candidate, candidate.position, {
                paused: false,
                setQueue: player.setQueue,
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
    const live = useSettingsStore((state) => state.playback.liveDeviceSync !== false);
    useLiveSync(live);
    const { accept, candidate, dismiss, loading } = useContinueSession(!live);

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
