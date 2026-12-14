import {
    isFiniteNumber,
    isNullableString,
    isRecord,
} from '../../shared/guards';
import type { HolodexMetadata } from '../../types';

/**
 * The contract between the two halves of the Holodex source.
 *
 * Holodex keeps its video state in a Vue store, which only the page's own JS
 * context can reach, while reporting to the background requires `chrome.*`,
 * which only an isolated content script has. `page.ts` therefore runs in the
 * MAIN world and posts a snapshot of the store; `script.ts` runs in the
 * isolated world and is the actual source adapter.
 *
 * Everything the two agree on lives here, with no DOM or `chrome` access, so the
 * rules - especially which multiview cell to follow - are unit-testable.
 */

/** Tag that keeps our payloads apart from the page's own messages. */
export const HOLODEX_BRIDGE_SOURCE = 'replaycord-holodex';

/**
 * How a sync identifies a multiview tab.
 *
 * Deliberately not the video id: a multiview grid is one broadcast surface, and
 * moving between cells is the same gesture as switching camera angles on SPWN,
 * which must re-anchor the timestamp instead of tearing the sync down.
 */
export const MULTIVIEW_ITEM_KEY = 'multiview';

/**
 * Which Holodex page a snapshot came from.
 *
 * `other` covers every page with neither a watch player nor a multiview grid,
 * which the adapter reports as not syncable.
 */
export type HolodexPageKind = 'watch' | 'multiview' | 'other';

/**
 * One video, normalised from the store. Nulls mean "not known yet", which is
 * the ordinary state while Holodex is still fetching video data.
 */
export type HolodexTarget = {
    videoId: string;
    /** `stream`, `clip`, `twitch`… exactly as the store spells it. */
    videoType: string | null;
    /** `past`, `live`, `upcoming`… exactly as the store spells it. */
    videoStatus: string | null;
    title: string | null;
    /** The stream's real start; falls back to `available_at` when absent. */
    startActual: string | null;
    endActual: string | null;
    duration: number | null;
    currentTime: number | null;
};

/**
 * What `page.ts` posts and `script.ts` accepts.
 *
 * Declared separately from `HolodexTarget` rather than extending it: a snapshot
 * of a page with no resolvable video yet is still a real payload, and every
 * field it could not fill in is `null` instead of a missing key.
 */
export type HolodexBridgePayload = {
    source: typeof HOLODEX_BRIDGE_SOURCE;
    page: HolodexPageKind;
    videoId: string | null;
    videoType: string | null;
    videoStatus: string | null;
    title: string | null;
    startActual: string | null;
    endActual: string | null;
    duration: number | null;
    currentTime: number | null;
};

export type HolodexParseResult =
    | { kind: 'ready'; metadata: HolodexMetadata }
    | { kind: 'not-a-vod' }
    | { kind: 'not-yet' }
    | { kind: 'malformed'; message: string };

/** Which kind of page a pathname names. */
export function pageKindFor(pathname: string): HolodexPageKind {
    if (pathname === '/multiview' || pathname.startsWith('/multiview/')) {
        return 'multiview';
    }

    // `Watch.vue` reads `$route.params.id || $route.query.v`, so both the
    // `/watch/<id>` and the `/watch?v=<id>` forms are watch pages.
    if (pathname === '/watch' || pathname.startsWith('/watch/')) {
        return 'watch';
    }

    return 'other';
}

function isNullableNumber(value: unknown): value is number | null {
    return value === null || isFiniteNumber(value);
}

/**
 * Everything a message has to satisfy before it is treated as ours.
 *
 * The page's own scripts post on this window too, and MAIN-world code is
 * writable by the page, so this checks shape rather than trusting the sender.
 */
export function isHolodexBridgePayload(
    value: unknown,
): value is HolodexBridgePayload {
    if (!isRecord(value)) {
        return false;
    }

    return (
        value['source'] === HOLODEX_BRIDGE_SOURCE &&
        (value['page'] === 'watch' ||
            value['page'] === 'multiview' ||
            value['page'] === 'other') &&
        isNullableString(value['videoId']) &&
        isNullableString(value['videoType']) &&
        isNullableString(value['videoStatus']) &&
        isNullableString(value['title']) &&
        isNullableString(value['startActual']) &&
        isNullableString(value['endActual']) &&
        isNullableNumber(value['duration']) &&
        isNullableNumber(value['currentTime'])
    );
}

/**
 * Turns a payload into metadata, or explains why the page is not syncable yet.
 *
 * `not-yet` is the common case here: Holodex fills its store asynchronously, and
 * the watch page then pushes live updates through its own socket, which this
 * bridge picks up on the next sample.
 */
export function parseHolodexMetadata(
    payload: HolodexBridgePayload,
): HolodexParseResult {
    if (payload.page === 'other') {
        return { kind: 'not-a-vod' };
    }

    if (
        !payload.videoId ||
        !payload.title ||
        payload.videoType === null ||
        payload.videoStatus === null
    ) {
        return { kind: 'not-yet' };
    }

    // Clips are ordinary uploads with no broadcast window to anchor on.
    if (payload.videoType !== 'stream') {
        return { kind: 'not-a-vod' };
    }

    // Only a finished broadcast has an archive to replay. A scheduled stream
    // has not started, and an ongoing one has no complete archive yet - both
    // still carry a start time, which is what used to make them look syncable.
    if (payload.videoStatus !== 'past') {
        return { kind: 'not-a-vod' };
    }

    if (payload.startActual === null) {
        return { kind: 'not-yet' };
    }

    const startDateTime = new Date(payload.startActual);

    if (Number.isNaN(startDateTime.getTime())) {
        return { kind: 'malformed', message: 'Unusable Holodex start time' };
    }

    return {
        kind: 'ready',
        metadata: {
            id: payload.videoId,
            title: payload.title,
            thumbnail: thumbnailUrl(payload.videoId),
            startDateTime,
            endDateTime: resolveEndDateTime(payload, startDateTime),
        },
    };
}

