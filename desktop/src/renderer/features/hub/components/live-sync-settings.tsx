import { SettingsSection } from '/@/renderer/features/settings/components/settings-section';
import { usePlaybackSettings, useSettingsStoreActions } from '/@/renderer/store/settings.store';
import { Switch } from '/@/shared/components/switch/switch';

// Finsuma: the live device sync toggle (Settings > Playback > Your devices).
export const LiveSyncSettings = () => {
    const playback = usePlaybackSettings();
    const { setSettings } = useSettingsStoreActions();

    return (
        <SettingsSection
            options={[
                {
                    control: (
                        <Switch
                            aria-label="Live device sync"
                            checked={playback.liveDeviceSync !== false}
                            onChange={(e) =>
                                setSettings({
                                    playback: { liveDeviceSync: e.currentTarget.checked },
                                })
                            }
                        />
                    ),
                    description:
                        'Your music follows you between devices. Open the app on another device and it is ready where you left off, without pressing Continue. Start playing here and your other device pauses.',
                    title: 'Live device sync',
                },
            ]}
            title="Your devices"
        />
    );
};
