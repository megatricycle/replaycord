import { getSyncBadgeTargets, onRegistryMutation } from './registry';

const BADGE_TEXT = '\u25CF';

// The badge APIs only accept a raw color string and the service worker has no
// CSS, so these mirror `--color-syncing` / `--color-paused` in popup/theme.css.
const PLAYING_COLOR = '#34d399';
const PAUSED_COLOR = '#a3a3a3';

type BadgeState = 'playing' | 'paused';

const applied = new Map<number, BadgeState>();

async function applyBadge(tabId: number, state: BadgeState): Promise<void> {
    const color = state === 'playing' ? PLAYING_COLOR : PAUSED_COLOR;

    try {
        await Promise.all([
            chrome.action.setBadgeText({ tabId, text: BADGE_TEXT }),
            chrome.action.setBadgeBackgroundColor({ tabId, color }),
            chrome.action.setBadgeTextColor({ tabId, color }),
        ]);
    } catch {
        // The badge is cosmetic; a tab that closed mid-update is not an error.
    }
}

async function clearBadge(tabId: number): Promise<void> {
    try {
        await chrome.action.setBadgeText({ tabId, text: '' });
    } catch {
        // The tab may already be gone.
    }
}

async function refreshOnce(): Promise<void> {
    const desired = new Map<number, BadgeState>();

    for (const target of await getSyncBadgeTargets()) {
        desired.set(target.tabId, target.paused ? 'paused' : 'playing');
    }

    const updates: Promise<void>[] = [];

    for (const [tabId, state] of desired) {
        if (applied.get(tabId) === state) {
            continue;
        }

        applied.set(tabId, state);
        updates.push(applyBadge(tabId, state));
    }

    for (const tabId of applied.keys()) {
        if (desired.has(tabId)) {
            continue;
        }

        applied.delete(tabId);
        updates.push(clearBadge(tabId));
    }

    await Promise.all(updates);
}

let refreshing: Promise<void> | null = null;
let refreshQueued = false;

export function refreshActionBadges(): Promise<void> {
    if (refreshing) {
        refreshQueued = true;

        return refreshing;
    }

    refreshing = (async () => {
        try {
            do {
                refreshQueued = false;
                await refreshOnce();
            } while (refreshQueued);
        } catch (error) {
            console.error('Failed to update the action badge', error);
        } finally {
            refreshing = null;
        }
    })();

    return refreshing;
}

export function forgetActionBadge(tabId: number): void {
    applied.delete(tabId);
}

export function startActionBadges(): void {
    onRegistryMutation(() => {
        void refreshActionBadges();
    });

    void refreshActionBadges();
}
