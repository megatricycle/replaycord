/**
 * Shared harness for the browser-level end-to-end tests.
 *
 * Goal: keep these tests as close to real usage as possible. Every test starts
 * a real Chromium with the built extension loaded, serves real fixture pages at
 * the real YouTube/Discord URLs, and drives the extension through the same
 * public surfaces a user touches. In particular, the popup is opened with
 * `chrome.action.openPopup()` — the same entry point as clicking the toolbar
 * icon — instead of navigating directly to `popup/index.html`.
 *
 * Chrome does not expose its native action popup to Playwright as a normal
 * page, so a small test-only popup wrapper
 * (see `tests/fixtures/popup_test_harness.*`) embeds the real popup in an
 * iframe and forwards locator-style operations to that real popup DOM.
 * Everything the tests click, read, or fill is still the production popup UI;
 * the wrapper only bridges the parts Playwright cannot reach.
 */
import {
    cpSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
    chromium,
    type BrowserContext,
    type Page,
    type Worker,
} from 'playwright';
import { expect } from 'vitest';
import { latestMessageIndexAtOrBefore } from '../../src/shared/chatTimeline';
import type {
    ManualSyncInformation,
    PlaybackTimestampResponse,
    PopupRequest,
} from '../../src/types';

type ExtensionChromeApi = {
    tabs: {
        query(queryInfo: {
            url: string;
        }): Promise<Array<{ id?: number; url?: string }>>;
    };
    runtime: {
        getURL(path: string): string;
        sendMessage<T>(message: unknown): Promise<T>;
    };
    action: {
        openPopup(): Promise<void>;
        getBadgeText(details: { tabId?: number }): Promise<string>;
        getBadgeBackgroundColor(details: { tabId?: number }): Promise<number[]>;
        getBadgeTextColor(details: { tabId?: number }): Promise<number[]>;
    };
    scripting: {
        executeScript(options: {
            target: { tabId: number };
            world: 'ISOLATED';
            func: (durationSeconds: number, selector: string) => void;
            args: [number, string];
        }): Promise<unknown[]>;
    };
};

type PopupLocatorQuery =
    | {
          kind: 'text';
          value?: string;
          pattern?: { source: string; flags: string };
          last?: boolean;
      }
    | {
          kind: 'role';
          role: 'button' | 'spinbutton';
          name?: { source: string; flags: string };
          last?: boolean;
      }
    | { kind: 'selector'; selector: string; last?: boolean };

/**
 * Geometry of a popup element, in popup-viewport coordinates. `scrollHeight`
 * above `clientHeight` means the element can scroll; `top`/`bottom` let a test
 * see whether an element moves while something else scrolls.
 */
export type PopupElementMeasurement = {
    scrollHeight: number;
    clientHeight: number;
    scrollTop: number;
    top: number;
    bottom: number;
};

type PopupElementSnapshot = {
    text: string;
    /** Includes visually hidden text, unlike `text`. */
    textContent: string;
    value: string | null;
    disabled: boolean;
    className: string;
    /** The `style` attribute, e.g. the applied background image. */
    style: string;
    /** The `title` attribute, e.g. the text a button copies. */
    title: string;
    /** False when the element is not rendered, e.g. under `display: none`. */
    visible: boolean;
};

type PopupBridgeRequest = {
    message: '__e2e_popup_bridge';
    action: 'ready' | 'query' | 'click' | 'fill' | 'measure' | 'scroll';
    query?: PopupLocatorQuery;
    value?: string;
};

type PopupBridgeResponse = {
    ready: boolean;
    elements?: PopupElementSnapshot[];
    changed?: boolean;
    measured?: PopupElementMeasurement | null;
};

type PopupLocator = {
    /**
     * Waits for the matched elements to become visible, or hidden.
     *
     * Visibility, not mere presence: the popup mounts elements and then hides
     * them, so "the selector matches" is not the same answer as "the user can
     * see it".
     */
    waitFor(options?: { state?: 'visible' | 'hidden' }): Promise<void>;
    innerText(): Promise<string>;
    textContent(): Promise<string>;
    isDisabled(): Promise<boolean>;
    className(): Promise<string>;
    style(): Promise<string>;
    title(): Promise<string>;
    count(): Promise<number>;
    click(): Promise<void>;
    fill(value: string): Promise<void>;
    inputValue(): Promise<string>;
    /** Reads the element's rendered size and scroll position. */
    measure(): Promise<PopupElementMeasurement>;
    /** Scrolls the element; omitting the value scrolls to the end. */
    scrollTo(value?: number): Promise<void>;
    last(): PopupLocator;
};

