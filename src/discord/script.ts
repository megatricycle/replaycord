import type {
    ContentMessage,
    DiscordContentMessage,
    DiscordTabReport,
    TabStatus,
} from '../types';
import { latestMessageIndexAtOrBefore } from '../shared/chatTimeline';
import { snowflakeForTimestamp } from '../shared/discordIds';
import { isRecord } from '../shared/guards';

function isDiscordContentMessage(
    request: unknown,
): request is DiscordContentMessage {
    return (
        isRecord(request) &&
        request.type === 'video_timeupdate' &&
        typeof request.timestamp === 'string'
    );
}

async function postContentMessage(message: ContentMessage): Promise<void> {
    try {
        await chrome.runtime.sendMessage(message);
    } catch {
        // The service worker may be restarting; the next report re-sends.
    }
}

/**
 * Derives the channel identity from the tab's own URL and title. Discord titles
 * look like `(1) Discord | #general | My Server`, so the unread badge has to be
 * ignored.
 */
function deriveIdentity(
    href: string,
    title: string,
): { channelName: string | null; serverName: string | null } {
    let pathname: string;

    try {
        pathname = new URL(href).pathname;
    } catch {
        return { channelName: null, serverName: null };
    }

    const match = pathname.match(/^\/channels\/([^/]+)\/(\d+)/);

    if (!match) {
        return { channelName: null, serverName: null };
    }

    const [, guildId] = match;

    if (guildId === undefined) {
        return { channelName: null, serverName: null };
    }

    // Titles read "Discord | <channel> | <server>", so the channel is the
    // second segment and the server the third.
    const segments = title.split(' | ');
    const channelName = segments[1] ?? null;

    if (guildId === '@me') {
        return { channelName, serverName: null };
    }

    if (!/^\d+$/.test(guildId)) {
        return { channelName: null, serverName: null };
    }

    return { channelName, serverName: segments[2] ?? null };
}

/**
 * How far above the scroller's bottom edge the synced message is parked. Landing
 * it flush against the edge leaves its last pixels on the boundary, where
 * subpixel rounding can clip them.
 */
const MESSAGE_BOTTOM_MARGIN_PX = 18;

/**
 * How many jumps one page load may make, and how close two targets have to be to
 * count as the same one.
 *
 * Discord's message routes accept an id for a message that does not exist, so a
 * timestamp becomes a message-id cursor and `around` resolves the messages
 * surrounding it in a single request. The bounds exist because a target outside
 * the channel's range can never be reached: without them every update would
 * jump again to the same hopeless place.
 */
const MAX_JUMPS_PER_PAGE = 3;
const JUMP_BUCKET_MS = 5 * 60_000;

/**
 * How far the clock has to move between two updates before the movement counts
 * as a seek rather than playback.
 *
 * Playback advances a second at a time, so a bigger step means the video was
 * scrubbed (or the offset retuned) and the chat should be taken straight to the
 * new point instead of walking to it.
 */
const SEEK_THRESHOLD_MS = 60_000;

let jumpCount = 0;
let lastJumpBucket: number | null = null;
let lastTarget: number | null = null;

/**
 * Records `target` and reports whether it is a seek.
 *
 * An unparseable target is ignored rather than recorded, so one bad report
 * cannot make the next good one look like a seek.
 */
function isSeek(target: number): boolean {
    if (!Number.isFinite(target)) {
        return false;
    }

    const previous = lastTarget;

    lastTarget = target;

    return previous !== null && Math.abs(target - previous) > SEEK_THRESHOLD_MS;
}

/**
 * Navigates the client to `timestamp` and reports whether it did.
 *
 * A `seeked` call renews the per-page budget: it is a deliberate change of
 * target, unlike the unreachable case the budget exists for. The bucket check
 * still stops the same target being tried twice.
 *
 * The URL is rebuilt from `/channels/{guild}/{channel}` rather than from the
 * whole pathname: after one jump the path already ends in a message segment.
 *
 * `replaceState` plus a `popstate` is what the client's own router responds to,
 * so it jumps in place - no reload, and therefore no `pagehide`.
 */
function jumpToTimestamp(timestamp: string, seeked: boolean): boolean {
    const target = new Date(timestamp).getTime();

    if (!Number.isFinite(target)) {
        return false;
    }

    if (seeked) {
        jumpCount = 0;
    } else if (jumpCount >= MAX_JUMPS_PER_PAGE) {
        return false;
    }

    const bucket = Math.floor(target / JUMP_BUCKET_MS);

    // Repeating a bucket would spin: the window is already at that point and
    // nothing older is arriving.
    if (bucket === lastJumpBucket) {
        return false;
    }

    const channelPath = location.pathname.match(/^\/channels\/[^/]+\/\d+/)?.[0];

    if (!channelPath) {
        return false;
    }

    const snowflake = snowflakeForTimestamp(timestamp);

    if (snowflake === null) {
        return false;
    }

    const url = `${channelPath}/${snowflake}`;

    if (location.pathname === url) {
        return false;
    }

    lastJumpBucket = bucket;
    jumpCount += 1;

    history.replaceState(history.state, '', url);
    window.dispatchEvent(
        new PopStateEvent('popstate', { state: history.state }),
    );

    return true;
}

