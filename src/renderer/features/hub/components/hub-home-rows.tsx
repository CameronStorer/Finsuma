import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import styles from './hub-home-rows.module.css';

import {
    GridCarousel,
    useGridCarouselContainerQuery,
} from '/@/renderer/components/grid-carousel/grid-carousel-v2';
import { MemoizedItemCard } from '/@/renderer/components/item-card/item-card';
import { ItemImage } from '/@/renderer/components/item-image/item-image';
import { useDefaultItemListControls } from '/@/renderer/components/item-list/helpers/item-list-controls';
import { useGridRows } from '/@/renderer/components/item-list/helpers/use-grid-rows';
import { DefaultItemControlProps } from '/@/renderer/components/item-list/types';
import {
    fetchSongs,
    hubApi,
    hubAvailable,
    HubMix,
    HubRecap,
} from '/@/renderer/features/hub/api/hub-api';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useCurrentServerId } from '/@/renderer/store';
import { Group } from '/@/shared/components/group/group';
import { Text } from '/@/shared/components/text/text';
import { LibraryItem, Song } from '/@/shared/types/domain-types';
import { ItemListKey, Play } from '/@/shared/types/types';

// Finsuma: personal home rows from the play history the Finsuma server keeps
// (Made for you, On repeat, Rediscover; Navidrome's own "Recently played" row already covers
// albums) and a "your month so far" recap.

type ContainerQuery = ReturnType<typeof useGridCarouselContainerQuery>;

const STALE_MS = 5 * 60_000;
const noop = () => {};

const useHubHome = () =>
    useQuery({
        enabled: hubAvailable(),
        queryFn: () => hubApi.home(),
        queryKey: ['hub', 'home'],
        retry: false,
        staleTime: STALE_MS,
    });

const SongRow = ({
    containerQuery,
    ids,
    title,
}: {
    containerQuery: ContainerQuery;
    ids: string[];
    title: string;
}) => {
    const serverId = useCurrentServerId();
    const rows = useGridRows(LibraryItem.SONG, ItemListKey.SONG);
    const player = usePlayer();
    const baseControls = useDefaultItemListControls();
    const { data: songs = [] } = useQuery({
        enabled: Boolean(serverId) && ids.length > 0,
        queryFn: () => fetchSongs(serverId, ids),
        queryKey: ['hub', 'songs', serverId, ids],
        staleTime: STALE_MS,
    });

    const controls = useMemo(
        () => ({
            ...baseControls,
            onPlay: ({ item, playType }: DefaultItemControlProps & { playType: Play }) => {
                if (item) player.addToQueueByData([item as Song], playType);
            },
        }),
        [baseControls, player],
    );

    const cards = useMemo(
        () =>
            songs.map((song) => ({
                content: (
                    <MemoizedItemCard
                        controls={controls}
                        data={song}
                        enableDrag
                        imageFetchPriority="low"
                        itemType={LibraryItem.SONG}
                        rows={rows}
                        type="poster"
                        withControls
                    />
                ),
                id: song.id,
            })),
        [controls, rows, songs],
    );

    if (!cards.length) return null;
    return (
        <GridCarousel
            cards={cards}
            containerQuery={containerQuery}
            onNextPage={noop}
            onPrevPage={noop}
            placeholderItemType={LibraryItem.SONG}
            placeholderRows={rows}
            rowCount={1}
            title={title}
        />
    );
};

const MixTile = ({ mix }: { mix: HubMix }) => {
    const serverId = useCurrentServerId();
    const player = usePlayer();
    const [loading, setLoading] = useState(false);

    const play = async () => {
        setLoading(true);
        try {
            const songs = await fetchSongs(
                serverId,
                mix.songs.map((s) => s.id),
            );
            if (songs.length) player.setQueue(songs, 0);
        } finally {
            setLoading(false);
        }
    };

    return (
        <button
            aria-label={`Play ${mix.title}`}
            className={styles.mix}
            disabled={loading}
            onClick={play}
            type="button"
        >
            <div className={styles.mixCover}>
                <ItemImage id={mix.coverArt} itemType={LibraryItem.SONG} serverId={serverId} />
                <span className={styles.mixLabel}>{mix.title}</span>
            </div>
            <Text isMuted overflow="hidden" size="xs">
                {loading ? 'Starting...' : mix.description}
            </Text>
        </button>
    );
};

// Today's mixes. The server rebuilds them each day and keeps nothing, so they never pile up.
const MixesRow = ({ containerQuery }: { containerQuery: ContainerQuery }) => {
    const { data } = useQuery({
        enabled: hubAvailable(),
        queryFn: () => hubApi.mixes(),
        queryKey: ['hub', 'mixes', new Date().toDateString()],
        retry: false,
        staleTime: 30 * 60_000,
    });
    const cards = useMemo(
        () => (data?.mixes ?? []).map((mix) => ({ content: <MixTile mix={mix} />, id: mix.id })),
        [data],
    );
    if (!cards.length) return null;
    return (
        <GridCarousel
            cards={cards}
            containerQuery={containerQuery}
            onNextPage={noop}
            onPrevPage={noop}
            rowCount={1}
            title="Made for you"
        />
    );
};

const monthName = (month: string) =>
    new Date(`${month}-15T00:00:00Z`).toLocaleString(undefined, { month: 'long' });

const RecapCard = () => {
    const month = new Date().toISOString().slice(0, 7);
    const { data } = useQuery<HubRecap>({
        enabled: hubAvailable(),
        queryFn: () => hubApi.recap(month),
        queryKey: ['hub', 'recap', month],
        retry: false,
        staleTime: STALE_MS,
    });
    const stat = useCallback(
        (value: number | string, label: string) => (
            <div className={styles.stat}>
                <Text size="xl" weight={700}>
                    {value}
                </Text>
                <Text isMuted size="xs">
                    {label}
                </Text>
            </div>
        ),
        [],
    );

    if (!data || data.plays < 5) return null;
    return (
        <section aria-label="Your month so far" className={styles.recap}>
            <Text size="lg" weight={700}>
                Your {monthName(month)} so far
            </Text>
            <Group gap="xl" wrap="wrap">
                {stat(data.minutes.toLocaleString(), 'minutes listened')}
                {stat(data.songs.toLocaleString(), 'different songs')}
                {data.topArtists[0] && stat(data.topArtists[0].name, 'top artist')}
                {data.topSongs[0]?.title && stat(data.topSongs[0].title, 'top song')}
            </Group>
        </section>
    );
};

export const HubHomeRows = ({ containerQuery }: { containerQuery: ContainerQuery }) => {
    const { data } = useHubHome();
    if (!data) return null;
    return (
        <>
            <MixesRow containerQuery={containerQuery} />
            <RecapCard />
            {data.onRepeat.length > 0 && (
                <SongRow
                    containerQuery={containerQuery}
                    ids={data.onRepeat.map((s) => s.id)}
                    title="On repeat"
                />
            )}
            {data.rediscover.length > 0 && (
                <SongRow
                    containerQuery={containerQuery}
                    ids={data.rediscover.map((s) => s.id)}
                    title="Rediscover"
                />
            )}
        </>
    );
};
