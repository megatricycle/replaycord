import type { Page } from 'playwright';
import { afterEach, expect, test } from 'vitest';
import {
    advanceHolodexPlayback,
    cleanupExtensionTest,
    createDiscordChannelPage,
    createDiscordInvalidPage,
    createHolodexPage,
    createRandomWebpagePage,
    createSpwnPage,
    createTestExtension,
    createYouTubePage,
    defaultSpwnDocuments,
    dispatchTimeUpdate,
    expectLatestChatVisibility,
    expectScrollerScrollTop,
    getActionBadge,
    getManualSyncTimestamp,
    getSourceTimestamp,
    getYoutubeTimestamp,
    holodexClipFixture,
    holodexMultiviewFixture,
    holodexWatchFixture,
    launchExtension,
    openPopup,
    readScrollerScrollTop,
    readYoutubeTimestamp,
    setVideoDuration,
    spwnStreamingFixture,
    waitForContentScript,
    youtubeFinishedFixture,
    youtubeHomepageFixture,
    youtubeLatePlayerFixture,
    youtubeMalformedFixture,
    youtubeOngoingFixture,
    youtubePendingMetadataFixture,
    youtubePremiereFixture,
    youtubeRegularVideoFixture,
} from './extension-test-utils';

afterEach(cleanupExtensionTest);

const CHANNELS = ['#general', '#announcements', '#memes'] as const;
const SERVER_NAME = 'The Example Discord Server';
const VOD_GUIDANCE =
    'To start, go to a YouTube livestream VOD or premiere to start syncing.';
const NO_SOURCE_GUIDANCE =
    'To start, open a YouTube (or other supported sites) livestream VOD.';
const HOLODEX_GUIDANCE =
    'To start, go to a Holodex watch page or multiview for a livestream archive to start syncing.';
const NO_DISCORD_TABS_GUIDANCE =
    'To start, open a channel in a web Discord tab.';

/** The microformat of `youtube_finished_livestream.html`, for injecting late. */
const FINISHED_LIVESTREAM_MICROFORMAT = JSON.stringify({
    '@id': 'https://www.youtube.com/watch?v=fixture-video',
    name: 'Fixture finished livestream',
    author: 'Fixture channel',
    thumbnailUrl: ['https://example.test/thumbnail.jpg'],
    publication: [
        {
            isLiveBroadcast: true,
            startDate: '2024-01-01T00:00:00.000Z',
            endDate: '2024-01-01T01:00:00.000Z',
        },
    ],
});