/**
 * The thumbnail, derived from the video id.
 *
 * Holodex's own video object carries no thumbnail URL: its frontend builds the
 * YouTube one the same way (`getVideoThumbnails` in the site's
 * `utils/functions`). `mqdefault` is 16:9, matches the popup card, and always
 * exists - `maxresdefault` 404s on some streams.
 */
function thumbnailUrl(videoId: string): string {
    return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}

/**
 * When the broadcast ended.
 *
 * Only known once the stream is over, so an ongoing stream falls back to its
 * current length, and a stream with neither falls back to its start. Nothing
 * reads this value for Holodex; the fallbacks only keep the metadata shape
 * honest instead of inventing a window.
 */
function resolveEndDateTime(
    payload: HolodexBridgePayload,
    startDateTime: Date,
): Date {
    if (payload.endActual !== null) {
        const parsed = new Date(payload.endActual);

        if (!Number.isNaN(parsed.getTime())) {
            return parsed;
        }
    }

    if (payload.duration !== null && payload.duration > 0) {
        return new Date(startDateTime.getTime() + payload.duration * 1000);
    }

    return startDateTime;
}

/**
 * The single video on a watch page, taken from `store.state.watch.video`.
 *
 * `currentTime` is passed separately because the watch view keeps it on its own
 * component rather than in the store.
 */
export function selectWatchTarget(
    video: unknown,
    currentTime: number | null,
): HolodexTarget | null {
    return isRecord(video) ? toTarget(video, currentTime) : null;
}

/**
 * Which cell of a multiview grid a sync should follow.
 *
 * Holodex has no "focused cell" - every cell owns its own player - but
 * `muteOthers` leaves exactly one cell unmuted as soon as one is played, which
 * makes the unmuted cell the one the user is actually listening to. The first
 * video cell in layout order is the fallback, and the layout (not object key
 * order) decides that order.
 *
 * Returns `null` when the grid holds no syncable video cell: all chat cells,
 * only Twitch cells, or cells whose players have not reported a position yet.
 */
export function selectMultiviewTarget(state: unknown): HolodexTarget | null {
    if (!isRecord(state) || !isRecord(state['layoutContent'])) {
        return null;
    }

    const layoutContent = state['layoutContent'];
    const candidates: Array<{ target: HolodexTarget; isUnmuted: boolean }> = [];

    for (const cellId of orderedCellIds(state['layout'], layoutContent)) {
        const candidate = toCellCandidate(layoutContent[cellId]);

        if (candidate) {
            candidates.push(candidate);
        }
    }

    const preferred = candidates.find((candidate) => candidate.isUnmuted);

    return (preferred ?? candidates[0])?.target ?? null;
}

function toCellCandidate(
    cell: unknown,
): { target: HolodexTarget; isUnmuted: boolean } | null {
    if (!isRecord(cell) || cell['type'] !== 'video') {
        return null;
    }

    // A cell that has not started playing has no position to sync to yet.
    const currentTime = cell['currentTime'];

    if (!isFiniteNumber(currentTime)) {
        return null;
    }

    const video = cell['video'];

    if (!isRecord(video)) {
        return null;
    }

    const target = toTarget(video, currentTime);

    return target ? { target, isUnmuted: cell['muted'] === false } : null;
}

function toTarget(
    video: Record<string, unknown>,
    currentTime: number | null,
): HolodexTarget | null {
    const videoId = video['id'];

    // Twitch cells carry no broadcast start this source can anchor on.
    if (typeof videoId !== 'string' || video['type'] === 'twitch') {
        return null;
    }

    return {
        videoId,
        videoType: typeof video['type'] === 'string' ? video['type'] : null,
        videoStatus:
            typeof video['status'] === 'string' ? video['status'] : null,
        title: typeof video['title'] === 'string' ? video['title'] : null,
        startActual:
            typeof video['start_actual'] === 'string'
                ? video['start_actual']
                : typeof video['available_at'] === 'string'
                  ? video['available_at']
                  : null,
        endActual:
            typeof video['end_actual'] === 'string'
                ? video['end_actual']
                : null,
        duration: isFiniteNumber(video['duration']) ? video['duration'] : null,
        currentTime,
    };
}

/**
 * Cell ids in layout order, then any content left without a layout item.
 *
 * Object key order is not a documented part of the store, so it is only ever
 * used as a last resort to still find a cell rather than dropping it.
 */
function orderedCellIds(
    layout: unknown,
    layoutContent: Record<string, unknown>,
): string[] {
    const ordered: string[] = [];
    const seen = new Set<string>();

    if (Array.isArray(layout)) {
        for (const item of layout) {
            if (!isRecord(item)) {
                continue;
            }

            const cellId = item['i'];

            if (typeof cellId === 'string' && !seen.has(cellId)) {
                seen.add(cellId);
                ordered.push(cellId);
            }
        }
    }

    for (const cellId of Object.keys(layoutContent)) {
        if (!seen.has(cellId)) {
            ordered.push(cellId);
        }
    }

    return ordered;
}