export type PopupPage = {
    getByText(text: string | RegExp): PopupLocator;
    getByRole(
        role: 'button' | 'spinbutton',
        options?: { name?: RegExp },
    ): PopupLocator;
    locator(selector: string): PopupLocator;
    waitForTimeout(timeout: number): Promise<void>;
    ensureOpen(): Promise<void>;
};

export const youtubeFinishedFixture = readFixture(
    'youtube_finished_livestream.html',
);
export const youtubeLatePlayerFixture = readFixture('youtube_late_player.html');
export const youtubePendingMetadataFixture = readFixture(
    'youtube_pending_metadata.html',
);
export const youtubeOngoingFixture = readFixture(
    'youtube_ongoing_livestream.html',
);
export const youtubeRegularVideoFixture = readFixture(
    'youtube_regular_video.html',
);
export const youtubeHomepageFixture = readFixture('youtube_homepage.html');
export const youtubeMalformedFixture = readFixture(
    'youtube_malformed_metadata.html',
);
export const youtubePremiereFixture = readFixture('youtube_premiere.html');
export const spwnStreamingFixture = readFixture('spwn_streaming.html');
export const holodexWatchFixture = readFixture('holodex_watch.html');
export const holodexClipFixture = readFixture('holodex_clip.html');
export const holodexMultiviewFixture = readFixture('holodex_multiview.html');
export const discordFixture = readFixture('discord_channel.html');
export const discordInvalidPageFixture = readFixture(
    'discord_invalid_page.html',
);
export const randomWebpageFixture = readFixture('random_webpage.html');
const popupHarnessHtml = readFixture('popup_test_harness.html');
const popupHarnessScript = readFixture('popup_test_harness.js');

let context: BrowserContext | undefined;
let userDataDir: string | undefined;
let temporaryExtensionDir: string | undefined;
let activeServiceWorker: Worker | undefined;
let bridgePage: Page | undefined;

/** Closes the browser and removes the temporary profile/extension copies. */
export async function cleanupExtensionTest(): Promise<void> {
    activeServiceWorker = undefined;
    bridgePage = undefined;
    await context?.close();
    context = undefined;

    if (userDataDir) {
        rmSync(userDataDir, { recursive: true, force: true });
        userDataDir = undefined;
    }

    if (temporaryExtensionDir) {
        rmSync(temporaryExtensionDir, { recursive: true, force: true });
        temporaryExtensionDir = undefined;
    }
}

/**
 * Launches real Chromium with the built extension installed, mirroring how a
 * user loads the unpacked extension during development. Returns the extension
 * service worker so tests can observe message traffic between the real tabs.
 */
