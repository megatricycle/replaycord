import { APP_NAME } from '../shared/appInfo';
import {
    isFiniteNumber,
    isNullableString,
    isRecord,
    isSourceTabStatus,
    isTabStatus,
} from '../shared/guards';
import type {
    ContentMessage,
    DiscordContentMessage,
    DiscordTabReport,
    ManualSyncUpdate,
    PlaybackTimestampResponse,
    PopupRequest,
    SourceContentMessage,
    SourceOptionsResponse,
    SourceSyncOptions,
    SourceTabReport,
    TabContext,
} from '../types';
import {
    forgetActionBadge,
    refreshActionBadges,
    startActionBadges,
} from './badges';
import {
    forgetSourceTabOffset,
    getActiveManualSyncTargets,
    getActiveSourceSyncTargetTabIds,
    getDiscordTabInformation,
    getDiscordTabs,
    getManualSyncInformation,
    getPlaybackTimestamp,
    getSourceTabInformation,
    getSourceTabs,
    recordDiscordTab,
    recordSourceTab,
    recordTimestamp,
    startManualSync,
    startSourceSync,
    stopManualSync,
    stopSourceSync,
    unregisterTab,
    unregisterTabForNavigation,
    updateManualSync,
    updateSourceSyncOptions,
} from './registry';
import { findSourceForHostname, isSourceId } from './sources';

function isSourceTabReport(value: unknown): value is SourceTabReport {
    if (
        !isRecord(value) ||
        !isSourceId(value.type) ||
        !isSourceTabStatus(value.status) ||
        !isNullableString(value.error) ||
        typeof value.offset !== 'number' ||
        !isNullableString(value.itemKey) ||
        !(value.metadata === null || isRecord(value.metadata))
    ) {
        return false;
    }

    // Only YouTube measures a trimmed amount; a SPWN report has no such key.
    return (
        value.type !== 'youtube' ||
        value.missingTimeSeconds === null ||
        isFiniteNumber(value.missingTimeSeconds)
    );
}

function isDiscordTabReport(value: unknown): value is DiscordTabReport {
    return (
        isRecord(value) &&
        typeof value.url === 'string' &&
        isTabStatus(value.status) &&
        isNullableString(value.error) &&
        isNullableString(value.channelName) &&
        isNullableString(value.serverName)
    );
}

function isManualSyncUpdate(value: unknown): value is ManualSyncUpdate {
    return (
        isRecord(value) &&
        (value.currentDateTime === undefined ||
            typeof value.currentDateTime === 'string') &&
        (value.isPaused === undefined || typeof value.isPaused === 'boolean')
    );
}

function isContentMessage(request: unknown): request is ContentMessage {
    if (!isRecord(request)) {
        return false;
    }

    switch (request.type) {
        case 'update_source_tab':
            return (
                isSourceTabReport(request.report) &&
                isNullableString(request.timestamp)
            );
        case 'update_discord_tab':
            return isDiscordTabReport(request.report);
        case 'unregister_tab':
            return true;
        case 'video_timeupdate':
            return isNullableString(request.timestamp);
        default:
            return false;
    }
}

function isPopupRequest(request: unknown): request is PopupRequest {
    if (!isRecord(request)) {
        return false;
    }

    switch (request.type) {
        case 'get_tab_context':
        case 'get_source_tab_information':
        case 'get_discord_tab_information':
        case 'get_playback_timestamp':
        case 'get_manual_sync':
            return typeof request.tabId === 'number';
        case 'get_discord_tabs':
            return true;
        case 'get_source_tabs':
            return true;
        case 'start_source_sync':
        case 'stop_source_sync':
            return (
                typeof request.sourceTabId === 'number' &&
                typeof request.discordTabId === 'number'
            );
        case 'update_source_sync_options':
            return (
                typeof request.sourceTabId === 'number' &&
                isRecord(request.options)
            );
        case 'start_manual_sync':
        case 'stop_manual_sync':
            return typeof request.discordTabId === 'number';
        case 'update_manual_sync':
            return (
                typeof request.discordTabId === 'number' &&
                isManualSyncUpdate(request.update)
            );
        default:
            return false;
    }
}