test('syncs a finished livestream to a Discord channel and shows sync information there', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });

    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    expect(eventTimestamp).toBe('2023-12-31T23:59:58.000Z');

    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });

    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('keeps syncing when a YouTube URL only gains a query parameter', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();
    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    // YouTube rewrites its own query string on the same video; the identity is
    // the video id, so this must not count as a different video.
    await youtubePage.evaluate(() => {
        history.pushState({}, '', '?v=fixture-video&t=30s');
    });

    await expect
        .poll(() => syncButton.textContent(), { timeout: 10_000 })
        .toContain('Syncing');

    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('syncs a SPWN archive to a Discord channel', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const spwnPage = await createSpwnPage(spwnStreamingFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, spwnPage, 'fetch_spwn_info');

    await spwnPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture SPWN event').waitFor({ state: 'visible' });

    // the event banner is used when the per-video thumbnail is empty
    await expect
        .poll(() => popup.locator('[data-sync-card]').style())
        .toContain('https://example.test/spwn-thumbnail.jpg');

    // the offset reads the same as it does on YouTube
    await expect
        .poll(() => popup.getByRole('spinbutton').inputValue())
        .toBe('3');

    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    await dispatchTimeUpdate(spwnPage, '.vjs-tech');
    const eventTimestamp = await getSourceTimestamp(serviceWorker, spwnPage);

    // chatDatetime is 23:59:57 and playback sits at 1s; the chat anchor is 6s
    // before the video clock, so 23:59:57 + 1 - 3 + 6
    expect(eventTimestamp).toBe('2024-01-01T00:00:01.000Z');

    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('keeps syncing when the SPWN camera angle changes', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    // Two angles of the same broadcast: different videos, same video group.
    const angleVideo = (vid: string, name: string) => ({
        name: `projects/spwn-balus/databases/(default)/documents/streaming/evt_fixture/videos/${vid}`,
        fields: {
            ...defaultSpwnDocuments.video.fields,
            name: { stringValue: name },
        },
    });
    const spwnPage = await createSpwnPage(
        spwnStreamingFixture,
        'https://spwn.jp/events/evt_fixture/streaming?vid=vid_main',
        {
            event: defaultSpwnDocuments.event,
            video: {
                vid_main: angleVideo('vid_main', 'Main broadcast Footage'),
                vid_angle: angleVideo('vid_angle', 'holoFocus'),
            },
        },
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, spwnPage, 'fetch_spwn_info');

    await spwnPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture SPWN event').waitFor({ state: 'visible' });
    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();
    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    // switch camera angle the way SPWN does: pushState with a new `vid`
    await spwnPage.evaluate(() => {
        history.pushState({}, '', '?vid=vid_angle');
    });

    // the sync must survive, and the angle must become the active source
    await expect
        .poll(() => syncButton.textContent(), { timeout: 10_000 })
        .toContain('Syncing');

    await dispatchTimeUpdate(spwnPage, '.vjs-tech');
    const eventTimestamp = await getSourceTimestamp(serviceWorker, spwnPage);
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('treats a live SPWN stream as not syncable', async () => {
    const serviceWorker = await launchExtension();
    const spwnPage = await createSpwnPage(
        spwnStreamingFixture,
        'https://spwn.jp/events/evt_fixture/streaming?vid=vid_live',
        {
            event: defaultSpwnDocuments.event,
            video: {
                ...defaultSpwnDocuments.video,
                fields: {
                    ...defaultSpwnDocuments.video.fields,
                    duration: { integerValue: '0' },
                },
            },
        },
    );
    await waitForContentScript(serviceWorker, spwnPage, 'fetch_spwn_info');

    // a live stream has no archive to replay, so the popup shows guidance
    await spwnPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('To start, go to a SPWN archive stream to start syncing.')
        .waitFor({ state: 'visible' });
});

test('syncs a Holodex archive to a Discord channel', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const holodexPage = await createHolodexPage(holodexWatchFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    await holodexPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture Holodex archive')
        .waitFor({ state: 'visible' });

    // the card backdrop is the YouTube thumbnail derived from the video id
    await expect
        .poll(() => popup.locator('[data-sync-card]').style())
        .toContain('https://i.ytimg.com/vi/fixture-video/mqdefault.jpg');

    // the offset reads the same as it does on the other sources
    await expect
        .poll(() => popup.getByRole('spinbutton').inputValue())
        .toBe('3');

    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    await advanceHolodexPlayback(holodexPage);
    const eventTimestamp = await getSourceTimestamp(serviceWorker, holodexPage);

    // the stream started at 00:00:08 and playback sits at 1s, and the default
    // offset of 3s is subtracted from the playback position: 00:00:08 + 1 - 3
    expect(eventTimestamp).toBe('2024-01-01T00:00:06.000Z');

    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('re-anchors when a Holodex watch page switches videos without reloading', async () => {
    const serviceWorker = await launchExtension();
    const holodexPage = await createHolodexPage(holodexWatchFixture);
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    await holodexPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture Holodex archive')
        .waitFor({ state: 'visible' });

    // the page swaps the store's video and its route without a reload
    await holodexPage.evaluate(() => {
        history.pushState({}, '', '/watch/fixture-video-2');

        const fixture = (
            globalThis as unknown as {
                holodexFixture: {
                    video: Record<string, unknown>;
                    watchView: { currentTime: number };
                };
            }
        ).holodexFixture;

        fixture.video['id'] = 'fixture-video-2';
        fixture.video['title'] = 'Fixture Holodex archive two';
        fixture.video['start_actual'] = '2024-01-01T02:00:00.000Z';
        fixture.watchView.currentTime = 30;
    });

    await expect
        .poll(
            () =>
                popup
                    .getByText('Fixture Holodex archive two')
                    .waitFor({ state: 'visible' }),
            { timeout: 10_000 },
        )
        .toBeUndefined();

    // 02:00:00 + 30s of playback - the default 3s offset
    await expect
        .poll(() => getSourceTimestamp(serviceWorker, holodexPage), {
            timeout: 10_000,
        })
        .toBe('2024-01-01T02:00:27.000Z');
});

test('treats a Holodex clip as not syncable', async () => {
    const serviceWorker = await launchExtension();
    const holodexPage = await createHolodexPage(
        holodexClipFixture,
        'https://holodex.net/watch/fixture-clip',
    );
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    await holodexPage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // a clip has no broadcast window, so the popup shows guidance
    await popup.getByText(HOLODEX_GUIDANCE).waitFor({ state: 'visible' });
});

test('treats a scheduled or ongoing Holodex stream as not syncable', async () => {
    const serviceWorker = await launchExtension();
    const holodexPage = await createHolodexPage(holodexWatchFixture);
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    await holodexPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture Holodex archive')
        .waitFor({ state: 'visible' });

    // the archive becomes an ongoing stream: it keeps its start time, but has
    // no complete archive to sync to
    await holodexPage.evaluate(() => {
        const fixture = (
            globalThis as unknown as {
                holodexFixture: { video: Record<string, unknown> };
            }
        ).holodexFixture;

        fixture.video['status'] = 'live';
        fixture.video['end_actual'] = null;
    });

    await popup.getByText(HOLODEX_GUIDANCE).waitFor({ state: 'visible' });
    await expect
        .poll(() => readYoutubeTimestamp(serviceWorker, holodexPage), {
            timeout: 5_000,
        })
        .toBeNull();

    // and again while it has only been scheduled, even with a time to anchor on
    await holodexPage.evaluate(() => {
        const fixture = (
            globalThis as unknown as {
                holodexFixture: { video: Record<string, unknown> };
            }
        ).holodexFixture;

        fixture.video['status'] = 'upcoming';
        fixture.video['start_actual'] = null;
        fixture.video['available_at'] = '2027-01-01T00:00:00.000Z';
    });

    await expect
        .poll(() => readYoutubeTimestamp(serviceWorker, holodexPage), {
            timeout: 5_000,
        })
        .toBeNull();
    await popup.getByText(HOLODEX_GUIDANCE).waitFor({ state: 'visible' });
});

test('follows the unmuted cell in a Holodex multiview and keeps syncing when it changes', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const holodexPage = await createHolodexPage(
        holodexMultiviewFixture,
        'https://holodex.net/multiview/fixture-layout',
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    await holodexPage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // the unmuted cell is the one the user is listening to
    await popup
        .getByText('Fixture multiview listened')
        .waitFor({ state: 'visible' });

    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();
    await expect
        .poll(() => syncButton.textContent(), { timeout: 5_000 })
        .toContain('Syncing');

    await advanceHolodexPlayback(holodexPage);
    const firstTimestamp = await getSourceTimestamp(serviceWorker, holodexPage);

    // 00:00:20 + 6.25s of playback - the default 3s offset
    expect(firstTimestamp).toBe('2024-01-01T00:00:23.250Z');
    await expectLatestChatVisibility(discordPage, firstTimestamp, true);

    // the other cell is unmuted, the way the page does when it is focused
    await holodexPage.evaluate(() => {
        const cells = (
            globalThis as unknown as {
                holodexFixture: {
                    layoutContent: Record<string, { muted?: boolean }>;
                };
            }
        ).holodexFixture.layoutContent;

        const quiet = cells['cell_quiet'];
        const listened = cells['cell_listened'];

        if (quiet) {
            quiet.muted = false;
        }

        if (listened) {
            listened.muted = true;
        }
    });

    // the sync survives the cell change and re-anchors on the other stream
    await expect
        .poll(() => syncButton.textContent(), { timeout: 10_000 })
        .toContain('Syncing');
    await expect
        .poll(() => getSourceTimestamp(serviceWorker, holodexPage), {
            timeout: 10_000,
        })
        .toBe('2024-01-01T00:00:08.500Z');
});

test('syncs two of three Discord channels and scrolls only those channels', async () => {
    const serviceWorker = await launchExtension();
    const discordPages = await Promise.all([
        createDiscordChannelPage(CHANNELS[0], 456, SERVER_NAME),
        createDiscordChannelPage(CHANNELS[1], 457, SERVER_NAME),
        createDiscordChannelPage(CHANNELS[2], 458, SERVER_NAME),
    ]);
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await Promise.all(
        discordPages.map((page) =>
            waitForContentScript(serviceWorker, page, 'get_tab_information'),
        ),
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor();
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[1], 'i') })
        .click();

    // both channels must be marked, so the check below is about which channel
    // the scroll landed in rather than whether syncing started at all
    await expect
        .poll(() =>
            popup
                .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
                .textContent(),
        )
        .toContain('Syncing');
    await expect
        .poll(() =>
            popup
                .getByRole('button', { name: new RegExp(CHANNELS[1], 'i') })
                .textContent(),
        )
        .toContain('Syncing');

    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    // only the selected channels should show the matching chat
    await expectLatestChatVisibility(discordPages[0], eventTimestamp, true);
    await expectLatestChatVisibility(discordPages[1], eventTimestamp, true);
    await expectLatestChatVisibility(discordPages[2], eventTimestamp, false);
});

test('blocks a second source from taking over a syncing Discord tab', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    // distinct URLs: a tab is looked up by its exact URL
    const firstSource = await createYouTubePage(
        youtubeFinishedFixture,
        'https://www.youtube.com/watch?v=fixture-first',
    );
    // a different title, so the Discord popup shows who really owns the tab
    const secondSource = await createYouTubePage(
        youtubePremiereFixture,
        'https://www.youtube.com/watch?v=fixture-second',
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, firstSource, 'fetch_info');
    await waitForContentScript(serviceWorker, secondSource, 'fetch_info');

    // the first source claims the Discord channel
    await firstSource.bringToFront();
    const firstPopup = await openPopup(serviceWorker);
    await firstPopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    const firstRow = firstPopup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await firstRow.click();

    // the owned row stays interactive and uses the sync glyph
    await expect.poll(() => firstRow.textContent()).toContain('Syncing');
    await expect.poll(() => firstRow.isDisabled()).toBe(false);
    const currentLabel = firstPopup.locator('[data-syncing="current"]');
    await expect.poll(() => currentLabel.count()).toBe(1);
    await expect
        .poll(() => currentLabel.textContent())
        .toContain('Syncing with this tab');
    // read before switching tabs: the popup re-binds to the active tab
    const currentLabelClassName = await currentLabel.className();
    expect(currentLabelClassName).toContain('text-syncing');
    const currentIcon = firstPopup.locator('[data-syncing="current"] svg');
    await expect.poll(() => currentIcon.count()).toBe(1);
    expect(await currentIcon.className()).toContain('animate-spin-slow');

    // the second source sees the channel as taken over by another tab
    await secondSource.bringToFront();
    const secondPopup = await openPopup(serviceWorker);
    await secondPopup
        .getByText('Fixture premiere')
        .waitFor({ state: 'visible' });
    const blockedRow = secondPopup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await expect.poll(() => blockedRow.isDisabled()).toBe(true);
    await expect.poll(() => blockedRow.textContent()).toContain('Syncing');

    // the same glyph, held still: the row's disabled styling dims it
    const otherLabel = secondPopup.locator('[data-syncing="other"]');
    await expect.poll(() => otherLabel.count()).toBe(1);
    await expect
        .poll(() => otherLabel.textContent())
        .toContain('Syncing in another tab');
    // no color of its own: it inherits the label color and fades with the row
    const otherLabelClassName = await otherLabel.className();
    expect(otherLabelClassName).not.toContain('text-syncing');
    expect(otherLabelClassName).not.toBe(currentLabelClassName);
    expect(await blockedRow.className()).toContain('aria-disabled:opacity-50');
    const otherIcon = secondPopup.locator('[data-syncing="other"] svg');
    await expect.poll(() => otherIcon.count()).toBe(1);
    expect(await otherIcon.className()).not.toContain('animate-spin-slow');

    // clicking the blocked row must not take the channel over
    await blockedRow.click();
    await expect.poll(() => blockedRow.isDisabled()).toBe(true);

    // the first source still drives the channel
    await dispatchTimeUpdate(firstSource);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        firstSource,
    );
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);

    // the channel still reports the first source, not the second
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    await expect
        .poll(() => discordPopup.getByText('Fixture premiere').count())
        .toBe(0);
});

