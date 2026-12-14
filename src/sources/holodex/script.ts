import { isFiniteNumber } from '../../shared/guards';
import { serializeMetadata } from '../../shared/metadata';
import type {
    HolodexMetadata,
    HolodexTabReport,
    SourceTabStatus,
} from '../../types';
import {
    createInspectionGate,
    createPendingRetry,
    createReporter,
    listenForOffsetUpdates,
    startInspectionLoop,
} from '../scaffold';
import {
    MULTIVIEW_ITEM_KEY,
    isHolodexBridgePayload,
    pageKindFor,
    parseHolodexMetadata,
    type HolodexBridgePayload,
} from './bridge';

/**
 * The isolated half of the Holodex source.
 *
 * `page.ts` runs in the page's own JS context because that is the only place the
 * Vue store exists, and posts snapshots of it; this file is a normal source
 * adapter that turns those snapshots into reports. The message contract lives in
 * `./bridge`, so neither file has to know how the other is built.
 *
 * Seconds of chat lag, subtracted from playback. Holodex's anchor is the
 * stream's real start, so it needs no correction of its own.
 */
const DEFAULT_OFFSET = 3;

function run(): void {
    let offset = DEFAULT_OFFSET;
    let metadata: HolodexMetadata | null = null;
    let status: SourceTabStatus = 'pending';
    let error: string | null = null;
    let payload: HolodexBridgePayload | null = null;
    /**
     * The position last forwarded. Compared rather than relying on a player
     * event, so a paused page stays quiet instead of repeating a timestamp.
     */
    let reportedTime: number | null = null;

    const reporter = createReporter<HolodexTabReport>({
        buildReport: () => ({
            type: 'holodex',
            status,
            error,
            metadata: serializeMetadata(metadata),
            offset,
            itemKey: itemKey(),
        }),
        getTimestamp,
    });

    function getTimestamp(): string | null {
        if (!metadata || !payload || !isFiniteNumber(payload.currentTime)) {
            return null;
        }

        const timestamp = new Date(
            metadata.startDateTime.getTime() +
                (payload.currentTime - offset) * 1000,
        );

        if (Number.isNaN(timestamp.getTime())) {
            return null;
        }

        return timestamp.toISOString();
    }

    const pendingRetry = createPendingRetry({
        isPending: () => status === 'pending',
        recheck: () => inspect(true),
    });

    const gate = createInspectionGate();

    /**
     * Recomputes the tab's state from the newest snapshot. This is the only
     * place that decides `status`, so a store that fills in late, or a page that
     * swaps videos without reloading, converges on the right answer.
     */
    function inspect(force = false): void {
        const href = location.href;
        // `currentTime` changes on every sample and cannot affect the report,
        // so the signature only covers what can.
        const signature = [
            href,
            payload?.page ?? 'none',
            payload?.videoId ?? 'none',
            payload?.videoType ?? 'none',
            payload?.videoStatus ?? 'none',
            payload?.title ?? 'none',
            payload?.startActual ?? 'none',
        ].join('\n');

        if (gate.isRedundant(signature, force, false)) {
            return;
        }

        gate.markInspected(signature);

        if (gate.hrefChanged(href)) {
            reporter.invalidate();
            metadata = null;
            status = 'pending';
            error = null;
            pendingRetry.stop();
        }

        if (payload === null) {
            metadata = null;
            status = 'pending';
            error = null;
            pendingRetry.start();
            reporter.report(null);

            return;
        }

        const result = parseHolodexMetadata(payload);

        switch (result.kind) {
            case 'ready':
                metadata = result.metadata;
                status = 'active';
                error = null;
                pendingRetry.stop();
                break;
            case 'not-a-vod':
                metadata = null;
                status = 'invalid';
                error = null;
                pendingRetry.stop();
                break;
            case 'not-yet':
                metadata = null;
                status = 'pending';
                error = null;
                pendingRetry.start();
                break;
            case 'malformed':
                metadata = null;
                status = 'error';
                error = result.message;
                pendingRetry.stop();
                break;
        }

        reporter.report(getTimestamp());
    }

    function applyPayload(next: HolodexBridgePayload): void {
        const previous = payload;
        payload = next;

        const isSameItem =
            previous !== null &&
            previous.page === next.page &&
            previous.videoId === next.videoId &&
            previous.videoType === next.videoType &&
            previous.videoStatus === next.videoStatus &&
            previous.startActual === next.startActual;

        if (!isSameItem) {
            // Another video, or a broadcast that has started or ended since the
            // last sample, changes what the report means.
            reportedTime = null;
            inspect(true);
        }

        if (status !== 'active' || next.currentTime === null) {
            return;
        }

        if (next.currentTime === reportedTime) {
            return;
        }

        reportedTime = next.currentTime;
        reporter.sendTimestamp();
    }

    // The page's own scripts post on this window too - the YouTube iframe
    // player reports into it - so only our tagged snapshots are considered.
    window.addEventListener('message', (event) => {
        if (event.origin !== location.origin) {
            return;
        }

        if (!isHolodexBridgePayload(event.data)) {
            return;
        }

        applyPayload(event.data);
    });

    listenForOffsetUpdates({
        setOffset: (nextOffset) => {
            offset = nextOffset;
        },
        getTimestamp,
    });

    startInspectionLoop({
        inspect,
        onDocumentHidden: pendingRetry.stop,
        onDocumentRestored: () => {
            reporter.invalidate();
            gate.reset();
        },
    });

    // Holodex routes with `history.pushState`, which fires no event, so a
    // snapshot is normally what reveals a route change. This cheap
    // signature-guarded poll covers the case where none arrives at all.
    setInterval(() => inspect(), 1000);

    inspect(true);
}

run();

/**
 * What a sync follows.
 *
 * On a watch page it is the video, so switching videos is a different item. In
 * multiview it is the page itself: the grid is one broadcast surface, and moving
 * the sync to another cell must re-anchor the timestamp rather than tear the
 * sync down.
 */
function itemKey(): string | null {
    const page = pageKindFor(location.pathname);

    if (page === 'multiview') {
        return MULTIVIEW_ITEM_KEY;
    }

    if (page === 'other') {
        return null;
    }

    const pathMatch = location.pathname.match(/^\/watch\/([^/?#]+)/);

    if (pathMatch) {
        return pathMatch[1] ?? null;
    }

    // `Watch.vue` reads `$route.params.id || $route.query.v`.
    return new URLSearchParams(location.search).get('v');
}
