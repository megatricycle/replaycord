import { describe, expect, it } from 'vitest';
import {
    HOLODEX_BRIDGE_SOURCE,
    isHolodexBridgePayload,
    pageKindFor,
    parseHolodexMetadata,
    selectMultiviewTarget,
    selectWatchTarget,
    type HolodexBridgePayload,
} from '../../src/sources/holodex/bridge';

function payload(
    overrides: Partial<HolodexBridgePayload> = {},
): HolodexBridgePayload {
    return {
        source: HOLODEX_BRIDGE_SOURCE,
        page: 'watch',
        videoId: 'fixture-video',
        videoType: 'stream',
        videoStatus: 'past',
        title: 'Fixture archive',
        startActual: '2024-01-01T00:00:08.000Z',
        endActual: '2024-01-01T01:00:11.000Z',
        duration: 3603,
        currentTime: 10,
        ...overrides,
    };
}

describe('pageKindFor', () => {
    it('recognises both watch URL forms', () => {
        expect(pageKindFor('/watch/fixture-video')).toBe('watch');
        expect(pageKindFor('/watch')).toBe('watch');
    });

    it('recognises a multiview, with or without a permalink layout', () => {
        expect(pageKindFor('/multiview')).toBe('multiview');
        expect(pageKindFor('/multiview/encoded-layout')).toBe('multiview');
    });

    it('treats everything else as another page', () => {
        expect(pageKindFor('/')).toBe('other');
        expect(pageKindFor('/channel/UC123')).toBe('other');
        expect(pageKindFor('/watchlist')).toBe('other');
    });
});

describe('isHolodexBridgePayload', () => {
    it('accepts a snapshot', () => {
        expect(isHolodexBridgePayload(payload())).toBe(true);
    });

    it('accepts a snapshot with nothing filled in yet', () => {
        expect(
            isHolodexBridgePayload(
                payload({
                    page: 'watch',
                    videoId: null,
                    videoType: null,
                    videoStatus: null,
                    title: null,
                    startActual: null,
                    endActual: null,
                    duration: null,
                    currentTime: null,
                }),
            ),
        ).toBe(true);
    });

    it('rejects a message from the page', () => {
        expect(
            isHolodexBridgePayload({
                ...payload(),
                source: 'youtube-iframe',
            }),
        ).toBe(false);
    });

    it('rejects a field of the wrong type', () => {
        expect(
            isHolodexBridgePayload({ ...payload(), currentTime: '10' }),
        ).toBe(false);
        expect(isHolodexBridgePayload({ ...payload(), page: 'home' })).toBe(
            false,
        );
        expect(isHolodexBridgePayload({ ...payload(), duration: null })).toBe(
            true,
        );
    });

    it('rejects a value that is not an object', () => {
        expect(isHolodexBridgePayload(null)).toBe(false);
        expect(isHolodexBridgePayload('replaycord-holodex')).toBe(false);
    });
});

describe('parseHolodexMetadata', () => {
    it('reads the start from the stream', () => {
        const result = parseHolodexMetadata(payload());

        expect(result).toEqual({
            kind: 'ready',
            metadata: {
                id: 'fixture-video',
                title: 'Fixture archive',
                thumbnail: 'https://i.ytimg.com/vi/fixture-video/mqdefault.jpg',
                startDateTime: new Date('2024-01-01T00:00:08.000Z'),
                endDateTime: new Date('2024-01-01T01:00:11.000Z'),
            },
        });
    });

    it('derives the YouTube thumbnail from the video id', () => {
        const result = parseHolodexMetadata(
            payload({ videoId: 'abcdefghijk' }),
        );

        expect(result.kind).toBe('ready');
        expect(result.kind === 'ready' && result.metadata.thumbnail).toBe(
            'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg',
        );
    });

    it('reports a page that is not a watch or multiview page as not syncable', () => {
        expect(parseHolodexMetadata(payload({ page: 'other' }))).toEqual({
            kind: 'not-a-vod',
        });
    });

    it('reports a clip as not syncable', () => {
        expect(
            parseHolodexMetadata(
                payload({
                    videoType: 'clip',
                    startActual: null,
                    endActual: null,
                }),
            ),
        ).toEqual({ kind: 'not-a-vod' });
    });

    it('waits while the store has not filled in the video', () => {
        expect(parseHolodexMetadata(payload({ title: null }))).toEqual({
            kind: 'not-yet',
        });
        expect(parseHolodexMetadata(payload({ videoType: null }))).toEqual({
            kind: 'not-yet',
        });
        expect(parseHolodexMetadata(payload({ videoStatus: null }))).toEqual({
            kind: 'not-yet',
        });
        expect(parseHolodexMetadata(payload({ videoId: null }))).toEqual({
            kind: 'not-yet',
        });
    });

    it('reports a scheduled stream as not syncable', () => {
        expect(
            parseHolodexMetadata(
                payload({ videoStatus: 'upcoming', startActual: null }),
            ),
        ).toEqual({ kind: 'not-a-vod' });
    });

    it('reports an ongoing stream as not syncable', () => {
        // A live stream carries a start time, which is what used to make it
        // look syncable here.
        expect(
            parseHolodexMetadata(
                payload({ videoStatus: 'live', endActual: null }),
            ),
        ).toEqual({ kind: 'not-a-vod' });
    });

    it('rejects a start time it cannot parse', () => {
        expect(
            parseHolodexMetadata(payload({ startActual: 'yesterday' })),
        ).toEqual({
            kind: 'malformed',
            message: 'Unusable Holodex start time',
        });
    });

    it('falls back to the current length while a stream is ongoing', () => {
        const result = parseHolodexMetadata(
            payload({ endActual: null, duration: 1800 }),
        );

        expect(result.kind).toBe('ready');
        expect(result.kind === 'ready' && result.metadata.endDateTime).toEqual(
            new Date('2024-01-01T00:30:08.000Z'),
        );
    });

    it('has no window to report when neither end nor length is known', () => {
        const result = parseHolodexMetadata(
            payload({ endActual: null, duration: null }),
        );

        expect(result.kind).toBe('ready');
        expect(result.kind === 'ready' && result.metadata.endDateTime).toEqual(
            new Date('2024-01-01T00:00:08.000Z'),
        );
    });
});

