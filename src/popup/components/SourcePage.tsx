import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FaDiscord } from 'react-icons/fa';
import type { DiscordTab, SourceId, SourceTabInformation } from '../../types';
import {
    getDiscordTabs,
    getSourceTabInformation,
    requireCurrentTabId,
    startSourceSync,
    stopSourceSync,
} from '../utils/chrome';
import { queryKeys, sourceTabInformation } from '../utils/queryKeys';
import {
    invalidateSourceView,
    pollWhileHealthy,
    RETRY,
} from '../utils/queries';
import { SOURCE_DESCRIPTORS } from '../utils/sources';
import { hasMetadata } from '../utils/tabInformation';
import { ErrorPage } from './ErrorPage';
import { GenericMessagePage } from './GenericMessagePage';
import { Header } from './Header';
import { Loading } from './Loading';
import { SourceSync } from './SourceSync';
import { SyncListItem } from './SyncListItem';

type SourcePageProps = {
    source: SourceId;
};

function isOwnedElsewhere(
    discordTab: DiscordTab,
    sourceTabId: number,
): boolean {
    const owner = discordTab.syncOwner;

    return (
        owner !== null &&
        !(owner.kind === 'source' && owner.sourceTabId === sourceTabId)
    );
}

/**
 * The popup page for any source tab. Source-specific copy and icon come from
 * `SOURCE_DESCRIPTORS`; everything else is shared.
 */
export function SourcePage({ source }: SourcePageProps) {
    const queryClient = useQueryClient();
    const descriptor = SOURCE_DESCRIPTORS[source];

    const {
        data: tabInformation,
        error: tabInformationError,
        isLoading: tabInformationIsLoading,
    } = useQuery<SourceTabInformation>({
        queryKey: sourceTabInformation(source),
        queryFn: async () =>
            getSourceTabInformation(await requireCurrentTabId()),
        ...RETRY,
        refetchInterval: (query) => pollWhileHealthy(query),
    });

    const { data: discordTabs, isLoading: discordTabsIsLoading } = useQuery<
        DiscordTab[]
    >({
        queryKey: queryKeys.discordTabs,
        queryFn: getDiscordTabs,
        ...RETRY,
        refetchInterval: (query) => pollWhileHealthy(query),
    });

    function refresh() {
        invalidateSourceView(queryClient);
    }

    async function performSync(tabId: number) {
        if (!tabInformation) {
            return;
        }

        await startSourceSync(tabInformation.id, tabId);

        refresh();
    }

    function handleSync(tabId: number) {
        void performSync(tabId);
    }

    async function performUnsync(tabId: number) {
        if (!tabInformation) {
            return;
        }

        await stopSourceSync(tabInformation.id, tabId);

        refresh();
    }

    function handleUnsync(tabId: number) {
        void performUnsync(tabId);
    }

    function toggleSync(tabId: number) {
        if (!tabInformation) {
            return;
        }

        if (tabInformation.syncingDiscordTabIds.includes(tabId)) {
            handleUnsync(tabId);
        } else {
            handleSync(tabId);
        }
    }

    if (tabInformationError || tabInformation?.status === 'error') {
        const reportedStatus =
            tabInformation?.status === 'error' ? tabInformation : null;

        return (
            <ErrorPage
                errors={[
                    tabInformationError,
                    // A tab can report `error` without the query rejecting;
                    // synthesize one so the console entry still has a cause.
                    reportedStatus &&
                        new Error(
                            reportedStatus.error ??
                                'The source tab reported an error',
                        ),
                ]}
                context={{
                    view: 'source',
                    sourceType: source,
                    tabId: tabInformation?.id,
                    status: reportedStatus?.status,
                    reportedError: reportedStatus?.error ?? null,
                }}
            />
        );
    }

    const isLoading = tabInformationIsLoading || discordTabsIsLoading;

    if (
        isLoading ||
        !tabInformation ||
        !discordTabs ||
        tabInformation.status === 'pending'
    ) {
        return <Loading />;
    }

    if (!hasMetadata(tabInformation)) {
        return (
            <GenericMessagePage icon={descriptor.icon}>
                <p>{descriptor.guidance}</p>
            </GenericMessagePage>
        );
    }

    return (
        <div className="h-full flex flex-col">
            <SourceSync
                tabId={tabInformation.id}
                metadata={tabInformation.metadata}
                options={tabInformation.options}
                missingTimeSeconds={
                    'missingTimeSeconds' in tabInformation
                        ? tabInformation.missingTimeSeconds
                        : null
                }
            />
            <hr className="m-0" />

            {discordTabs.length ? (
                <div className="p-4 grow overflow-auto scrollbar-themed">
                    <Header>Sync with</Header>
                    <ul
                        role="list"
                        className="font-bold flex flex-col space-y-1 -mx-4"
                    >
                        {discordTabs.map((discordTab) => {
                            const syncing =
                                tabInformation.syncingDiscordTabIds.includes(
                                    discordTab.id,
                                ) && discordTab.status === 'active';

                            return (
                                <li key={discordTab.id}>
                                    <SyncListItem
                                        icon={FaDiscord}
                                        iconClassName="text-brand-discord"
                                        label={discordTab.channelName ?? ''}
                                        ariaLabel={
                                            discordTab.serverName ??
                                            'Unnamed Discord tab'
                                        }
                                        syncing={syncing}
                                        paused={tabInformation.options.isPaused}
                                        syncingElsewhere={isOwnedElsewhere(
                                            discordTab,
                                            tabInformation.id,
                                        )}
                                        disabled={discordTab.status === 'error'}
                                        onClick={() =>
                                            toggleSync(discordTab.id)
                                        }
                                    />
                                </li>
                            );
                        })}
                    </ul>
                </div>
            ) : (
                <GenericMessagePage showTitleBar={false}>
                    To start, open a channel in a web Discord tab.
                </GenericMessagePage>
            )}
        </div>
    );
}
