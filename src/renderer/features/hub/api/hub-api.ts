import isElectron from 'is-electron';

import { api } from '/@/renderer/api';
import { hasServerLogin, request } from '/@/renderer/features/youtube/api/youtube-api';
import { Song } from '/@/shared/types/domain-types';

// The Finsuma server hub (server/yt-download/hub.py): devices, shared settings, play history.

export type HubAlbum = {
    artist: string;
    coverArt?: null | string;
    id: string;
    name: string;
    plays?: number;
};

export type HubDevice = {
    id: string;
    index: number;
    name: string;
    online: boolean;
    platform: string;
    played?: null | number;
    playing: boolean;
    position: number;
    queue: string[];
    song: HubSong | null;
    // When it last went from paused to playing (server time): with live sync, the newest wins.
    started?: null | number;
    updated: number;
};

export type HubHome = {
    jumpBackIn: HubAlbum[];
    onRepeat: HubSong[];
    rediscover: HubSong[];
    topArtists: { name: string; plays: number }[];
};

export type HubMix = {
    coverArt?: null | string;
    description: string;
    id: string;
    songs: HubSong[];
    title: string;
};

export type HubRecap = {
    artists: number;
    minutes: number;
    month: string;
    plays: number;
    songs: number;
    topAlbums: HubAlbum[];
    topArtists: { name: string; plays: number }[];
    topDay: null | string;
    topSongs: HubSong[];
};

export type HubSong = {
    album?: string;
    albumId?: string;
    artist?: string;
    artistId?: string;
    coverArt?: string;
    duration?: number;
    id: string;
    plays?: number;
    title?: string;
};

const DEVICE_ID_KEY = 'finsuma_device_id';

export const getDeviceId = () => {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
        id = `desktop-${crypto.randomUUID().slice(0, 12)}`;
        localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
};

export const getDeviceName = () => {
    const platform = navigator.userAgent.includes('Mac')
        ? 'Mac'
        : navigator.userAgent.includes('Windows')
          ? 'Windows'
          : 'Linux';
    return isElectron() ? `Desktop (${platform})` : 'Web player';
};

export const toHubSong = (song: Song): HubSong => ({
    album: song.album ?? undefined,
    albumId: song.albumId || undefined,
    artist: song.artistName || song.albumArtistName || undefined,
    artistId: song.artists?.[0]?.id,
    coverArt: song.imageId ?? undefined,
    duration: Math.round((song.duration || 0) / 1000),
    id: song.id,
    title: song.name,
});

export const hubAvailable = hasServerLogin;

export const hubApi = {
    addPlay: (song: Song) =>
        request<{ added: number }>('/plays', {
            body: JSON.stringify({
                deviceId: getDeviceId(),
                playedAt: Date.now(),
                song: toHubSong(song),
            }),
            method: 'POST',
        }),
    devices: () => request<{ devices: HubDevice[]; now: number }>('/devices'),
    home: () => request<HubHome>('/home'),
    // Today's mixes; the server rebuilds them daily, so nothing piles up.
    mixes: () =>
        request<{ date: string; mixes: HubMix[] }>(`/mixes?tz=${-new Date().getTimezoneOffset()}`),
    putDevice: (state: {
        index: number;
        playing: boolean;
        position: number;
        queue: string[];
        song: HubSong | null;
    }) =>
        request<HubDevice>(`/devices/${encodeURIComponent(getDeviceId())}`, {
            body: JSON.stringify({ name: getDeviceName(), platform: 'desktop', ...state }),
            method: 'PUT',
        }),
    putSettings: (changes: Record<string, unknown>) =>
        request<{ settings: Record<string, unknown>; updated: number }>('/settings', {
            body: JSON.stringify(changes),
            method: 'PUT',
        }),
    recap: (month: string) => request<HubRecap>(`/recap?month=${encodeURIComponent(month)}`),
    resume: () =>
        request<{ now: number; resume: HubDevice | null }>(
            `/resume?device=${encodeURIComponent(getDeviceId())}`,
        ),
    settings: () =>
        request<{ settings: Record<string, unknown>; updated: null | number }>('/settings'),
};

// The hub stores ids; the library (Navidrome) has the full songs.
const fetchEach = async <T>(ids: string[], get: (id: string) => Promise<T | undefined>) => {
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += 10) {
        const batch = await Promise.all(
            ids.slice(i, i + 10).map((id) => get(id).catch(() => undefined)),
        );
        out.push(...batch.filter((item): item is Awaited<T> => Boolean(item)));
    }
    return out;
};

export const fetchSongs = (serverId: string, ids: string[]) =>
    fetchEach<Song>(ids, (id) =>
        api.controller.getSongDetail({ apiClientProps: { serverId }, query: { id } }),
    );