describe('selectWatchTarget', () => {
    it('reads a watch page video', () => {
        expect(
            selectWatchTarget(
                {
                    id: 'fixture-video',
                    type: 'stream',
                    status: 'past',
                    title: 'Fixture archive',
                    start_actual: '2024-01-01T00:00:08.000Z',
                    end_actual: '2024-01-01T01:00:11.000Z',
                    duration: 3603,
                },
                42.5,
            ),
        ).toEqual({
            videoId: 'fixture-video',
            videoType: 'stream',
            videoStatus: 'past',
            title: 'Fixture archive',
            startActual: '2024-01-01T00:00:08.000Z',
            endActual: '2024-01-01T01:00:11.000Z',
            duration: 3603,
            currentTime: 42.5,
        });
    });

    it('anchors on availability when the stream has no start_actual', () => {
        const target = selectWatchTarget(
            {
                id: 'fixture-video',
                type: 'stream',
                available_at: '2024-01-01T00:00:08.000Z',
            },
            0,
        );

        expect(target?.startActual).toBe('2024-01-01T00:00:08.000Z');
    });

    it('ignores anything that is not a video', () => {
        expect(selectWatchTarget(null, 0)).toBeNull();
        expect(selectWatchTarget('fixture-video', 0)).toBeNull();
    });

    it('ignores a Twitch video', () => {
        expect(
            selectWatchTarget(
                { id: 'twitch-channel', type: 'twitch', title: 'Twitch' },
                0,
            ),
        ).toBeNull();
    });
});

describe('selectMultiviewTarget', () => {
    const stream = (id: string, title: string, start: string) => ({
        id,
        type: 'stream',
        title,
        start_actual: start,
        duration: 3600,
    });

    const state = (
        layout: string[],
        layoutContent: Record<string, unknown>,
    ) => ({
        layout: layout.map((i) => ({ i })),
        layoutContent,
    });

    it('prefers the unmuted cell', () => {
        const target = selectMultiviewTarget(
            state(['cell_a', 'cell_b'], {
                cell_a: {
                    id: 'video-a',
                    type: 'video',
                    muted: true,
                    currentTime: 10,
                    video: stream('video-a', 'Quiet', '2024-01-01T00:00:00Z'),
                },
                cell_b: {
                    id: 'video-b',
                    type: 'video',
                    muted: false,
                    currentTime: 20,
                    video: stream(
                        'video-b',
                        'Listened',
                        '2024-01-01T00:00:20Z',
                    ),
                },
            }),
        );

        expect(target?.videoId).toBe('video-b');
        expect(target?.currentTime).toBe(20);
    });

    it('falls back to the first video cell in layout order', () => {
        const target = selectMultiviewTarget(
            state(['cell_b', 'cell_a'], {
                cell_a: {
                    id: 'video-a',
                    type: 'video',
                    currentTime: 10,
                    video: stream('video-a', 'A', '2024-01-01T00:00:00Z'),
                },
                cell_b: {
                    id: 'video-b',
                    type: 'video',
                    currentTime: 20,
                    video: stream('video-b', 'B', '2024-01-01T00:00:20Z'),
                },
            }),
        );

        // object key order would have picked `cell_a`
        expect(target?.videoId).toBe('video-b');
    });

    it('skips chat cells and cells without a playback position', () => {
        const target = selectMultiviewTarget(
            state(['cell_chat', 'cell_idle', 'cell_playing'], {
                cell_chat: { type: 'chat' },
                cell_idle: {
                    id: 'video-idle',
                    type: 'video',
                    currentTime: null,
                    video: stream('video-idle', 'Idle', '2024-01-01T00:00:00Z'),
                },
                cell_playing: {
                    id: 'video-playing',
                    type: 'video',
                    currentTime: 5,
                    video: stream(
                        'video-playing',
                        'Playing',
                        '2024-01-01T00:00:00Z',
                    ),
                },
            }),
        );

        expect(target?.videoId).toBe('video-playing');
    });

    it('skips Twitch cells', () => {
        const target = selectMultiviewTarget(
            state(['cell_twitch'], {
                cell_twitch: {
                    id: 'twitch-channel',
                    type: 'video',
                    currentTime: 5,
                    video: { id: 'twitch-channel', type: 'twitch' },
                },
            }),
        );

        expect(target).toBeNull();
    });

    it('returns nothing for a grid with no syncable cell', () => {
        expect(selectMultiviewTarget(state(['cell_chat'], {}))).toBeNull();
        expect(selectMultiviewTarget(null)).toBeNull();
        expect(selectMultiviewTarget({})).toBeNull();
    });
});