export async function launchExtension(extensionPath?: string): Promise<Worker> {
    const loadedExtensionPath = extensionPath ?? (await createTestExtension());
    const temporaryUserDataDir = mkdtempSync(
        join(tmpdir(), 'youtube-discord-sync-e2e-'),
    );
    userDataDir = temporaryUserDataDir;
    context = await chromium.launchPersistentContext(temporaryUserDataDir, {
        channel: 'chromium',
        headless: false,
        slowMo: Number(process.env.PLAYWRIGHT_SLOWMO ?? 0),
        args: [
            `--disable-extensions-except=${loadedExtensionPath}`,
            `--load-extension=${loadedExtensionPath}`,
            '--no-first-run',
        ],
    });

    let serviceWorker = context.serviceWorkers()[0];

    if (!serviceWorker) {
        serviceWorker = await context.waitForEvent('serviceworker');
    }

    expect(serviceWorker.url()).toMatch(/^chrome-extension:\/\//);
    activeServiceWorker = serviceWorker;

    return serviceWorker;
}

function getActiveServiceWorker(): Worker {
    if (!activeServiceWorker) {
        throw new Error('launchExtension() has not been called yet');
    }

    return activeServiceWorker;
}

/**
 * Opens the extension popup through `chrome.action.openPopup()`, the same
 * entry point Chrome uses when the user clicks the toolbar icon. Returns a
 * `PopupPage` whose locators read and drive the real popup DOM via the test
 * bridge rather than a synthetic page.
 */
export async function openPopup(serviceWorker: Worker): Promise<PopupPage> {
    const popup = createPopupPage(serviceWorker);
    await popup.ensureOpen();
    return popup;
}

/**
 * Opens a real Discord tab and serves the Discord channel fixture at a real
 * `discord.com` channel URL, so the extension's content script and tab-title
 * parsing see exactly what they would in production. The fixture is a template:
 * its `{channelName}` and `{serverName}` title placeholders are filled in here.
 */
export async function createDiscordChannelPage(
    channelName: string,
    channelId: number,
    serverName: string,
): Promise<Page> {
    const page = await getContext().newPage();
    const body = discordFixture
        .replace('{channelName}', () => channelName)
        .replace('{serverName}', () => serverName);
    await page.route('https://discord.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body }),
    );
    await page.goto(`https://discord.com/channels/123/${channelId}`);
    return page;
}

/**
 * Opens a real Discord tab that is not a channel page, so the extension has to
 * ignore it when listing the Discord tabs it can sync with. The URL keeps a
 * non-numeric channel segment on purpose: a numeric one would make the tab a
 * valid channel instead.
 */
export async function createDiscordInvalidPage(): Promise<Page> {
    const page = await getContext().newPage();
    await page.route('https://discord.com/**', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: discordInvalidPageFixture,
        }),
    );
    await page.goto('https://discord.com/channels/123/not-a-channel');
    return page;
}

/**
 * Opens a real YouTube tab and serves a fixture at a real `youtube.com` URL,
 * so the extension's content script parses metadata from the same page shape
 * it encounters in production.
 */
export async function createYouTubePage(
    fixture: string,
    url = 'https://www.youtube.com/watch?v=fixture-video',
): Promise<Page> {
    const page = await getContext().newPage();
    await page.route('https://www.youtube.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fixture }),
    );
    await page.goto(url);
    return page;
}

export type SpwnFixtureDocument = {
    name: string;
    fields: Record<string, Record<string, unknown>>;
};

export type SpwnFixtureDocuments = {
    event: SpwnFixtureDocument;
    /**
     * Either the single video document, or one document per `vid` so a test can
     * simulate a SPWN camera-angle switch.
     */
    video: SpwnFixtureDocument | Record<string, SpwnFixtureDocument>;
};

export const defaultSpwnDocuments: {
    event: SpwnFixtureDocument;
    video: SpwnFixtureDocument;
} = {
    event: {
        name: 'projects/spwn-balus/databases/(default)/documents/events/evt_fixture',
        fields: {
            title: { stringValue: 'Fixture SPWN event' },
            defaultImg: {
                stringValue: 'https://example.test/spwn-thumbnail.jpg',
            },
        },
    },
    video: {
        name: 'projects/spwn-balus/databases/(default)/documents/streaming/evt_fixture/videos/vid_fixture',
        fields: {
            name: { stringValue: 'Main broadcast Footage' },
            startAt: { timestampValue: '2023-12-31T23:59:57.000Z' },
            chatDatetime: { timestampValue: '2023-12-31T23:59:57.000Z' },
            endAt: { timestampValue: '2024-01-01T00:59:57.000Z' },
            duration: { integerValue: '3600' },
            videoGroupRef: {
                referenceValue:
                    'projects/spwn-balus/databases/(default)/documents/streaming/evt_fixture/videoGroups/group_fixture',
            },
            hasVOD: { booleanValue: true },
            isOpen: { booleanValue: true },
        },
    },
};

/**
 * Opens a real SPWN tab and serves a fixture at a real `spwn.jp` URL. The
 * content script reads two public Firestore documents; both are fulfilled here
 * so the test never touches the network.
 */
