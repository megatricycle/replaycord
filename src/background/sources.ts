import type { SourceId } from '../types';

/**
 * The hostnames each source content script runs on.
 *
 * These have to match `content_scripts.matches` in the manifest exactly: a host
 * matched here without a content script is classified as a source tab and then
 * fails to report, which the popup can only surface as an error.
 *
 * `includeSubdomains` is false everywhere because every source's subdomains are
 * separate apps that the extension does not support: SPWN's `crew.` fanclub and
 * YouTube's `music.`/`m.` sites. Those tabs fall through to the default popup
 * instead of being reported as an unreachable source tab.
 *
 * This is the single place to register a new source in the background: adding a
 * member to `SourceId` breaks this table until the new source is listed, which
 * keeps the host matching and the message validation in step.
 */
const SOURCE_HOSTS: Record<
    SourceId,
    { hosts: readonly string[]; includeSubdomains: boolean }
> = {
    youtube: { hosts: ['www.youtube.com'], includeSubdomains: false },
    spwn: { hosts: ['spwn.jp', 'www.spwn.jp'], includeSubdomains: false },
    holodex: { hosts: ['holodex.net'], includeSubdomains: false },
};

const SOURCE_IDS = Object.keys(SOURCE_HOSTS) as SourceId[];

export function isSourceId(value: unknown): value is SourceId {
    return typeof value === 'string' && SOURCE_IDS.includes(value as SourceId);
}

function matchesHost(hostname: string, sourceId: SourceId): boolean {
    const { hosts, includeSubdomains } = SOURCE_HOSTS[sourceId];

    return hosts.some(
        (domain) =>
            hostname === domain ||
            (includeSubdomains && hostname.endsWith(`.${domain}`)),
    );
}

/** The source whose hostname matches, if any. */
export function findSourceForHostname(hostname: string): SourceId | null {
    return (
        SOURCE_IDS.find((sourceId) => matchesHost(hostname, sourceId)) ?? null
    );
}