test('unsyncs a Discord channel and returns its popup to the sync selector', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
    const scrolledTo = await readScrollerScrollTop(discordPage);

    // unsync the general channel
    await syncButton.click();

    // the channel should no longer show an active sync
    await expect.poll(() => syncButton.textContent()).not.toContain('Syncing');

    await dispatchTimeUpdate(youtubePage);

    // the unsynced channel must not follow playback
    await expectScrollerScrollTop(discordPage, scrolledTo);

    // open the discord popup after unsyncing
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);

    // the popup returns to the source list, not the sync view
    await discordPopup.getByText('Sync with').waitFor({ state: 'visible' });
    await expect
        .poll(() =>
            discordPopup.getByRole('button', { name: /Stop syncing/i }).count(),
        )
        .toBe(0);
});

test('stops an ongoing sync from the Discord popup', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing from the source popup
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    // the Discord channel follows the playback
    await dispatchTimeUpdate(youtubePage);
    const firstTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );
    await expectLatestChatVisibility(discordPage, firstTimestamp, true);
    const scrolledTo = await readScrollerScrollTop(discordPage);

    // the Discord popup offers to stop the sync
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });

    // the channel being synced is shown read-only, not as a clickable row
    await discordPopup.getByText(CHANNELS[0]).waitFor({ state: 'visible' });
    expect(
        await discordPopup
            .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
            .count(),
    ).toBe(0);

    await discordPopup.getByRole('button', { name: /Stop syncing/i }).click();

    // stopping it returns the popup to the source list, not the sync view
    await discordPopup.getByText('Sync with').waitFor({ state: 'visible' });
    await expect
        .poll(() =>
            discordPopup.getByRole('button', { name: /Stop syncing/i }).count(),
        )
        .toBe(0);

    // playback advancing must no longer move the channel
    await dispatchTimeUpdate(youtubePage);
    await expectScrollerScrollTop(discordPage, scrolledTo);
});

