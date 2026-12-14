import { isRecord } from '../shared/guards';
import type {
    ContentMessage,
    SourceContentMessage,
    SourceOptionsResponse,
    SourceTabReport,
} from '../types';

/** How long to wait before re-reading the DOM after a burst of mutations. */
const INSPECT_DEBOUNCE_MS = 150;

/**
 * A watch page renders in stages, so a tab that is not syncable yet is
 * re-inspected on this cadence until its metadata lands.
 */
const PENDING_RETRY_MS = 1000;

async function postContentMessage(message: ContentMessage): Promise<void> {
    try {
        await chrome.runtime.sendMessage(message);
    } catch {
        // The service worker may be restarting; the next report re-sends.
    }
}

/**
 * Reports a tab's state and its playback timestamp to the background.
 *
 * Both are deduplicated by content, because a player emits `timeupdate` about
 * four times a second and the background would otherwise be flooded.
 */
export function createReporter<Report extends SourceTabReport>({
    buildReport,
    getTimestamp,
}: {
    buildReport: () => Report;
    getTimestamp: () => string | null;
}): {
    report: (timestamp: string | null) => void;
    sendTimestamp: () => void;
    invalidate: () => void;
} {
    let lastReport: string | null = null;
    let lastReportedTimestamp: string | null = null;

    function report(timestamp: string | null): void {
        const report = buildReport();
        const serialized = JSON.stringify(report);

        if (serialized === lastReport && timestamp === lastReportedTimestamp) {
            return;
        }

        lastReport = serialized;
        lastReportedTimestamp = timestamp;

        void postContentMessage({
            type: 'update_source_tab',
            report,
            timestamp,
        });
    }

    function sendTimestamp(): void {
        void postContentMessage({
            type: 'video_timeupdate',
            timestamp: getTimestamp(),
        });
    }

    /**
     * Reports are deduplicated by content, so a URL change has to be able to
     * produce a new one even when nothing else moved.
     */
    function invalidate(): void {
        lastReport = null;
    }

    return { report, sendTimestamp, invalidate };
}

/**
 * Re-inspects a tab that is not syncable yet until its metadata arrives.
 *
 * Without this a page that finishes rendering after the first look would stay
 * stuck in `pending`.
 */
export function createPendingRetry({
    isPending,
    recheck,
}: {
    isPending: () => boolean;
    recheck: () => void;
}): { start: () => void; stop: () => void } {
    let timer: ReturnType<typeof setTimeout> | null = null;

    function stop(): void {
        if (timer === null) {
            return;
        }

        clearTimeout(timer);
        timer = null;
    }

    function start(): void {
        if (timer !== null) {
            return;
        }

        timer = setTimeout(() => {
            timer = null;
            recheck();

            if (isPending()) {
                start();
            }
        }, PENDING_RETRY_MS);
    }

    return { start, stop };
}

/**
 * Decides whether a look at the DOM can be skipped.
 *
 * Inspecting is driven by mutation events, which fire constantly on these
 * pages, so each source summarises what it depends on into a signature and
 * only recomputes when that signature - or the player element - changed.
 */
export function createInspectionGate(): {
    isRedundant: (
        signature: string,
        force: boolean,
        playerReplaced: boolean,
    ) => boolean;
    markInspected: (signature: string) => void;
    hrefChanged: (href: string) => boolean;
    reset: () => void;
} {
    let lastSignature: string | null = null;
    let lastHref: string | null = null;

    return {
        isRedundant(signature, force, playerReplaced) {
            return !force && !playerReplaced && signature === lastSignature;
        },
        markInspected(signature) {
            lastSignature = signature;
        },
        /** True the first time a href is seen, and whenever it changes. */
        hrefChanged(href) {
            if (href === lastHref) {
                return false;
            }

            lastHref = href;

            return true;
        },
        /** Every cached decision is stale after a document restore. */
        reset() {
            lastSignature = null;
            lastHref = null;
        },
    };
}

/**
 * Subscribes to a player's `timeupdate` exactly once per element.
 *
 * Players are replaced as the page navigates, so the set is keyed by element
 * rather than being reset by hand.
 */
export function createVideoInstrumenter(
    onTimeUpdate: () => void,
    extraListeners: Record<string, () => void> = {},
): (element: HTMLVideoElement | null) => void {
    const instrumented = new WeakSet<HTMLVideoElement>();

    return (element) => {
        if (!element || instrumented.has(element)) {
            return;
        }

        instrumented.add(element);
        element.addEventListener('timeupdate', onTimeUpdate);

        for (const [type, listener] of Object.entries(extraListeners)) {
            element.addEventListener(type, listener);
        }
    };
}

/**
 * Wires the events that can make a page syncable or not, and debounces them
 * into `inspect`.
 *
 * `inspect` is called once by the caller afterwards: the order of that first
 * look relative to a source's own timers is source-specific.
 */
export function startInspectionLoop({
    inspect,
    navigationEvents = [],
    onDocumentHidden,
    onDocumentRestored,
}: {
    inspect: (force?: boolean) => void;
    navigationEvents?: readonly string[];
    onDocumentHidden?: () => void;
    onDocumentRestored?: () => void;
}): { scheduleInspect: () => void } {
    let timer: ReturnType<typeof setTimeout> | null = null;

    function scheduleInspect(): void {
        if (timer !== null) {
            return;
        }

        timer = setTimeout(() => {
            timer = null;
            inspect();
        }, INSPECT_DEBOUNCE_MS);
    }

    window.addEventListener('pagehide', () => {
        onDocumentHidden?.();

        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }

        void postContentMessage({ type: 'unregister_tab' });
    });

    window.addEventListener('pageshow', (event) => {
        if (!event.persisted) {
            return;
        }

        onDocumentRestored?.();
        inspect(true);
    });

    window.addEventListener('popstate', scheduleInspect);

    // A background tab can defer creating its player until it is shown, which
    // is a large part of why this used to fail intermittently.
    document.addEventListener('visibilitychange', scheduleInspect);

    for (const event of navigationEvents) {
        window.addEventListener(event, scheduleInspect);
    }

    new MutationObserver(scheduleInspect).observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
    });

    return { scheduleInspect };
}

/**
 * Applies an offset the popup changed and answers with the recalculated
 * timestamp.
 *
 * The response carries the timestamp rather than a follow-up message: an ack
 * and a separate message travel on different channels, so only the response
 * guarantees the background's cache is current when the popup refetches.
 */
export function listenForOffsetUpdates({
    setOffset,
    getTimestamp,
}: {
    setOffset: (offset: number) => void;
    getTimestamp: () => string | null;
}): void {
    chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
        if (!isSourceContentMessage(request)) {
            return false;
        }

        setOffset(request.offset);

        sendResponse({
            timestamp: getTimestamp(),
        } satisfies SourceOptionsResponse);

        return false;
    });
}

function isSourceContentMessage(
    request: unknown,
): request is SourceContentMessage {
    return (
        isRecord(request) &&
        request.type === 'options_updated' &&
        typeof request.offset === 'number'
    );
}