/**
 * Which popup mode a tab should use. Deliberately based on the tab's URL and
 * not on the registry: a tab whose content script never loaded still has to be
 * recognised, so that the popup can report it cannot reach the tab.
 */
async function resolveTabContext(tabId: number): Promise<TabContext> {
    try {
        const { url } = await chrome.tabs.get(tabId);

        if (url) {
            const { hostname } = new URL(url);
            const source = findSourceForHostname(hostname);

            if (source) {
                return { kind: source };
            }

            if (
                hostname === 'discord.com' ||
                hostname.endsWith('.discord.com')
            ) {
                return { kind: 'discord' };
            }
        }
    } catch {
        // A missing tab or an unparseable URL means "not ours".
    }

    return { kind: 'other' };
}

async function sendDiscordMessage(
    tabId: number,
    message: DiscordContentMessage,
): Promise<void> {
    try {
        await chrome.tabs.sendMessage(tabId, message);
    } catch {
        // The tab may have closed between listing it and sending.
    }
}

async function forwardTimestamp(
    sourceTabId: number,
    timestamp: string | null,
    options?: { ignorePause?: boolean },
): Promise<void> {
    if (timestamp === null) {
        return;
    }

    const targetTabIds = await getActiveSourceSyncTargetTabIds(
        sourceTabId,
        options,
    );

    await Promise.all(
        targetTabIds.map((tabId) =>
            sendDiscordMessage(tabId, {
                type: 'video_timeupdate',
                timestamp,
            }),
        ),
    );
}

/** The manual clock has to look continuous, so it advances several times a second. */
const MANUAL_SYNC_TICK_MS = 250;

async function tickManualSyncs(): Promise<void> {
    const targets = await getActiveManualSyncTargets();

    if (!targets.length) {
        return;
    }

    await Promise.all(
        targets.map(({ tabId, timestamp }) =>
            sendDiscordMessage(tabId, {
                type: 'video_timeupdate',
                timestamp,
            }),
        ),
    );
}

async function handleContentMessage(
    request: ContentMessage,
    sender: chrome.runtime.MessageSender,
): Promise<void> {
    const tabId = sender.tab?.id;

    if (typeof tabId !== 'number') {
        return;
    }

    switch (request.type) {
        case 'update_source_tab': {
            const offset = await recordSourceTab(
                tabId,
                request.report,
                request.timestamp,
                sender.tab?.url,
            );

            await pushTunedOffset(tabId, offset, request.report.offset);
            return;
        }
        case 'update_discord_tab':
            await recordDiscordTab(tabId, request.report);
            return;
        case 'unregister_tab':
            await unregisterTab(tabId);
            return;
        case 'video_timeupdate':
            await recordTimestamp(tabId, request.timestamp);
            await forwardTimestamp(tabId, request.timestamp);
            return;
    }
}

/**
 * Tells a content script the offset the user tuned for its tab.
 *
 * A content script that has just loaded - on a reload, or after navigating
 * within the source - starts from its source's default and reports that. The
 * registry keeps the tuned value, so it has to be pushed back; without this the
 * preference would be visible in the popup but not actually applied.
 */
async function pushTunedOffset(
    tabId: number,
    tunedOffset: number,
    reportedOffset: number,
): Promise<void> {
    if (tunedOffset === reportedOffset) {
        return;
    }

    try {
        // Chrome resolves `undefined` when the listener answers with nothing, so
        // the response type has to admit it rather than promise a value.
        const response = await chrome.tabs.sendMessage<
            SourceContentMessage,
            SourceOptionsResponse | undefined
        >(tabId, { type: 'options_updated', offset: tunedOffset });

        await recordTimestamp(tabId, response?.timestamp ?? null);
    } catch {
        // The script may still be booting; its next report carries the adopted
        // offset's timestamp anyway.
    }
}

/**
 * Applies an option change and returns the recalculated timestamp.
 *
 * The content script reports its new timestamp in the response rather than in a
 * follow-up message: an ack and a separate message travel on different
 * channels, so only the response guarantees the cache is current by the time
 * the popup refetches.
 */
