import styles from './continue-session-card.module.css';

import { ItemImage } from '/@/renderer/components/item-image/item-image';
import { HubDevice } from '/@/renderer/features/hub/api/hub-api';
import { useCurrentServerId } from '/@/renderer/store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Button } from '/@/shared/components/button/button';
import { Text } from '/@/shared/components/text/text';
import { LibraryItem } from '/@/shared/types/domain-types';

const formatTime = (seconds: number) => {
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

interface ContinueSessionCardProps {
    device: HubDevice;
    loading: boolean;
    onAccept: () => void;
    onDismiss: () => void;
}

// "Continue from Phone at 2:31?" - shown when another device played more recently.
export const ContinueSessionCard = ({
    device,
    loading,
    onAccept,
    onDismiss,
}: ContinueSessionCardProps) => {
    const serverId = useCurrentServerId();
    const song = device.song;
    if (!song) return null;

    return (
        <div aria-live="polite" className={styles.card} role="dialog">
            <div className={styles.cover}>
                <ItemImage id={song.coverArt} itemType={LibraryItem.SONG} serverId={serverId} />
            </div>
            <div className={styles.info}>
                <Text isMuted size="xs">
                    Continue from {device.name} at {formatTime(device.position)}
                </Text>
                <Text overflow="hidden" size="sm" weight={600}>
                    {song.title}
                </Text>
                <Text isMuted overflow="hidden" size="xs">
                    {song.artist}
                </Text>
            </div>
            <Button loading={loading} onClick={onAccept} size="compact-sm" variant="filled">
                Continue
            </Button>
            <ActionIcon
                aria-label="Dismiss"
                icon="x"
                onClick={onDismiss}
                size="sm"
                variant="subtle"
            />
        </div>
    );
};
