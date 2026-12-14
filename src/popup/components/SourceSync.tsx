import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FaExclamationTriangle } from 'react-icons/fa';
import { formatMissingTime } from '../../shared/missingTime';
import type { SourceCardMetadata, SourceSyncOptions } from '../../types';
import { getPlaybackTimestamp, updateSourceSyncOptions } from '../utils/chrome';
import { playbackTimestamp } from '../utils/queryKeys';
import { invalidateSourceView } from '../utils/queries';
import { SyncPauseButton } from './SyncPauseButton';

type SourceSyncProps = {
    tabId: number;
    metadata: SourceCardMetadata;
    options: SourceSyncOptions;
    missingTimeSeconds?: number | null;
};

export function SourceSync({
    tabId,
    metadata,
    options,
    missingTimeSeconds = null,
}: SourceSyncProps) {
    const queryClient = useQueryClient();

    // The background caches the timestamp reported by the content script, so
    // this is a registry read rather than a message to another tab.
    const { data: timestamp } = useQuery({
        queryKey: playbackTimestamp(tabId),
        queryFn: () => getPlaybackTimestamp(tabId),
        refetchInterval: 500,
        retry: false,
    });

    const currentTimestamp = timestamp ? new Date(timestamp) : null;

    async function applyOptionChange(option: Partial<SourceSyncOptions>) {
        await updateSourceSyncOptions(tabId, option);

        invalidateSourceView(queryClient);
    }

    function handleOptionChange(option: Partial<SourceSyncOptions>) {
        void applyOptionChange(option);
    }

    function handleTogglePause() {
        handleOptionChange({ isPaused: !options.isPaused });
    }

    function handleOffsetChange(offset: number) {
        handleOptionChange({ offset });
    }

    return (
        <div className="shrink-0">
            <div
                data-sync-card
                className="w-full h-40 bg-overlay bg-cover bg-center relative p-4"
                style={{
                    backgroundImage: metadata.thumbnail
                        ? `url(${metadata.thumbnail})`
                        : undefined,
                }}
            >
                <div className="w-full h-full bg-overlay absolute top-0 left-0 p-4 flex flex-col justify-between pb-4">
                    <div className="mb-2 text-xs">
                        <p className="font-bold mb-1 line-clamp-2">
                            {metadata.title}
                        </p>
                        {metadata.channelTitle && (
                            <p className="line-clamp-2">
                                {metadata.channelTitle}
                            </p>
                        )}
                    </div>
                    <div className="flex justify-between items-center">
                        <div>
                            {currentTimestamp && (
                                <div className="text-xs">
                                    {currentTimestamp.toLocaleString()}
                                </div>
                            )}
                        </div>
                        <SyncPauseButton
                            isPaused={options.isPaused}
                            onToggle={handleTogglePause}
                            className="text-xl"
                        />
                    </div>
                </div>
            </div>
            <div className="p-4 flex flex-col gap-2">
                <div className="flex items-center">
                    <label className="mr-2" htmlFor="sync-offset">
                        Offset:
                    </label>
                    <input
                        id="sync-offset"
                        className="w-15 py-1 px-2 mr-2 bg-input border"
                        type="number"
                        value={options.offset}
                        onChange={(event) => {
                            const nextOffset = Number.parseInt(
                                event.target.value,
                                10,
                            );

                            // An empty field parses to NaN, which the registry
                            // refuses; skip the round trip and keep the old value.
                            if (Number.isFinite(nextOffset)) {
                                handleOffsetChange(nextOffset);
                            }
                        }}
                    />
                    <span> seconds</span>
                </div>
                {missingTimeSeconds !== null && (
                    <p className="mt-2 text-xs text-warning flex items-center gap-1">
                        <FaExclamationTriangle
                            aria-hidden
                            className="size-3 shrink-0"
                        />
                        <span className="truncate">
                            Missing {formatMissingTime(missingTimeSeconds)}.
                            Chat can desync.
                        </span>
                    </p>
                )}
            </div>
        </div>
    );
}