test('unsyncs only one of two Discord channels', async () => {
    const serviceWorker = await launchExtension();
    const discordPages = await Promise.all([
        createDiscordChannelPage(CHANNELS[0], 456, SERVER_NAME),
        createDiscordChannelPage(CHANNELS[1], 457, SERVER_NAME),
    ]);
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await Promise.all(
        discordPages.map((page) =>
            waitForContentScript(serviceWorker, page, 'get_tab_information'),
        ),
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing with the general and announcements channels
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    const generalButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    const announcementsButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[1], 'i'),
    });
    await generalButton.click();
    await announcementsButton.click();

    // send the first playback update
    await dispatchTimeUpdate(youtubePage);
    const firstEventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    // both channels should show the matching chat
    await expectLatestChatVisibility(
        discordPages[0],
        firstEventTimestamp,
        true,
    );
    await expectLatestChatVisibility(
        discordPages[1],
        firstEventTimestamp,
        true,
    );
    const unsyncedScrolledTo = await readScrollerScrollTop(discordPages[0]);

    // unsync the general channel while leaving announcements active
    await generalButton.click();

    // only announcements should remain marked as syncing
    await expect
        .poll(() => generalButton.textContent())
        .not.toContain('Syncing');
    await expect
        .poll(() => announcementsButton.textContent())
        .toContain('Syncing');

    // send another playback update
    await dispatchTimeUpdate(youtubePage);
    const secondEventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    // announcements follow playback while the unsynced channel stays put
    await expectScrollerScrollTop(discordPages[0], unsyncedScrolledTo);
    await expectLatestChatVisibility(
        discordPages[1],
        secondEventTimestamp,
        true,
    );
});

test('pausing stops further Discord scrolling', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing with the general channel
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    const syncButton = popup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await syncButton.click();

    // advance playback once while syncing
    await dispatchTimeUpdate(youtubePage);
    let eventTimestamp = await getYoutubeTimestamp(serviceWorker, youtubePage);

    // confirm the matching chat is visible
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
    const scrolledTo = await readScrollerScrollTop(discordPage);

    // the syncing indicator spins while playback is following
    const syncIcon = popup.locator('[data-syncing="current"] svg');
    await expect
        .poll(() => syncIcon.className())
        .toContain('animate-spin-slow');

    // pause playback and send an update
    await popup.locator('button[aria-label="Pause syncing"]').click();
    await popup.waitForTimeout(100);

    // pausing freezes the indicator
    await expect
        .poll(() => syncIcon.className())
        .not.toContain('animate-spin-slow');

    await dispatchTimeUpdate(youtubePage);

    // the chat must not advance while paused
    await expectScrollerScrollTop(discordPage, scrolledTo);

    // resume playback and send another update
    await popup.locator('button[aria-label="Resume syncing"]').click();
    await popup.waitForTimeout(100);

    // resuming starts the indicator again
    await expect
        .poll(() => syncIcon.className())
        .toContain('animate-spin-slow');
    await popup.waitForTimeout(100);
    await dispatchTimeUpdate(youtubePage);
    eventTimestamp = await getYoutubeTimestamp(serviceWorker, youtubePage);

    // confirm the timestamp advanced and the next chat is visible
    expect(eventTimestamp).toBe('2024-01-01T00:00:00.000Z');
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('navigating in place away from the video stops its Discord sync', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing the Discord channel
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor({
        state: 'visible',
    });
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();

    // confirm the channel has started syncing
    await expect
        .poll(() =>
            popup
                .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
                .textContent(),
        )
        .toContain('Syncing');

    // leave the video the way YouTube does: in place, without a page load.
    // Detaching the player's `src` on its own must not be enough to end the
    // sync, because the player does that while it switches streams.
    await youtubePage.evaluate(() => {
        history.pushState({}, '', '/');
        document.querySelector('#microformat')?.replaceChildren();
    });

    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);

    // with no valid source left, the popup explains what to open
    await discordPopup.getByText(NO_SOURCE_GUIDANCE).waitFor({
        state: 'visible',
    });
    expect(await discordPopup.getByText('Sync with').count()).toBe(0);
});