export async function createSpwnPage(
    fixture: string,
    url = 'https://spwn.jp/events/evt_fixture/streaming?vid=vid_fixture',
    documents: SpwnFixtureDocuments = defaultSpwnDocuments,
): Promise<Page> {
    const page = await getContext().newPage();

    await page.route('https://spwn.jp/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fixture }),
    );
    await page.route('https://www.spwn.jp/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fixture }),
    );
    await page.route('https://firestore.googleapis.com/**', (route) => {
        const { pathname } = new URL(route.request().url());

        if (pathname.includes('/documents/events/')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(documents.event),
            });
        }

        const { video } = documents;
        const vid = pathname.split('/').pop() ?? '';
        const document = 'fields' in video ? video : (video[vid] ?? null);

        if (!document) {
            return route.fulfill({
                status: 403,
                contentType: 'application/json',
                body: JSON.stringify({
                    error: { code: 403, status: 'PERMISSION_DENIED' },
                }),
            });
        }

        return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(document),
        });
    });
    await page.goto(url);
    return page;
}

/**
 * Opens a Holodex tab and serves a fixture at a real `holodex.net` URL.
 *
 * Unlike the other sources, Holodex keeps the start time in a Vue store that only
 * the page's own JS context can reach, so the fixture has to define `#app.__vue__`
 * rather than only rendering the DOM the extension reads.
 */
export async function createHolodexPage(
    fixture: string,
    url = 'https://holodex.net/watch/fixture-video',
): Promise<Page> {
    const page = await getContext().newPage();
    await page.route('https://holodex.net/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: fixture }),
    );
    await page.goto(url);
    return page;
}

/** Opens a non-YouTube/non-Discord page for the popup's fallback mode. */
export async function createRandomWebpagePage(): Promise<Page> {
    const page = await getContext().newPage();
    await page.route('https://example.test/**', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: randomWebpageFixture,
        }),
    );
    await page.goto('https://example.test/random');
    return page;
}

/**
 * Waits until the background registry knows about a page's content script.
 *
 * Content scripts register themselves instead of answering a probe, so the
 * `probe` argument selects which registration to wait for: either source probe
 * (`fetch_info`, `fetch_spwn_info`, `fetch_holodex_info`) for a source tab,
 * `get_tab_information` for a Discord tab.
 */
export async function waitForContentScript(
    serviceWorker: Worker,
    page: Page,
    probe:
        | 'fetch_info'
        | 'fetch_spwn_info'
        | 'fetch_holodex_info'
        | 'get_tab_information',
): Promise<void> {
    const tabId = await getTabId(serviceWorker, page.url());
    const kind = probe === 'get_tab_information' ? 'discord' : 'youtube';

    await expect
        .poll(() => isTabRegistered(serviceWorker, tabId, kind), {
            timeout: 10_000,
        })
        .toBe(true);
}

async function isTabRegistered(
    serviceWorker: Worker,
    tabId: number,
    kind: 'youtube' | 'discord',
): Promise<boolean> {
    const request: PopupRequest =
        kind === 'youtube'
            ? { type: 'get_source_tab_information', tabId }
            : { type: 'get_discord_tab_information', tabId };

    const tab = await sendExtensionRequest(serviceWorker, request);

    return tab !== null && tab !== undefined;
}

/**
 * Sends a message to the background from an extension page.
 *
 * A service worker cannot message itself: `chrome.runtime.sendMessage` never
 * reaches the sender's own `onMessage` listener. The harness therefore needs a
 * real extension context to ask the background about the registry.
 */
async function sendExtensionRequest<T>(
    serviceWorker: Worker,
    request: PopupRequest,
): Promise<T | null> {
    const page = await getExtensionBridgePage(serviceWorker);

    return page.evaluate(async (request) => {
        const extensionChrome = globalThis as typeof globalThis & {
            chrome: ExtensionChromeApi;
        };

        try {
            return (
                (await extensionChrome.chrome.runtime.sendMessage(request)) ??
                null
            );
        } catch {
            return null;
        }
    }, request);
}

async function getExtensionBridgePage(serviceWorker: Worker): Promise<Page> {
    if (bridgePage && !bridgePage.isClosed()) {
        return bridgePage;
    }

    const { host } = new URL(serviceWorker.url());
    bridgePage = await getContext().newPage();
    await bridgePage.goto(
        `chrome-extension://${host}/e2e-registry-bridge.html`,
    );

    return bridgePage;
}