async function handleUpdateSourceSyncOptions(
    sourceTabId: number,
    options: Partial<SourceSyncOptions>,
): Promise<PlaybackTimestampResponse> {
    const offset = await updateSourceSyncOptions(sourceTabId, options);

    if (offset === null) {
        return { timestamp: null };
    }

    if (options.offset === undefined) {
        return { timestamp: await getPlaybackTimestamp(sourceTabId) };
    }

    try {
        const response = await chrome.tabs.sendMessage<
            SourceContentMessage,
            SourceOptionsResponse | undefined
        >(sourceTabId, { type: 'options_updated', offset });
        const timestamp = response?.timestamp ?? null;

        await recordTimestamp(sourceTabId, timestamp);

        return { timestamp };
    } catch {
        return { timestamp: await getPlaybackTimestamp(sourceTabId) };
    }
}

async function handlePopupRequest(request: PopupRequest): Promise<unknown> {
    switch (request.type) {
        case 'get_tab_context':
            return resolveTabContext(request.tabId);
        case 'get_source_tab_information': {
            const information = await getSourceTabInformation(request.tabId);

            if (!information) {
                console.warn(
                    `No registered content script for source tab ${request.tabId}`,
                );
            }

            return information;
        }
        case 'get_discord_tabs':
            return getDiscordTabs();
        case 'get_source_tabs':
            return getSourceTabs();
        case 'get_discord_tab_information': {
            const information = await getDiscordTabInformation(request.tabId);

            if (!information) {
                console.warn(
                    `No registered content script for Discord tab ${request.tabId}`,
                );
            }

            return information;
        }
        case 'get_playback_timestamp':
            return {
                timestamp: await getPlaybackTimestamp(request.tabId),
            } satisfies PlaybackTimestampResponse;
        case 'start_source_sync': {
            const started = await startSourceSync(
                request.sourceTabId,
                request.discordTabId,
            );

            // The source may be paused, or its timestamp may have been reported
            // while the video sat still, so nothing would arrive on its own.
            // Placing the chat once is what makes a freshly attached sync begin
            // where the video actually is.
            if (started) {
                await forwardTimestamp(
                    request.sourceTabId,
                    await getPlaybackTimestamp(request.sourceTabId),
                    { ignorePause: true },
                );
            }

            return started;
        }
        case 'stop_source_sync':
            await stopSourceSync(request.sourceTabId, request.discordTabId);

            return null;
        case 'update_source_sync_options':
            return handleUpdateSourceSyncOptions(
                request.sourceTabId,
                request.options,
            );
        case 'get_manual_sync':
            return getManualSyncInformation(request.tabId);
        case 'start_manual_sync':
            return startManualSync(request.discordTabId);
        case 'stop_manual_sync':
            await stopManualSync(request.discordTabId);

            return null;
        case 'update_manual_sync':
            return updateManualSync(request.discordTabId, request.update);
    }
}

async function respondToPopupRequest(
    request: PopupRequest,
    sendResponse: (response: unknown) => void,
): Promise<void> {
    try {
        const response = await handlePopupRequest(request);

        sendResponse(response ?? null);
    } catch (error: unknown) {
        // The popup only sees a null response, so the request type has to be
        // logged here for either console to be useful.
        console.error(`Failed to handle a "${request.type}" request`, error);
        sendResponse(null);
    }
}

function run() {
    console.log(`${APP_NAME} VOD service worker is running.`);

    startActionBadges();

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        // Fire-and-forget reports: do not keep the channel open.
        if (isContentMessage(request)) {
            void handleContentMessage(request, sender);

            return false;
        }

        // Requests must always answer, or the caller waits until the port
        // closes on it.
        if (isPopupRequest(request)) {
            void respondToPopupRequest(request, sendResponse);

            return true;
        }

        return false;
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
        forgetActionBadge(tabId);
        void unregisterTab(tabId);
        void forgetSourceTabOffset(tabId);
    });

    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (changeInfo.status === 'loading') {
            void unregisterTabForNavigation(tabId, changeInfo.url);
            void refreshActionBadges();
        }
    });

    setInterval(() => {
        void tickManualSyncs();
    }, MANUAL_SYNC_TICK_MS);
}

run();