/*
    Important - when scrolling, dispatch a WheelEvent as well. Not doing so usually gets Discord's virtualized list to
    not load succeeding messages
*/
function scrollToTimestamp(timestamp: string): void {
    // Recorded before anything can fail, so a stretch with no scroller on screen
    // cannot later look like the video jumped.
    const seeked = isSeek(new Date(timestamp).getTime());

    const scroller = document.querySelector<HTMLElement>(
        "main div[class*='scroller']",
    );

    if (!scroller) {
        console.warn('Chat scroller not found');

        return;
    }

    const timeElements = Array.from(
        scroller.querySelectorAll<HTMLTimeElement>('time[datetime]'),
    );
    const latestIndex = latestMessageIndexAtOrBefore(
        timeElements.map((element) => element.getAttribute('datetime')),
        timestamp,
    );
    const closestTimeElement =
        latestIndex === null ? undefined : timeElements[latestIndex];

    // A seek moves the target clear of the loaded window in either direction,
    // so landing on it beats paging through everything in between.
    if (seeked && jumpToTimestamp(timestamp, true)) {
        return;
    }

    if (!closestTimeElement) {
        // Nothing old enough has rendered yet. One jump is worth any number of
        // viewport steps, so try landing on the target before walking to it.
        // After a successful jump the target is inside the loaded window, so
        // the next update takes the positioning path instead of jumping again.
        if (jumpToTimestamp(timestamp, false)) {
            return;
        }

        // Otherwise nudge the list a full viewport so Discord renders the
        // messages before this point; the next update scrolls again.
        scroller.dispatchEvent(
            new WheelEvent('wheel', {
                bubbles: true,
                cancelable: true,
                composed: true,
                deltaY: -scroller.clientHeight,
                deltaMode: WheelEvent.DOM_DELTA_PIXEL,
            }),
        );

        scroller.scrollBy({
            behavior: 'instant',
            top: -scroller.clientHeight,
        });

        return;
    }

    const currentChatElement = closestTimeElement.closest('li');

    if (!currentChatElement) {
        return;
    }

    // Brings the message's bottom edge to the scroller's bottom edge. Both are
    // measured in viewport coordinates, so the channel header above the scroller
    // needs no hardcoded height. The list is virtualized, so this only has to
    // land the message on screen; the wheel event is what makes Discord render
    // the messages around it.
    const scrollerBottom =
        scroller.getBoundingClientRect().top + scroller.clientHeight;
    const scrollDelta =
        currentChatElement.getBoundingClientRect().top +
        currentChatElement.clientHeight -
        scrollerBottom +
        MESSAGE_BOTTOM_MARGIN_PX;

    scroller.dispatchEvent(
        new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            composed: true,
            deltaY: scrollDelta,
            deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        }),
    );

    scroller.scrollBy({ behavior: 'instant', top: scrollDelta });
}

function run(): void {
    let lastReport: string | null = null;

    function report(): void {
        const identity = deriveIdentity(location.href, document.title);
        const status: TabStatus = identity.channelName ? 'active' : 'invalid';
        const tabReport: DiscordTabReport = {
            url: location.href,
            status,
            error: null,
            ...identity,
        };
        const serialized = JSON.stringify(tabReport);

        // Unread badges mutate the title constantly; only report real changes.
        if (serialized === lastReport) {
            return;
        }

        lastReport = serialized;

        void postContentMessage({
            type: 'update_discord_tab',
            report: tabReport,
        });
    }

    report();

    chrome.runtime.onMessage.addListener((request) => {
        if (!isDiscordContentMessage(request)) {
            return false;
        }

        scrollToTimestamp(request.timestamp);

        return false;
    });

    new MutationObserver(report).observe(document.head, {
        childList: true,
        subtree: true,
        characterData: true,
    });

    // Discord is a single-page app, so the URL can change without the title
    // changing and without a navigation event.
    document.addEventListener('visibilitychange', report);

    window.addEventListener('pagehide', () => {
        void postContentMessage({ type: 'unregister_tab' });
    });

    window.addEventListener('pageshow', (event) => {
        if (event.persisted) {
            lastReport = null;
            report();
        }
    });
}

run();