test('closing the YouTube source tab stops its Discord sync', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing the Discord channel
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor({
        state: 'visible',
    });
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();

    // confirm the channel has started syncing
    await expect
        .poll(() =>
            popup
                .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
                .textContent(),
        )
        .toContain('Syncing');

    // close the YouTube source and reopen the Discord popup
    await youtubePage.close();
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);

    // with the only source closed, the popup explains what to open
    await discordPopup.getByText(NO_SOURCE_GUIDANCE).waitFor({
        state: 'visible',
    });
    expect(await discordPopup.getByText('Sync with').count()).toBe(0);
});

test('navigating the YouTube source tab stops its Discord sync', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start syncing the Discord channel
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();

    // confirm the channel has started syncing
    await expect
        .poll(() =>
            popup
                .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
                .textContent(),
        )
        .toContain('Syncing');

    // navigate the source tab and reopen the Discord popup
    await youtubePage.goto(
        'https://www.youtube.com/watch?v=next-fixture-video',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);

    // the previous sync has ended and the popup is back on the source list
    await discordPopup.getByText('Sync with').waitFor({ state: 'visible' });
    await expect
        .poll(() =>
            discordPopup.getByRole('button', { name: /Stop syncing/i }).count(),
        )
        .toBe(0);
});

test('changing the offset updates the displayed timestamp in both popups', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // change the offset in the YouTube popup
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor();
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();
    const timestampDisplay = popup.locator('div.text-xs').last();
    const originalTimestamp = await timestampDisplay.innerText();

    const offsetInput = popup.getByRole('spinbutton');
    await offsetInput.fill('5');

    // verify the new offset and timestamp in YouTube
    await expect.poll(() => offsetInput.inputValue()).toBe('5');
    await expect
        .poll(() => timestampDisplay.innerText())
        .not.toBe(originalTimestamp);

    // open the Discord popup to check its sync details
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);

    // verify Discord displays the updated offset and timestamp
    await discordPopup.getByText('Offset:').waitFor({ state: 'visible' });
    await expect
        .poll(() => discordPopup.getByRole('spinbutton').inputValue())
        .toBe('5');
    await expect
        .poll(() => discordPopup.locator('div.text-xs').last().innerText())
        .not.toBe(originalTimestamp);
});

test('keeps a tuned offset after the source tab reloads', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // tune the offset in the source popup
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor();
    const offsetInput = popup.getByRole('spinbutton');
    await offsetInput.fill('5');
    await expect.poll(() => offsetInput.inputValue()).toBe('5');

    // reloading restarts the content script from its source's default offset
    await youtubePage.reload();
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // The tuned offset has to reach the content script, not just the popup: a
    // reloaded video is at 0, so the timestamp is start - 5s. The default
    // offset would report start - 3s.
    await expect
        .poll(() => readYoutubeTimestamp(serviceWorker, youtubePage))
        .toBe('2023-12-31T23:59:55.000Z');

    const reloadedPopup = await openPopup(serviceWorker);
    await reloadedPopup.getByText('Fixture finished livestream').waitFor();
    await expect
        .poll(() => reloadedPopup.getByRole('spinbutton').inputValue())
        .toBe('5');
});

test('computes a premiere timestamp from its duration', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubePremiereFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');
    await setVideoDuration(serviceWorker, youtubePage, 1800);

    // start syncing the premiere to Discord
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture premiere').waitFor({ state: 'visible' });
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();

    // dispatch one second of playback
    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );

    // verify the premiere timestamp and matching chat visibility
    expect(eventTimestamp).toBe('2024-01-01T00:29:58.000Z');
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);

    // A premiere's window starts at its scheduled time, so the shorter video
    // is not a cut and must not raise the desync warning.
    expect(await popup.getByText(/Missing /).count()).toBe(0);
});

test('warns that a cut VOD will desync in both popups', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // The fixture's broadcast window is one hour; a 50-minute video leaves
    // 10 minutes on the cutting-room floor.
    await setVideoDuration(serviceWorker, youtubePage, 3000);

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText('Fixture finished livestream').waitFor({
        state: 'visible',
    });
    await popup.getByText(/Missing 10m/).waitFor({ state: 'visible' });

    // the same warning must show in the Discord popup once it follows the tab
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();

    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    await discordPopup.getByText(/Missing 10m/).waitFor({ state: 'visible' });
});