async function readPlaybackTimestamp(
    serviceWorker: Worker,
    tabId: number,
): Promise<string | null> {
    const response = await sendExtensionRequest<PlaybackTimestampResponse>(
        serviceWorker,
        { type: 'get_playback_timestamp', tabId },
    );

    return response?.timestamp ?? null;
}

/**
 * Reads the virtual "now" the background computes for a manual sync, so a test
 * can confirm its clock is actually advancing rather than trusting the popup.
 */
export async function getManualSyncTimestamp(
    serviceWorker: Worker,
    discordPage: Page,
): Promise<string | null> {
    const tabId = await getTabId(serviceWorker, discordPage.url());
    const response = await sendExtensionRequest<ManualSyncInformation>(
        serviceWorker,
        { type: 'get_manual_sync', tabId },
    );

    return response?.currentDateTime ?? null;
}

/**
 * Reads the timestamp the background cached for a source tab, which is the
 * same value the app displays, or `null` while the tab has not reported yet.
 */
export async function readYoutubeTimestamp(
    serviceWorker: Worker,
    youtubePage: Page,
): Promise<string | null> {
    const tabId = await getTabId(serviceWorker, youtubePage.url());

    return readPlaybackTimestamp(serviceWorker, tabId);
}

/**
 * Reads the timestamp the background cached for a source tab, which is the
 * same value the app displays.
 */
export async function getYoutubeTimestamp(
    serviceWorker: Worker,
    youtubePage: Page,
): Promise<string> {
    const timestamp = await readYoutubeTimestamp(serviceWorker, youtubePage);

    if (!timestamp) {
        throw new Error('Source fixture did not produce a timestamp');
    }

    return timestamp;
}

/** Source-agnostic alias for `getYoutubeTimestamp`. */
export const getSourceTimestamp = getYoutubeTimestamp;

/**
 * Moves a Holodex fixture's playback forward by one second.
 *
 * Holodex has no `<video>` the extension can listen to: its players are
 * cross-origin YouTube iframes, and the page publishes `currentTime` itself.
 * So a test advances every position the fixture exposes - the watch view's
 * component, or each multiview cell - the same way the page's own 500ms timer
 * would. Resolves only once the background has cached the new timestamp.
 */
export async function advanceHolodexPlayback(page: Page): Promise<void> {
    const serviceWorker = getActiveServiceWorker();
    const tabId = await getTabId(serviceWorker, page.url());
    const previousTimestamp = await readPlaybackTimestamp(serviceWorker, tabId);

    await page.evaluate(() => {
        const fixture = (
            globalThis as unknown as {
                holodexFixture: {
                    watchView?: { currentTime: number };
                    layoutContent?: Record<string, { currentTime?: unknown }>;
                };
            }
        ).holodexFixture;

        if (fixture.watchView) {
            fixture.watchView.currentTime += 1;
        }

        for (const cell of Object.values(fixture.layoutContent ?? {})) {
            if (typeof cell.currentTime === 'number') {
                cell.currentTime += 1;
            }
        }
    });

    await expect
        .poll(() => readPlaybackTimestamp(serviceWorker, tabId), {
            timeout: 5_000,
        })
        .not.toBe(previousTimestamp);
}

export type ActionBadge = {
    /** The badge glyph; empty when no badge is shown. */
    text: string;
    /** RGBA background of the badge pill. */
    background: number[];
    /** RGBA color of the badge glyph. */
    textColor: number[];
};

/**
 * Reads the toolbar badge Chrome is showing for a tab.
 *
 * The toolbar itself is outside Playwright's page model, so the test asks the
 * service worker which values are stored for the tab - the same state the
 * badge renders from.
 */
export async function getActionBadge(
    serviceWorker: Worker,
    page: Page,
): Promise<ActionBadge> {
    const tabId = await getTabId(serviceWorker, page.url());

    return serviceWorker.evaluate(async (tabId) => {
        const extensionChrome = globalThis as typeof globalThis & {
            chrome: ExtensionChromeApi;
        };
        const [text, background, textColor] = await Promise.all([
            extensionChrome.chrome.action.getBadgeText({ tabId }),
            extensionChrome.chrome.action.getBadgeBackgroundColor({ tabId }),
            extensionChrome.chrome.action.getBadgeTextColor({ tabId }),
        ]);

        return { text, background, textColor };
    }, tabId);
}

