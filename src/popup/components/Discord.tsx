import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { DiscordTabInformation, SourceTabInformation } from '../../types';
import {
    getDiscordTabInformation,
    getSourceTabInformation,
    requireCurrentTabId,
    stopSourceSync,
} from '../utils/chrome';
import { reportPopupWarning } from '../utils/errorReporting';
import { invalidateSyncState, pollWhileHealthy, RETRY } from '../utils/queries';
import { queryKeys, sourceTabInformation } from '../utils/queryKeys';
import { hasMetadata } from '../utils/tabInformation';
import { DiscordChannelHeader } from './DiscordChannelHeader';
import { DiscordSyncSelector } from './DiscordSyncSelector';
import { ErrorPage } from './ErrorPage';
import { Loading } from './Loading';
import { ManualSync } from './ManualSync';
import { SourceSync } from './SourceSync';
import { SyncControls } from './SyncControls';

export function Discord() {
    const queryClient = useQueryClient();

    const {
        data: tabInformation,
        error: tabInformationError,
        isLoading: tabInformationIsLoading,
    } = useQuery<DiscordTabInformation>({
        queryKey: queryKeys.discordTabInformation,
        queryFn: async () =>
            getDiscordTabInformation(await requireCurrentTabId()),
        ...RETRY,
        refetchInterval: (query) => pollWhileHealthy(query),
    });

    const syncOwner = tabInformation?.syncOwner ?? null;
    const syncingSourceTabId =
        syncOwner?.kind === 'source' ? syncOwner.sourceTabId : null;

    async function performStopSourceSync() {
        if (syncOwner?.kind !== 'source' || !tabInformation) {
            return;
        }

        await stopSourceSync(syncOwner.sourceTabId, tabInformation.id);
        invalidateSyncState(queryClient);
    }

    function handleStopSourceSync() {
        void performStopSourceSync();
    }

    const {
        data: sourceInformation,
        error: sourceInformationError,
        isLoading: sourceInformationIsLoading,
    } = useQuery<SourceTabInformation>({
        queryKey:
            syncingSourceTabId === null
                ? queryKeys.sourceTabInformation
                : sourceTabInformation(syncingSourceTabId),
        queryFn:
            syncingSourceTabId === null
                ? skipToken
                : () => getSourceTabInformation(syncingSourceTabId),
        ...RETRY,
        refetchInterval: (query) => pollWhileHealthy(query),
    });

    // A source tab that reports `error` has no metadata, so this page falls
    // back to the selector without saying why. Log it once per distinct
    // failure, otherwise the silent fallback looks like a bug.
    const sourceErrorKey =
        sourceInformation?.status === 'error'
            ? `${sourceInformation.id}:${sourceInformation.error ?? ''}`
            : null;
    const warnedSourceError = useRef<string | null>(null);

    function reportSourceError() {
        if (
            sourceErrorKey === null ||
            warnedSourceError.current === sourceErrorKey
        ) {
            return;
        }

        warnedSourceError.current = sourceErrorKey;
        reportPopupWarning(
            {
                view: 'discord',
                tabId: tabInformation?.id,
                sourceTabId: sourceInformation?.id,
                sourceType: sourceInformation?.type,
                status: 'error',
                reportedError: sourceInformation?.error ?? null,
            },
            'The source tab reported an error; showing the sync selector',
        );
    }

    useEffect(reportSourceError, [
        sourceErrorKey,
        sourceInformation,
        tabInformation?.id,
    ]);

    if (tabInformationError || sourceInformationError) {
        return (
            <ErrorPage
                errors={[tabInformationError, sourceInformationError]}
                context={{
                    view: 'discord',
                    tabId: tabInformation?.id,
                    sourceTabId: syncingSourceTabId ?? undefined,
                    status: sourceInformation?.status,
                    reportedError: sourceInformation?.error ?? null,
                }}
            />
        );
    }

    if (!tabInformation || tabInformationIsLoading) {
        return <Loading />;
    }

    if (syncOwner === null) {
        return <DiscordSyncSelector discordTabId={tabInformation.id} />;
    }

    if (syncOwner.kind === 'manual') {
        return (
            <ManualSync
                discordTabId={tabInformation.id}
                channelName={tabInformation.channelName}
            />
        );
    }

    if (
        sourceInformationIsLoading ||
        !sourceInformation ||
        sourceInformation.status === 'pending'
    ) {
        return <Loading />;
    }

    if (!hasMetadata(sourceInformation)) {
        return <DiscordSyncSelector discordTabId={tabInformation.id} />;
    }

    return (
        <div className="h-full flex flex-col">
            <SourceSync
                tabId={sourceInformation.id}
                metadata={sourceInformation.metadata}
                options={sourceInformation.options}
                missingTimeSeconds={
                    'missingTimeSeconds' in sourceInformation
                        ? sourceInformation.missingTimeSeconds
                        : null
                }
            />
            <hr className="m-0" />
            <div className="p-4 flex flex-col justify-between grow">
                <DiscordChannelHeader
                    channelName={tabInformation.channelName}
                />
                <SyncControls onStop={handleStopSourceSync} />
            </div>
        </div>
    );
}