test('shows no Discord tabs when none are open', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');
    // open the YouTube popup with no Discord tabs
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // show the empty Discord-tab state
    await popup.getByText(NO_DISCORD_TABS_GUIDANCE).waitFor({
        state: 'visible',
    });
});

test('ignores Discord tabs that are not on a channel page', async () => {
    const serviceWorker = await launchExtension();
    const invalidPage = await createDiscordInvalidPage();
    const invalidTitle = await invalidPage.title();
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // open the YouTube popup with only an invalid Discord tab
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // ignore the invalid tab and show the empty state
    expect(invalidTitle).toBe('Discord | Not a channel');
    await popup.getByText(NO_DISCORD_TABS_GUIDANCE).waitFor({
        state: 'visible',
    });
});

test('an ongoing livestream shows the VOD guidance', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeOngoingFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // open the popup on the ongoing livestream
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // direct the user to a finished livestream VOD
    await popup.getByText(VOD_GUIDANCE).waitFor({ state: 'visible' });
});

test('a regular uploaded video shows the VOD guidance', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeRegularVideoFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // open the popup on the regular video
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // a regular video has no broadcast window, so it settles on the guidance
    // page instead of waiting forever for metadata that will never arrive
    await popup.getByText(VOD_GUIDANCE).waitFor({ state: 'visible' });
    expect(await popup.locator('[role="status"]').count()).toBe(0);
});

test('a YouTube homepage shows the VOD guidance', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(
        youtubeHomepageFixture,
        'https://www.youtube.com/',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // open the popup on the YouTube homepage
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // direct the user to a finished livestream VOD
    await popup.getByText(VOD_GUIDANCE).waitFor({ state: 'visible' });
});

test('a watch page whose player appears late still registers', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeLatePlayerFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // open the popup before the player element exists
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // the VOD is usable from its metadata alone, so no guidance is shown
    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    expect(await popup.getByText(VOD_GUIDANCE).count()).toBe(0);

    // the player appears long after the old bootstrap window would have expired
    await youtubePage.waitForTimeout(2500);
    await youtubePage.evaluate(() => {
        const video = document.createElement('video');
        video.className = 'video-stream';
        document.body.append(video);
    });

    // give the debounced inspection time to attach to the new player
    await youtubePage.waitForTimeout(500);

    // the late player is picked up and starts reporting playback
    await dispatchTimeUpdate(youtubePage);
    expect(await getYoutubeTimestamp(serviceWorker, youtubePage)).toBe(
        '2023-12-31T23:59:58.000Z',
    );
});

test('a watch page whose metadata appears late still registers', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubePendingMetadataFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // a watch page that has not rendered its metadata waits on the loading page
    await popup.locator('[role="status"]').waitFor({ state: 'visible' });

    // YouTube swaps the microformat in once the watch data is available
    await youtubePage.evaluate((microformat) => {
        const script = document.createElement('script');
        script.type = 'application/ld+json';
        script.textContent = microformat;
        document.querySelector('#microformat')?.append(script);
    }, FINISHED_LIVESTREAM_MICROFORMAT);

    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
});

test('navigating in place from the homepage to a livestream registers', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(
        youtubeHomepageFixture,
        'https://www.youtube.com/',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText(VOD_GUIDANCE).waitFor({ state: 'visible' });

    // YouTube navigates with `pushState`, so the content script never reloads
    await youtubePage.evaluate((microformat) => {
        history.pushState({}, '', '/watch?v=fixture-video');
        const script = document.createElement('script');
        script.type = 'application/ld+json';
        script.textContent = microformat;
        document.querySelector('#microformat')?.append(script);
    }, FINISHED_LIVESTREAM_MICROFORMAT);

    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
});

test('a transient player source reset keeps the VOD registered', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });

    // YouTube detaches the media source while it switches streams
    await youtubePage.locator('.video-stream').evaluate((element) => {
        element.setAttribute('src', 'blob:fixture');
        element.removeAttribute('src');
    });
    await popup.waitForTimeout(1000);

    expect(await popup.getByText('Fixture finished livestream').count()).toBe(
        1,
    );
    expect(await popup.getByText(VOD_GUIDANCE).count()).toBe(0);
});

test('opening the popup on Discord with no source tabs shows guidance', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );

    // open the popup on a Discord channel with no source tabs open
    await discordPage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // explain what to open instead of showing an empty list
    await popup.getByText(NO_SOURCE_GUIDANCE).waitFor({ state: 'visible' });
    expect(await popup.getByText('Sync with').count()).toBe(0);
});

test('lists open source tabs and starts syncing when one is chosen', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    const spwnPage = await createSpwnPage(spwnStreamingFixture);
    const holodexPage = await createHolodexPage(holodexWatchFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');
    await waitForContentScript(serviceWorker, spwnPage, 'fetch_spwn_info');
    await waitForContentScript(
        serviceWorker,
        holodexPage,
        'fetch_holodex_info',
    );

    // open the Discord popup with a YouTube, a SPWN and a Holodex source open
    await discordPage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // all three sources appear in the single list
    await popup.getByText('Sync with').waitFor({ state: 'visible' });
    await popup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    await popup.getByText('Fixture SPWN event').waitFor({ state: 'visible' });
    await popup
        .getByText('Fixture Holodex archive')
        .waitFor({ state: 'visible' });

    // choosing the YouTube source starts a sync and switches to the sync view
    await popup
        .getByRole('button', { name: /Fixture finished livestream/i })
        .click();
    await popup
        .getByRole('button', { name: /Stop syncing/i })
        .waitFor({ state: 'visible' });

    // the Discord tab follows the chosen source's playback
    await dispatchTimeUpdate(youtubePage);
    const eventTimestamp = await getYoutubeTimestamp(
        serviceWorker,
        youtubePage,
    );
    await expectLatestChatVisibility(discordPage, eventTimestamp, true);
});

