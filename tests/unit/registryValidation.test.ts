import { describe, expect, it } from 'vitest';
import {
    isStoredRegistryState,
    isTabEntry,
} from '../../src/background/registryValidation';

const youtubeEntry = {
    type: 'youtube',
    tabId: 1,
    status: 'active',
    error: null,
    metadata: null,
    offset: 3,
    isPaused: false,
    itemKey: 'video-id',
    url: 'https://www.youtube.com/watch?v=video-id',
};

const discordEntry = {
    type: 'discord',
    tabId: 2,
    status: 'active',
    error: null,
    url: 'https://discord.com/channels/1/2',
    channelName: 'general',
    serverName: 'Server',
};

describe('isTabEntry', () => {
    it('accepts an active source tab', () => {
        expect(isTabEntry(youtubeEntry)).toBe(true);
    });

    it('accepts an active Holodex tab, which has no extra metadata fields', () => {
        expect(
            isTabEntry({
                type: 'holodex',
                tabId: 3,
                status: 'active',
                error: null,
                metadata: null,
                offset: 3,
                isPaused: false,
                itemKey: 'multiview',
                url: 'https://holodex.net/multiview',
            }),
        ).toBe(true);
    });

    it('accepts a pending source tab', () => {
        expect(isTabEntry({ ...youtubeEntry, status: 'pending' })).toBe(true);
    });

    it('rejects a Discord tab in the pending state', () => {
        expect(isTabEntry({ ...discordEntry, status: 'pending' })).toBe(false);
    });

    it('rejects a source tab whose metadata is neither null nor an object', () => {
        expect(isTabEntry({ ...youtubeEntry, metadata: 'broken' })).toBe(false);
    });

    it('rejects a non-finite offset', () => {
        expect(isTabEntry({ ...youtubeEntry, offset: Number.NaN })).toBe(false);
    });
});

describe('isStoredRegistryState', () => {
    it('keeps the sync sessions of a registry holding a pending source tab', () => {
        const pending = { ...youtubeEntry, status: 'pending' };

        expect(
            isStoredRegistryState({
                tabs: { '1': pending },
                syncSessions: { '1': [2] },
                manualSyncs: {},
                sourceOffsets: {},
            }),
        ).toBe(true);
    });

    it('rejects a sync session that holds a non-number', () => {
        expect(
            isStoredRegistryState({
                tabs: {},
                syncSessions: { '1': ['2'] },
                manualSyncs: {},
                sourceOffsets: {},
            }),
        ).toBe(false);
    });

    it('accepts a snapshot that predates the later collections', () => {
        expect(isStoredRegistryState({ tabs: {}, syncSessions: {} })).toBe(
            true,
        );
    });

    it('accepts a registry holding tuned offsets', () => {
        expect(
            isStoredRegistryState({
                tabs: {},
                syncSessions: {},
                manualSyncs: {},
                sourceOffsets: { '1': 5 },
            }),
        ).toBe(true);
    });

    it('rejects a tuned offset that is not finite', () => {
        expect(
            isStoredRegistryState({
                tabs: {},
                syncSessions: {},
                manualSyncs: {},
                sourceOffsets: { '1': Number.NaN },
            }),
        ).toBe(false);
    });

    it('rejects a collection whose own shape is wrong', () => {
        expect(
            isStoredRegistryState({
                tabs: {},
                syncSessions: {},
                manualSyncs: {}, // present but not a record of entries
                sourceOffsets: 3,
            }),
        ).toBe(false);
    });
});
