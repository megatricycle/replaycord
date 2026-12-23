import { isRecord } from '../../shared/guards';
import { serializeMetadata } from '../../shared/metadata';
import { missingTimeSeconds } from '../../shared/missingTime';
import type {
    SourceTabStatus,
    YouTubeMetadata,
    YouTubeTabReport,
} from '../../types';
import {
    createInspectionGate,
    createPendingRetry,
    createReporter,
    createVideoInstrumenter,
    listenForOffsetUpdates,
    startInspectionLoop,
} from '../scaffold';

/**
 * Seconds of chat lag, subtracted from playback. This anchor is already the
 * video's own zero point, so it needs no correction; a source that anchors on a
 * different clock compensates there instead of here.
 */
const DEFAULT_OFFSET = 3;

function run(): void {
    let offset = DEFAULT_OFFSET;
    let metadata: YouTubeMetadata | null = null;
    let status: SourceTabStatus = 'pending';
    let error: string | null = null;

    let videoStreamElement: HTMLVideoElement | null = null;

    /**
     * How much of the broadcast this VOD is missing, derived from the window
     * its metadata spans and the player's own length.
     *
     * The player is the only source of `duration`, so this is `null` until it
     * exists and has loaded; `durationchange` re-inspects when it does.
     */
    function computeMissingTime(): number | null {
        if (!metadata || !videoStreamElement) {
            return null;
        }

        const { duration } = videoStreamElement;
        const broadcastSeconds =
            (metadata.endDateTime.getTime() -
                metadata.startDateTime.getTime()) /
            1000;

        return missingTimeSeconds(
            broadcastSeconds,
            Number.isFinite(duration) ? duration : null,
            metadata.isPremiere,
        );
    }

    const reporter = createReporter<YouTubeTabReport>({
        buildReport: () => ({
            type: 'youtube',
            status,
            error,
            metadata: serializeMetadata(metadata),
            offset,
            itemKey: itemKey(),
            missingTimeSeconds: computeMissingTime(),
        }),
        getTimestamp,
    });

    function getTimestamp(): string | null {
        if (!videoStreamElement || !metadata) {
            return null;
        }

        const { currentTime, duration } = videoStreamElement;

        let startDateTime = metadata.startDateTime;

        if (metadata.isPremiere) {
            // startDateTime does not include the countdown timer, so derive it
            // from the video length and the end date instead. Doing this for
            // real livestreams adds a noticeable delay to chat.
            if (!Number.isFinite(duration)) {
                return null;
            }

            startDateTime = new Date(
                metadata.endDateTime.getTime() - duration * 1000,
            );
        }

        const timestamp = new Date(
            startDateTime.getTime() + (currentTime - offset) * 1000,
        );

        if (Number.isNaN(timestamp.getTime())) {
            return null;
        }

        return timestamp.toISOString();
    }

    const instrumentVideo = createVideoInstrumenter(reporter.sendTimestamp, {
        // `duration` is what the trimmed-amount calculation needs, and it is
        // not known when the player is first attached. A re-inspection turns
        // the still-`null` value into a real one.
        durationchange: () => inspect(true),
    });

    const pendingRetry = createPendingRetry({
        isPending: () => status === 'pending',
        recheck: () => inspect(true),
    });

    const gate = createInspectionGate();

    /**
     * Recomputes the tab's state from the live DOM. This is the only place that
     * decides `status`, so a page that renders slowly, swaps its microformat or
     * replaces its player converges on the right answer instead of being stuck
     * with whatever the first look found.
     */
    function inspect(force = false): void {
        const href = location.href;
        const rawMicroformat = microformatSource();
        const video = document.querySelector<HTMLVideoElement>('.video-stream');
        // The duration is part of the signature so a player that only now
        // reported its length recomputes `missingTimeSeconds`, even if the
        // microformat did not change.
        const signature = `${href}\n${rawMicroformat ?? ''}\n${video?.duration ?? 'unknown'}`;

        if (gate.isRedundant(signature, force, video !== videoStreamElement)) {
            return;
        }

        gate.markInspected(signature);
        videoStreamElement = video;
        instrumentVideo(video);

        if (gate.hrefChanged(href)) {
            reporter.invalidate();
        }

        if (!isWatchUrl(location.pathname)) {
            metadata = null;
            status = 'invalid';
            error = null;
            pendingRetry.stop();
            reporter.report(null);

            return;
        }

        const metadataResult = parseMetadata(rawMicroformat);

        switch (metadataResult.kind) {
            case 'ready':
                metadata = metadataResult.metadata;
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
                error = metadataResult.message;
                pendingRetry.stop();
                break;
        }

        reporter.report(getTimestamp());
    }

    listenForOffsetUpdates({
        setOffset: (nextOffset) => {
            offset = nextOffset;
        },
        getTimestamp,
    });

    startInspectionLoop({
        inspect,
        // YouTube navigates with `pushState`, which never reaches
        // `chrome.tabs.onUpdated`. `yt-navigate-finish` is the signal that a
        // watch page appeared or changed without the document reloading.
        navigationEvents: ['yt-navigate-finish'],
        onDocumentHidden: pendingRetry.stop,
        onDocumentRestored: () => {
            reporter.invalidate();
            gate.reset();
        },
    });

    inspect(true);
}

