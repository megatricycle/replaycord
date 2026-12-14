import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import type { IconType } from 'react-icons';
import { FaClock } from 'react-icons/fa';
import type { SourceTabInformationValid } from '../../types';
import {
    getSourceTabs,
    startManualSync,
    startSourceSync,
} from '../utils/chrome';
import { queryKeys } from '../utils/queryKeys';
import { invalidateSyncState, pollWhileHealthy, RETRY } from '../utils/queries';
import { NO_SOURCE_GUIDANCE, SOURCE_DESCRIPTORS } from '../utils/sources';
import { GenericMessagePage } from './GenericMessagePage';
import { Header } from './Header';
import { Loading } from './Loading';
import { SyncListItem } from './SyncListItem';
import { TitleBar } from './TitleBar';

type DiscordSyncSelectorProps = {
    discordTabId: number;
};

const ManualSyncIcon: IconType = ({ className }) => (
    <span className={clsx('flex items-center justify-center', className)}>
        <FaClock aria-hidden className="size-3" />
    </span>
);

export function DiscordSyncSelector({
    discordTabId,
}: DiscordSyncSelectorProps) {
    const queryClient = useQueryClient();

    const { data: sourceTabs, isLoading } = useQuery<
        SourceTabInformationValid[]
    >({
        queryKey: queryKeys.sourceTabs,
        queryFn: getSourceTabs,
        ...RETRY,
        refetchInterval: (query) => pollWhileHealthy(query),
    });

    async function performSync(sourceTabId: number) {
        await startSourceSync(sourceTabId, discordTabId);
        invalidateSyncState(queryClient);
    }

    async function performManualSync() {
        await startManualSync(discordTabId);
        await queryClient.invalidateQueries({
            queryKey: queryKeys.discordTabInformation,
        });
        await queryClient.invalidateQueries({
            queryKey: queryKeys.manualSync,
        });
    }

    function handleSync(sourceTabId: number) {
        void performSync(sourceTabId);
    }

    function handleManualSync() {
        void performManualSync();
    }

    if (isLoading || !sourceTabs) {
        return <Loading />;
    }

    if (!sourceTabs.length) {
        return (
            <GenericMessagePage>
                <p className="mb-4">{NO_SOURCE_GUIDANCE}</p>
                <button
                    type="button"
                    className="p-1 cursor-pointer font-bold text-link hover:text-link-hover"
                    onClick={handleManualSync}
                >
                    ...or sync manually
                </button>
            </GenericMessagePage>
        );
    }

    return (
        <div className="h-full flex flex-col">
            <TitleBar />
            <div
                className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden scrollbar-themed"
                data-scroll-container
            >
                <div className="p-4">
                    <Header>Sync with</Header>
                    <ul
                        role="list"
                        className="font-bold flex flex-col space-y-1 -mx-4"
                    >
                        {sourceTabs.map((sourceTab) => (
                            <li key={sourceTab.id}>
                                <SyncListItem
                                    icon={
                                        SOURCE_DESCRIPTORS[sourceTab.type].icon
                                    }
                                    iconClassName={
                                        SOURCE_DESCRIPTORS[sourceTab.type]
                                            .iconColor
                                    }
                                    label={sourceTab.metadata.title}
                                    showSyncStatus={false}
                                    onClick={() => handleSync(sourceTab.id)}
                                />
                            </li>
                        ))}
                        <li>
                            <SyncListItem
                                icon={ManualSyncIcon}
                                label="Sync manually"
                                showSyncStatus={false}
                                onClick={handleManualSync}
                            />
                        </li>
                    </ul>
                </div>
            </div>
        </div>
    );
}