test('the sync selector scrolls a long list under a fixed title bar', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );

    // more source tabs than the popup can show at once
    const sourceTabCount = 10;

    for (let index = 0; index < sourceTabCount; index += 1) {
        const youtubePage = await createYouTubePage(
            youtubeFinishedFixture,
            `https://www.youtube.com/watch?v=fixture-video-${index}`,
        );
        await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');
    }

    // open the Discord popup, which lists every source tab
    await discordPage.bringToFront();
    const popup = await openPopup(serviceWorker);

    await popup.getByText('Sync with').waitFor({ state: 'visible' });
    const rows = popup.getByRole('button', {
        name: /Fixture finished livestream/i,
    });
    await expect
        .poll(() => rows.count(), { timeout: 10_000 })
        .toBe(sourceTabCount);

    const titleBar = popup.locator('div.bg-titlebar');
    const scroller = popup.locator('[data-scroll-container]');

    const titleBarBefore = await titleBar.measure();
    const before = await scroller.measure();

    // the list is taller than the popup, so it scrolls instead of being clipped
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    expect(before.scrollTop).toBe(0);

    // the title bar is not the thing that overflows
    expect(titleBarBefore.scrollHeight).toBe(titleBarBefore.clientHeight);

    // the last row starts below the visible area
    const lastRow = rows.last();
    const lastRowBefore = await lastRow.measure();
    expect(lastRowBefore.bottom).toBeGreaterThan(before.bottom);

    await scroller.scrollTo();

    const after = await scroller.measure();
    const titleBarAfter = await titleBar.measure();

    // only the list area scrolled
    expect(after.scrollTop).toBeGreaterThan(0);

    // the title bar stayed at the top, above the scrolling area
    expect(titleBarAfter.top).toBeCloseTo(titleBarBefore.top, 1);
    expect(titleBarAfter.top).toBeGreaterThanOrEqual(0);
    expect(titleBarAfter.bottom).toBeLessThanOrEqual(after.top + 1);

    // and the rest of the list is now reachable
    const lastRowAfter = await lastRow.measure();
    expect(lastRowAfter.bottom).toBeLessThanOrEqual(after.bottom + 1);
});

test('opening the popup on another website shows Welcome', async () => {
    const serviceWorker = await launchExtension();
    const page = await createRandomWebpagePage();
    await page.getByText('This is a random webpage').waitFor({
        state: 'visible',
    });

    // open the popup on an unrelated website
    await page.bringToFront();

    const popup = await openPopup(serviceWorker);

    // show the welcome message
    await popup.getByText(/Welcome!/).waitFor({ state: 'visible' });
});

test('shows the loading page until the YouTube content script registers', async () => {
    const extensionPath = await createTestExtension({
        omitYouTubeContentScript: true,
    });
    const serviceWorker = await launchExtension(extensionPath);
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);

    // the tab is a YouTube watch page, but nothing has registered for it yet
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);

    // so the popup waits instead of claiming the tab is broken
    await popup.locator('[role="status"]').waitFor({ state: 'visible' });
    expect(
        await popup
            .getByText('Something went wrong. Please refresh the page.')
            .count(),
    ).toBe(0);

    // the failure is still reported once the retries are exhausted
    await popup
        .getByText('Something went wrong. Please refresh the page.')
        .waitFor({ state: 'visible' });
});

test('shows an error when fetching YouTube information fails', async () => {
    const serviceWorker = await launchExtension();
    const youtubePage = await createYouTubePage(youtubeMalformedFixture);

    // open the popup with malformed YouTube metadata
    await youtubePage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // show the information-fetch error
    await popup
        .getByText('Something went wrong. Please refresh the page.')
        .waitFor({ state: 'visible' });
});

test('shows an error when fetching Discord tab information fails', async () => {
    const extensionPath = await createTestExtension({
        omitDiscordContentScript: true,
    });
    const serviceWorker = await launchExtension(extensionPath);
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );

    // open the popup without a Discord content-script listener
    await discordPage.bringToFront();

    const popup = await openPopup(serviceWorker);

    // show the information-fetch error
    await popup
        .getByText('Something went wrong. Please refresh the page.')
        .waitFor({ state: 'visible' });
});