/**
 * Advances the fixture video by one second and dispatches a real
 * `timeupdate`, which is the same event the extension listens for during
 * playback. Resolves only once the background has cached the new timestamp, so
 * a following read cannot race the report.
 */
export async function dispatchTimeUpdate(
    page: Page,
    selector = '.video-stream',
): Promise<void> {
    const serviceWorker = getActiveServiceWorker();
    const tabId = await getTabId(serviceWorker, page.url());
    const previousTimestamp = await readPlaybackTimestamp(serviceWorker, tabId);

    await page.locator(selector).evaluate((element) => {
        const video = element as HTMLVideoElement;
        video.currentTime += 1;
        video.dispatchEvent(new Event('timeupdate'));
    });

    await expect
        .poll(() => readPlaybackTimestamp(serviceWorker, tabId), {
            timeout: 5_000,
        })
        .not.toBe(previousTimestamp);
}

/**
 * Gives a source-less fixture video a deterministic duration. The override is
 * injected into the content script's isolated world so the real extension code
 * reads the value — the only test-only seam required to make the premiere
 * timestamp calculation predictable.
 */
export async function setVideoDuration(
    serviceWorker: Worker,
    page: Page,
    durationSeconds: number,
    selector = '.video-stream',
): Promise<void> {
    const tabId = await getTabId(serviceWorker, page.url());
    await serviceWorker.evaluate(
        async ({ tabId, durationSeconds, selector }) => {
            const extensionChrome = globalThis as typeof globalThis & {
                chrome: ExtensionChromeApi;
            };
            await extensionChrome.chrome.scripting.executeScript({
                target: { tabId },
                world: 'ISOLATED',
                func: (duration: number, videoSelector: string) => {
                    const video = document.querySelector(videoSelector);
                    if (!video) {
                        return;
                    }
                    Object.defineProperty(video, 'duration', {
                        configurable: true,
                        value: duration,
                    });
                    // The content script recomputes the trimmed amount when
                    // this fires; a silent override would never be noticed.
                    video.dispatchEvent(new Event('durationchange'));
                },
                args: [durationSeconds, selector],
            });
        },
        { tabId, durationSeconds, selector },
    );
}

/**
 * Determines whether the latest chat message at or before a timestamp
 * intersects the Discord scroller viewport. This mirrors the user-visible
 * result of syncing without inspecting scroll offsets or internal state.
 */
export async function isLatestChatVisible(
    page: Page,
    timestamp: string,
): Promise<boolean> {
    const scroller = page.locator('main div[class*="scroller"]');

    const datetimes = await scroller.evaluate((element) =>
        Array.from(element.querySelectorAll('time[datetime]')).map((time) =>
            time.getAttribute('datetime'),
        ),
    );

    const latestIndex = latestMessageIndexAtOrBefore(datetimes, timestamp);

    if (latestIndex === null) {
        return false;
    }

    return scroller.evaluate(async (element, messageIndex) => {
        const message = element
            .querySelectorAll('time[datetime]')
            [messageIndex]?.closest('li');

        if (!message) {
            return false;
        }

        return new Promise<boolean>((resolve) => {
            const observer = new IntersectionObserver(
                ([entry]) => {
                    observer.disconnect();
                    resolve(entry?.isIntersecting ?? false);
                },
                { root: element },
            );
            observer.observe(message);
        });
    }, latestIndex);
}

/** Polls `isLatestChatVisible` until it reaches the expected state. */
export async function expectLatestChatVisibility(
    page: Page,
    timestamp: string,
    expectedVisible: boolean,
): Promise<void> {
    await expect
        .poll(() => isLatestChatVisible(page, timestamp), {
            timeout: 5_000,
        })
        .toBe(expectedVisible);
}

