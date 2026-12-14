import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ManualSyncInformation } from '../../types';
import {
    getManualSync,
    stopManualSync,
    updateManualSync,
} from '../utils/chrome';
import { formatLocalDateTimeInput } from '../utils/dateTime';
import { manualSync, queryKeys } from '../utils/queryKeys';
import { invalidateSyncState, pollWhileHealthy, RETRY } from '../utils/queries';
import { DiscordChannelHeader } from './DiscordChannelHeader';
import { ErrorPage } from './ErrorPage';
import { Loading } from './Loading';
import { SyncControls } from './SyncControls';
import { SyncPauseButton } from './SyncPauseButton';

/** Faster than the tab-information poll so the read-only clock ticks smoothly. */
const MANUAL_SYNC_REFETCH_MS = 500;

type ManualSyncProps = {
    discordTabId: number;
    channelName: string | null;
};

/**
 * The page shown when a Discord tab is driven by a user-supplied clock. The
 * datetime input mirrors the live virtual "now": read-only while playing and
 * editable while paused. Playback itself happens in the background service
 * worker; this page only reads and mutates its state.
 */
export function ManualSync({ discordTabId, channelName }: ManualSyncProps) {
    const queryClient = useQueryClient();

    const {
        data: manualSyncState,
        error,
        isLoading,
    } = useQuery<ManualSyncInformation | null>({
        queryKey: manualSync(discordTabId),
        queryFn: () => getManualSync(discordTabId),
        ...RETRY,
        refetchInterval: (query) =>
            pollWhileHealthy(query, MANUAL_SYNC_REFETCH_MS),
    });

    const playing = !!manualSyncState && !manualSyncState.isPaused;

    // Editable draft while paused, so the poll cannot clobber what is typed.
    // While playing the input mirrors the authoritative live clock instead.
    const [draft, setDraft] = useState('');

    function syncPausedDraft() {
        if (manualSyncState?.isPaused) {
            setDraft(formatLocalDateTimeInput(manualSyncState.currentDateTime));
        }
    }

    useEffect(syncPausedDraft, [
        manualSyncState?.isPaused,
        manualSyncState?.currentDateTime,
    ]);

    function refresh() {
        void queryClient.invalidateQueries({
            queryKey: manualSync(discordTabId),
        });
        void queryClient.invalidateQueries({
            queryKey: queryKeys.discordTabInformation,
        });
    }

    async function saveTime(value: string) {
        await updateManualSync(discordTabId, {
            currentDateTime: new Date(value).toISOString(),
        });

        refresh();
    }

    function handleTimeChange(value: string) {
        setDraft(value);

        if (!value) {
            return;
        }

        void saveTime(value);
    }

    async function togglePause() {
        if (!manualSyncState) {
            return;
        }

        await updateManualSync(discordTabId, {
            isPaused: !manualSyncState.isPaused,
        });

        refresh();
    }

    function handleTogglePause() {
        void togglePause();
    }

    async function performStop() {
        await stopManualSync(discordTabId);

        invalidateSyncState(queryClient);

        await queryClient.invalidateQueries({
            queryKey: queryKeys.manualSync,
        });
    }

    function handleStop() {
        void performStop();
    }

    if (error) {
        return (
            <ErrorPage
                errors={[error]}
                context={{ view: 'manual', tabId: discordTabId }}
            />
        );
    }

    if (isLoading || !manualSyncState) {
        return <Loading />;
    }

    const inputValue = playing
        ? formatLocalDateTimeInput(manualSyncState.currentDateTime)
        : draft;

    return (
        <div className="h-full overflow-y-auto scrollbar-themed">
            <div className="min-h-full flex flex-col">
                <div className="px-4 py-8 flex flex-col items-center justify-center gap-4">
                    <SyncPauseButton
                        isPaused={manualSyncState.isPaused}
                        onToggle={handleTogglePause}
                        className="text-3xl"
                    />
                    <label className="sr-only" htmlFor="manual-sync-datetime">
                        Date and time
                    </label>
                    <input
                        id="manual-sync-datetime"
                        className="cursor-text w-full px-4 py-2 bg-input border text-lg"
                        type="datetime-local"
                        step={1}
                        value={inputValue}
                        readOnly={playing}
                        onChange={(event) =>
                            handleTimeChange(event.target.value)
                        }
                    />
                </div>
                <hr className="m-0" />
                <div className="p-4 grow flex flex-col justify-between">
                    <DiscordChannelHeader
                        channelName={channelName}
                        className="shrink-0"
                    />
                    <SyncControls onStop={handleStop} />
                </div>
            </div>
        </div>
    );
}