test('starts, plays, pauses and stops a manual sync from a Discord tab', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );

    // with no source tabs, the empty state still offers a manual clock
    await discordPage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup.getByText(NO_SOURCE_GUIDANCE).waitFor({ state: 'visible' });
    await popup.getByRole('button', { name: /or sync manually/i }).click();

    // the manual page shows the channel and a prefilled clock
    await popup.locator('#manual-sync-datetime').waitFor({ state: 'visible' });
    await popup.getByText(CHANNELS[0]).waitFor({ state: 'visible' });
    const input = popup.locator('#manual-sync-datetime');
    await expect
        .poll(() => input.inputValue(), { timeout: 10_000 })
        .not.toBe('');

    // it opens paused, so the time can be edited
    await popup
        .locator('button[aria-label="Resume syncing"]')
        .waitFor({ state: 'visible' });
    await input.fill('2024-01-01T12:00:00');
    await expect.poll(() => input.inputValue()).toContain('2024-01-01T12:00');

    // play: the button flips and the background clock starts advancing
    await popup.locator('button[aria-label="Resume syncing"]').click();
    await popup
        .locator('button[aria-label="Pause syncing"]')
        .waitFor({ state: 'visible' });
    const before = await getManualSyncTimestamp(serviceWorker, discordPage);
    await popup.waitForTimeout(1500);
    const after = await getManualSyncTimestamp(serviceWorker, discordPage);
    expect(before).not.toBeNull();
    expect(after).not.toBe(before);

    // pause: the clock freezes and becomes editable again
    await popup.locator('button[aria-label="Pause syncing"]').click();
    await popup
        .locator('button[aria-label="Resume syncing"]')
        .waitFor({ state: 'visible' });

    // stop: back to the selector's empty state
    await popup.getByRole('button', { name: /Stop syncing/i }).click();
    await popup.getByText(NO_SOURCE_GUIDANCE).waitFor({ state: 'visible' });
    expect(await popup.getByText('Sync with').count()).toBe(0);
});

test('a manually synced Discord tab cannot be selected by a source tab', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // start a manual sync from the Discord popup
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup.getByText('Sync with').waitFor({ state: 'visible' });
    await discordPopup.getByRole('button', { name: /Sync manually/i }).click();
    await discordPopup
        .getByRole('button', { name: /Stop syncing/i })
        .waitFor({ state: 'visible' });

    // the source tab's popup shows the channel as busy and unselectable
    await youtubePage.bringToFront();
    const youtubePopup = await openPopup(serviceWorker);
    await youtubePopup
        .getByText('Fixture finished livestream')
        .waitFor({ state: 'visible' });
    const discordRow = youtubePopup.getByRole('button', {
        name: new RegExp(CHANNELS[0], 'i'),
    });
    await expect.poll(() => discordRow.isDisabled()).toBe(true);
    await expect.poll(() => discordRow.textContent()).toContain('Syncing');
});

test('marks every tab that takes part in a sync with the action badge', async () => {
    const serviceWorker = await launchExtension();
    const discordPage = await createDiscordChannelPage(
        CHANNELS[0],
        456,
        SERVER_NAME,
    );
    const youtubePage = await createYouTubePage(youtubeFinishedFixture);
    await waitForContentScript(
        serviceWorker,
        discordPage,
        'get_tab_information',
    );
    await waitForContentScript(serviceWorker, youtubePage, 'fetch_info');

    // The badge is a solid colored pill whose glyph is the same color, so it
    // reads as a plain dot and needs no image asset. The active color matches
    // the popup's syncing indicator; paused is grey.
    const ACTIVE_DOT = [52, 211, 153, 255]; // text-emerald-400
    const PAUSED_DOT = [163, 163, 163, 255]; // text-neutral-400
    const badge = (page: Page) => getActionBadge(serviceWorker, page);

    async function expectBadge(
        page: Page,
        state: 'none' | 'active' | 'paused',
    ): Promise<void> {
        await expect
            .poll(async () => (await badge(page)).text, { timeout: 10_000 })
            .toBe(state === 'none' ? '' : '\u25CF');

        if (state === 'none') {
            return;
        }

        const color = state === 'active' ? ACTIVE_DOT : PAUSED_DOT;

        await expect
            .poll(async () => (await badge(page)).background, {
                timeout: 10_000,
            })
            .toEqual(color);
        await expect
            .poll(async () => (await badge(page)).textColor, {
                timeout: 10_000,
            })
            .toEqual(color);
    }

    // nothing is syncing yet
    await expectBadge(youtubePage, 'none');
    await expectBadge(discordPage, 'none');

    // starting a sync badges both the source tab and the Discord tab it drives
    await youtubePage.bringToFront();
    const popup = await openPopup(serviceWorker);
    await popup
        .getByRole('button', { name: new RegExp(CHANNELS[0], 'i') })
        .click();
    await expectBadge(youtubePage, 'active');
    await expectBadge(discordPage, 'active');

    // pausing turns the dot amber everywhere
    await popup.locator('button[aria-label="Pause syncing"]').click();
    await expectBadge(youtubePage, 'paused');
    await expectBadge(discordPage, 'paused');

    // resuming turns it back to green
    await popup.locator('button[aria-label="Resume syncing"]').click();
    await expectBadge(youtubePage, 'active');
    await expectBadge(discordPage, 'active');

    // stopping the sync clears both tabs
    await discordPage.bringToFront();
    const discordPopup = await openPopup(serviceWorker);
    await discordPopup.getByRole('button', { name: /Stop syncing/i }).click();
    await expectBadge(youtubePage, 'none');
    await expectBadge(discordPage, 'none');

    // a manual sync badges only the Discord tab, amber while it starts paused
    await discordPopup.getByText('Sync with').waitFor({ state: 'visible' });
    await discordPopup.getByRole('button', { name: /Sync manually/i }).click();
    await expectBadge(discordPage, 'paused');
    await expectBadge(youtubePage, 'none');

    // resuming it goes green, stopping it clears the dot
    await discordPopup.locator('button[aria-label="Resume syncing"]').click();
    await expectBadge(discordPage, 'active');

    await discordPopup.getByRole('button', { name: /Stop syncing/i }).click();
    await expectBadge(discordPage, 'none');
});