/** The Discord scroller's offset, which is what following playback changes. */
export async function readScrollerScrollTop(page: Page): Promise<number> {
    return page
        .locator('main div[class*="scroller"]')
        .evaluate((scroller) => Math.round(scroller.scrollTop));
}

/**
 * Asserts the channel is still scrolled where it was, i.e. a sync that was
 * stopped or paused did not move it.
 */
export async function expectScrollerScrollTop(
    page: Page,
    expected: number,
): Promise<void> {
    await expect
        .poll(() => readScrollerScrollTop(page), { timeout: 5_000 })
        .toBe(expected);
}

/**
 * Builds a temporary copy of the built extension for a test run. The only
 * changes to the production output are:
 *
 * - `action.default_popup` is pointed at the test popup wrapper, which embeds
 *   the real popup and exposes the DOM bridge Playwright needs; and
 * - the `scripting` permission is added for `setVideoDuration`.
 *
 * The `omitDiscordContentScript` and `omitYouTubeContentScript` options let
 * tests reproduce a tab whose content script never registered. Everything else
 * in the copy is the untouched `dist` build.
 */
export async function createTestExtension(
    options: {
        omitDiscordContentScript?: boolean;
        omitYouTubeContentScript?: boolean;
    } = {},
): Promise<string> {
    const extensionPath = resolve(process.cwd(), 'dist');
    temporaryExtensionDir = mkdtempSync(
        join(tmpdir(), 'youtube-discord-sync-extension-'),
    );
    const temporaryExtensionPath = join(temporaryExtensionDir, 'extension');
    cpSync(extensionPath, temporaryExtensionPath, { recursive: true });
    writeFileSync(
        join(temporaryExtensionPath, 'e2e-popup.html'),
        popupHarnessHtml,
    );
    writeFileSync(
        join(temporaryExtensionPath, 'e2e-popup.js'),
        popupHarnessScript,
    );
    writeFileSync(
        join(temporaryExtensionPath, 'e2e-registry-bridge.html'),
        [
            '<!doctype html>',
            '<html>',
            '    <head><meta charset="utf-8" /><title>e2e</title></head>',
            '    <body></body>',
            '</html>',
        ].join('\n'),
    );

    const manifestPath = join(temporaryExtensionPath, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        action: { default_popup: string };
        content_scripts: Array<{ js: string[] }>;
        permissions: string[];
    };
    manifest.action.default_popup = 'e2e-popup.html';
    manifest.permissions = [...new Set([...manifest.permissions, 'scripting'])];
    const omittedScripts = [
        options.omitDiscordContentScript ? 'discord/script.js' : null,
        options.omitYouTubeContentScript ? 'youtube/script.js' : null,
    ].filter((script) => script !== null);

    if (omittedScripts.length) {
        manifest.content_scripts = manifest.content_scripts.filter(
            (contentScript) =>
                !contentScript.js.some((script) =>
                    omittedScripts.includes(script),
                ),
        );
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 4));

    return temporaryExtensionPath;
}

async function getTabId(serviceWorker: Worker, url: string): Promise<number> {
    const tabId = await serviceWorker.evaluate(async (url) => {
        const extensionChrome = globalThis as typeof globalThis & {
            chrome: ExtensionChromeApi;
        };
        const tabs = await extensionChrome.chrome.tabs.query({ url });
        return tabs.find((tab) => tab.url === url)?.id;
    }, url);

    if (typeof tabId !== 'number') {
        throw new Error(`Could not find browser tab for ${url}`);
    }

    return tabId;
}

/**
 * Wraps the native action popup in a Playwright-style locator API. Because
 * Chrome keeps the toolbar popup out of Playwright's page model, the wrapper
 * asks the popup harness (running inside the extension) to perform each
 * operation on the real popup DOM. `ensureOpen` reopens the popup through
 * `chrome.action.openPopup()` whenever Chrome has dismissed it, matching the
 * user clicking the toolbar icon again.
 */