run();

/** The pages that can carry a finished livestream VOD. */
function isWatchUrl(pathname: string): boolean {
    return pathname === '/watch' || pathname.startsWith('/live/');
}

/**
 * The video a URL names, or `null` when it names none.
 *
 * Deliberately the video id and not the whole URL: YouTube rewrites its own
 * query string on the same video (timestamps, playlists), and a sync must not
 * be torn down by a cosmetic change.
 */
function itemKey(): string | null {
    const liveMatch = location.pathname.match(/^\/live\/([^/]+)/);

    if (liveMatch) {
        return liveMatch[1] ?? null;
    }

    return new URLSearchParams(location.search).get('v');
}

function microformatSource(): string | null {
    const scriptElement = document.querySelector(
        '#microformat script[type="application/ld+json"]',
    );

    return scriptElement?.textContent ?? null;
}

type MetadataParseResult =
    | { kind: 'ready'; metadata: YouTubeMetadata }
    | { kind: 'not-a-vod' }
    | { kind: 'not-yet' }
    | { kind: 'malformed'; message: string };

function parseMetadata(rawMicroformat: string | null): MetadataParseResult {
    if (!rawMicroformat) {
        return { kind: 'not-yet' };
    }

    let parsedMicroformat: unknown;

    try {
        parsedMicroformat = JSON.parse(rawMicroformat);
    } catch (parseError) {
        return {
            kind: 'malformed',
            message:
                parseError instanceof Error
                    ? parseError.message
                    : String(parseError),
        };
    }

    if (!isRecord(parsedMicroformat)) {
        return { kind: 'not-yet' };
    }

    const canonicalUrl = parsedMicroformat['@id'];

    if (typeof canonicalUrl !== 'string') {
        return { kind: 'not-yet' };
    }

    let url: URL;

    try {
        url = new URL(canonicalUrl);
    } catch {
        return { kind: 'malformed', message: 'Unusable YouTube metadata' };
    }

    const id = url.pathname.includes('/live/')
        ? (url.pathname.split('/live/')[1] ?? null)
        : url.searchParams.get('v');

    const title =
        typeof parsedMicroformat.name === 'string'
            ? parsedMicroformat.name
            : '';
    const thumbnailUrls = parsedMicroformat.thumbnailUrl;
    const thumbnail =
        Array.isArray(thumbnailUrls) && typeof thumbnailUrls[0] === 'string'
            ? thumbnailUrls[0]
            : null;
    const channelTitle =
        typeof parsedMicroformat.author === 'string'
            ? parsedMicroformat.author
            : '';

    // YouTube only records a `publication` (a broadcast window) for content
    // that aired live - a livestream archive or a premiere. A regular uploaded
    // video has no `publication` entry at all; it carries an `uploadDate`
    // instead. So its absence means "nothing to sync here", not "the page is
    // still rendering": a page that has not rendered its microformat yet has
    // none at all (or one without an `@id`), which the checks above catch.
    const firstPublication = Array.isArray(parsedMicroformat.publication)
        ? parsedMicroformat.publication[0]
        : undefined;

    if (!isRecord(firstPublication)) {
        return { kind: 'not-a-vod' };
    }

    const publication = firstPublication;
    const endDateValue = publication.endDate;

    if (
        !endDateValue ||
        (typeof endDateValue !== 'string' && typeof endDateValue !== 'number')
    ) {
        return { kind: 'not-a-vod' };
    }

    if (!id || !title || !channelTitle) {
        return { kind: 'malformed', message: 'Incomplete YouTube metadata' };
    }

    const startDateValue = publication.startDate;
    const startDateTime = new Date(
        typeof startDateValue === 'string' || typeof startDateValue === 'number'
            ? startDateValue
            : Number.NaN,
    );
    const endDateTime = new Date(endDateValue);

    if (
        Number.isNaN(startDateTime.getTime()) ||
        Number.isNaN(endDateTime.getTime())
    ) {
        return { kind: 'malformed', message: 'Incomplete YouTube metadata' };
    }

    // To tell a premiere from a regular livestream, look for the "Premiered"
    // keyword somewhere on the page.
    const infoText = document.querySelector(
        '#info-strings yt-formatted-string',
    );
    const isPremiere = infoText?.textContent?.includes('Premiered') ?? false;

    return {
        kind: 'ready',
        metadata: {
            id,
            title,
            channelTitle,
            thumbnail,
            startDateTime,
            endDateTime,
            isPremiere,
        },
    };
}
