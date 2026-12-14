import { isFiniteNumber, isRecord } from '../../shared/guards';
import {
    HOLODEX_BRIDGE_SOURCE,
    pageKindFor,
    selectMultiviewTarget,
    selectWatchTarget,
    type HolodexBridgePayload,
    type HolodexPageKind,
    type HolodexTarget,
} from './bridge';

/**
 * Main-world half of the Holodex source.
 *
 * It has to run here and nowhere else: Holodex keeps the start time and the
 * playback position in a Vue store, which only the page's own JS context can
 * reach, and that context has no `chrome.*` APIs. Everything source-specific is
 * therefore reduced to this file: sample the store and post a snapshot.
 *
 * The isolated half - `sources/holodex/script.ts` - validates those messages and
 * does the reporting. The message tag and payload shape live in `./bridge`.
 *
 * Because it shares the page's global scope, this entry is built inside a
 * closure; see the `intro`/`outro` pair in `vite.config.ts`. Written at module
 * level here, like every other entry.
 */

/** Fast enough to look live; the publisher only posts when values change. */
const SAMPLE_INTERVAL_MS = 250;
/** A guard against a pathological component tree, not an expected depth. */
const MAX_COMPONENT_DEPTH = 40;
const VUE_ROOT_SELECTOR = '#app';
const WATCH_COMPONENT_NAME = 'Watch';

/** A DOM node as the page's own scripts see it. */
type VueElement = Element & { __vue__?: unknown };

type SampleState = {
    /**
     * Cached between samples: `currentTime` lives on the watch view's
     * component rather than in the store, and re-walking the tree four times a
     * second would be wasteful.
     */
    watchComponent: Record<string, unknown> | null;
};

function vueRoot(): Record<string, unknown> | null {
    // The type parameter, not an assertion: `no-unnecessary-type-assertion`
    // strips a cast here, and `querySelector` can name the element type itself.
    const element = document.querySelector<VueElement>(VUE_ROOT_SELECTOR);
    const instance = element?.__vue__;

    return isRecord(instance) ? instance : null;
}

function vueStore(): Record<string, unknown> | null {
    const store = vueRoot()?.['$store'];

    return isRecord(store) && isRecord(store['state']) ? store['state'] : null;
}

function findComponent(
    instance: unknown,
    name: string,
    depth: number,
): Record<string, unknown> | null {
    if (!isRecord(instance) || depth > MAX_COMPONENT_DEPTH) {
        return null;
    }

    const options = instance['$options'];

    if (isRecord(options) && options['name'] === name) {
        return instance;
    }

    const children = instance['$children'];

    if (!Array.isArray(children)) {
        return null;
    }

    for (const child of children) {
        const found = findComponent(child, name, depth + 1);

        if (found) {
            return found;
        }
    }

    return null;
}

/**
 * The watch view's playback position, or `null` while it has none.
 *
 * The cached component is dropped once Vue destroys it, which is what a route
 * change does - the replacement is found on the next sample.
 */
function watchCurrentTime(state: SampleState): number | null {
    if (state.watchComponent?.['_isDestroyed'] === true) {
        state.watchComponent = null;
    }

    if (state.watchComponent === null) {
        const root = vueRoot();
        state.watchComponent =
            root === null ? null : findComponent(root, WATCH_COMPONENT_NAME, 0);
    }

    const currentTime = state.watchComponent?.['currentTime'];

    return isFiniteNumber(currentTime) ? currentTime : null;
}

function emptyPayload(page: HolodexPageKind): HolodexBridgePayload {
    return {
        source: HOLODEX_BRIDGE_SOURCE,
        page,
        videoId: null,
        videoType: null,
        videoStatus: null,
        title: null,
        startActual: null,
        endActual: null,
        duration: null,
        currentTime: null,
    };
}

function payloadFromTarget(
    page: HolodexPageKind,
    target: HolodexTarget | null,
): HolodexBridgePayload {
    return target === null
        ? emptyPayload(page)
        : { source: HOLODEX_BRIDGE_SOURCE, page, ...target };
}

function readPayload(state: SampleState): HolodexBridgePayload {
    // The URL, not the store, decides the page kind: a watch page whose app
    // has not mounted yet is still a watch page, and reporting it as `other`
    // would flash "not syncable" in the popup while it loads.
    const page = pageKindFor(location.pathname);
    const store = vueStore();

    if (store === null) {
        return emptyPayload(page);
    }

    if (page === 'watch') {
        const watch = store['watch'];
        const video = isRecord(watch) ? watch['video'] : null;

        return payloadFromTarget(
            page,
            selectWatchTarget(video, watchCurrentTime(state)),
        );
    }

    if (page === 'multiview') {
        return payloadFromTarget(
            page,
            selectMultiviewTarget(store['multiview']),
        );
    }

    return emptyPayload(page);
}

let lastSerialized: string | null = null;
const sampleState: SampleState = { watchComponent: null };

setInterval(() => {
    const payload = readPayload(sampleState);
    const serialized = JSON.stringify(payload);

    if (serialized === lastSerialized) {
        return;
    }

    lastSerialized = serialized;
    // Deliberately not `'*'`: the isolated adapter drops foreign origins.
    window.postMessage(payload, location.origin);
}, SAMPLE_INTERVAL_MS);