function createPopupPage(serviceWorker: Worker): PopupPage {
    async function sendBridgeRequest(
        request: PopupBridgeRequest,
    ): Promise<PopupBridgeResponse | null> {
        return serviceWorker.evaluate(async (request) => {
            const extensionChrome = globalThis as typeof globalThis & {
                chrome: ExtensionChromeApi;
            };
            try {
                return await extensionChrome.chrome.runtime.sendMessage<PopupBridgeResponse>(
                    request,
                );
            } catch {
                return null;
            }
        }, request);
    }

    async function ensureOpen(): Promise<void> {
        const ready = await sendBridgeRequest({
            message: '__e2e_popup_bridge',
            action: 'ready',
        });
        if (ready?.ready) {
            return;
        }

        await serviceWorker.evaluate(async () => {
            const extensionChrome = globalThis as typeof globalThis & {
                chrome: ExtensionChromeApi;
            };
            await extensionChrome.chrome.action.openPopup();
        });
        await expect
            .poll(
                async () => {
                    const response = await sendBridgeRequest({
                        message: '__e2e_popup_bridge',
                        action: 'ready',
                    });
                    return response?.ready ?? false;
                },
                { timeout: 10_000 },
            )
            .toBe(true);
    }

    function createLocator(query: PopupLocatorQuery): PopupLocator {
        async function sendRequest(
            action: PopupBridgeRequest['action'],
            value?: string,
        ): Promise<PopupBridgeResponse | null> {
            await ensureOpen();
            return sendBridgeRequest({
                message: '__e2e_popup_bridge',
                action,
                query,
                value,
            });
        }

        async function getElements(): Promise<PopupElementSnapshot[]> {
            return (await sendRequest('query'))?.elements ?? [];
        }

        return {
            async waitFor(options: { state?: 'visible' | 'hidden' } = {}) {
                const expectsVisible = options.state !== 'hidden';

                await expect
                    .poll(
                        async () =>
                            (await getElements()).some(
                                (element) => element.visible,
                            ),
                        { timeout: 10_000 },
                    )
                    .toBe(expectsVisible);
            },
            async innerText() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.text;
            },
            async textContent() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.textContent;
            },
            async isDisabled() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.disabled;
            },
            async className() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.className;
            },
            async style() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.style;
            },
            async title() {
                const [element] = await getElements();
                if (!element) {
                    throw new Error('Native popup element not found');
                }
                return element.title;
            },
            async count() {
                return (await getElements()).length;
            },
            async click() {
                await expect
                    .poll(
                        async () =>
                            (await sendRequest('click'))?.changed ?? false,
                        {
                            timeout: 10_000,
                        },
                    )
                    .toBe(true);
            },
            async fill(value) {
                const response = await sendRequest('fill', value);
                if (!response?.changed) {
                    throw new Error('Native popup input not found');
                }
            },
            async inputValue() {
                const [element] = await getElements();
                if (element?.value === null || !element) {
                    throw new Error('Native popup input not found');
                }
                return element.value;
            },
            async measure() {
                const measured =
                    (await sendRequest('measure'))?.measured ?? null;
                if (!measured) {
                    throw new Error('Native popup element not found');
                }
                return measured;
            },
            async scrollTo(value) {
                const response = await sendRequest(
                    'scroll',
                    value === undefined ? undefined : String(value),
                );
                if (!response?.changed) {
                    throw new Error('Native popup element not found');
                }
            },
            last() {
                return createLocator({ ...query, last: true });
            },
        };
    }

    return {
        ensureOpen,
        getByText(text) {
            return createLocator(
                typeof text === 'string'
                    ? { kind: 'text', value: text }
                    : {
                          kind: 'text',
                          pattern: { source: text.source, flags: text.flags },
                      },
            );
        },
        getByRole(role, options) {
            return createLocator({
                kind: 'role',
                role,
                ...(options?.name
                    ? {
                          name: {
                              source: options.name.source,
                              flags: options.name.flags,
                          },
                      }
                    : {}),
            });
        },
        locator(selector) {
            return createLocator({ kind: 'selector', selector });
        },
        waitForTimeout(timeout) {
            return new Promise((resolve) => setTimeout(resolve, timeout));
        },
    };
}

function readFixture(fileName: string): string {
    return readFileSync(
        new URL(`../fixtures/${fileName}`, import.meta.url),
        'utf8',
    );
}

function getContext(): BrowserContext {
    if (!context) {
        throw new Error('Extension test browser has not been started');
    }
    return context;
}
