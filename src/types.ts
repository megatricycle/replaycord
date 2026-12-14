/**
 * The fields every source shares. Source-specific metadata extends this.
 */
export type SourceMetadataBase = {
    id: string;
    title: string;
    startDateTime: Date;
    endDateTime: Date;
};

export type YouTubeMetadata = SourceMetadataBase & {
    thumbnail: string | null;
    channelTitle: string;
    isPremiere: boolean;
};

export type SpwnMetadata = SourceMetadataBase & {
    thumbnail: string | null;
};

/**
 * Holodex adds a thumbnail to the shared fields. Its start time is the
 * stream's real start, so there is no premiere or trimmed-amount case to
 * describe.
 */
export type HolodexMetadata = SourceMetadataBase & {
    thumbnail: string | null;
};

export type SourceCardMetadata = Pick<SourceMetadataBase, 'title'> & {
    thumbnail?: string | null;
    channelTitle?: string | null;
};

/**
 * The same metadata in a storage-friendly shape. `chrome.storage.session`
 * serializes values as JSON, so `Date` fields have to cross that boundary as
 * ISO strings.
 */
export type SerializedMetadata<T extends SourceMetadataBase> = Omit<
    T,
    'startDateTime' | 'endDateTime'
> & {
    startDateTime: string;
    endDateTime: string;
};

export type SerializedYouTubeMetadata = SerializedMetadata<YouTubeMetadata>;

export type SerializedSpwnMetadata = SerializedMetadata<SpwnMetadata>;

export type SerializedHolodexMetadata = SerializedMetadata<HolodexMetadata>;

/**
 * Where a timestamp comes from. Discord is always the target, never a source.
 * Adding a member here deliberately breaks the source tables that have to be
 * filled in for every source.
 */
export type SourceId = 'youtube' | 'spwn' | 'holodex';

/**
 * Playback-shift options. Every source uses both: `offset` shifts its timeline
 * when positioning Discord, `isPaused` suspends the fan-out.
 *
 * `offset` is in seconds of chat lag and is **subtracted** from the playback
 * position when a timestamp is computed, so it means the same thing for every
 * source and always reads positive. A source whose timestamp anchor is not the
 * video's own zero point corrects for that separately, rather than encoding it
 * in this value's sign.
 */
export type SourceSyncOptions = {
    offset: number;
    isPaused: boolean;
};

export type TabStatus =
    /** Registered and usable for its role. */
    | 'active'
    /** Registered, but there is nothing syncable in this tab right now. */
    | 'invalid'
    /** Registered, but a step failed (e.g. unparseable metadata). */
    | 'error';

/**
 * A source tab can additionally be `pending`: the tab is on a page that may
 * become syncable, but its metadata has not been read yet (YouTube renders a
 * watch page in stages). It is not syncable yet, it must not tear down an
 * existing sync, and it must not be reported as "not a VOD" - which is what
 * made the popup show its guidance while a valid VOD was still loading.
 *
 * Discord has no such intermediate state and keeps using `TabStatus`.
 */
export type SourceTabStatus = TabStatus | 'pending';

/**
 * What every source tab reports. `offset` is universal: a source with no notion
 * of an offset reports 0 and hides the control in its own popup page.
 *
 * Source-specific payload (metadata, and whatever else a source needs) goes on
 * the per-source report below, never here.
 */
export type SourceTabReportBase = {
    type: SourceId;
    /**
     * The identity of the syncable item behind the report, and the only thing
     * the registry compares to decide whether a tab moved on to another item.
     *
     * `null` means the item is not known yet, which never counts as a change so
     * a bootstrap report cannot tear an existing sync down. A string is used
     * directly; a source whose URL names its item derives the string from it
     * (YouTube), while a source whose item survives URL changes derives it from
     * its payload (SPWN camera angles).
     */
    itemKey: string | null;
    status: SourceTabStatus;
    error: string | null;
    offset: number;
};

export type YouTubeTabReport = SourceTabReportBase & {
    type: 'youtube';
    metadata: SerializedYouTubeMetadata | null;
    missingTimeSeconds: number | null;
};

export type SpwnTabReport = SourceTabReportBase & {
    type: 'spwn';
    metadata: SerializedSpwnMetadata | null;
};

export type HolodexTabReport = SourceTabReportBase & {
    type: 'holodex';
    metadata: SerializedHolodexMetadata | null;
};

export type SourceTabReport =
    | YouTubeTabReport
    | SpwnTabReport
    | HolodexTabReport;

export type DiscordTabReport = {
    url: string;
    status: TabStatus;
    error: string | null;
    channelName: string | null;
    serverName: string | null;
};

/**
 * The live registry entry for a source tab.
 *
 * `isPaused` is owned by the background because it decides whether to fan a
 * timestamp out to Discord. `offset` is reported by the content script, but the
 * value the user tuned is kept in `RegistryState.sourceOffsets` and wins over
 * the report, so a reload cannot discard it.
 *
 * `url` is the tab's URL as Chrome reports it, not as the content script does.
 * It is kept only so navigation handling can tell a same-document URL change
 * from a real navigation; identity is `itemKey`.
 */
export type SourceTabEntryBase = {
    tabId: number;
    isPaused: boolean;
    url: string;
};

export type YouTubeTabEntry = YouTubeTabReport & SourceTabEntryBase;

export type SpwnTabEntry = SpwnTabReport & SourceTabEntryBase;

export type HolodexTabEntry = HolodexTabReport & SourceTabEntryBase;

export type SourceTabEntry = YouTubeTabEntry | SpwnTabEntry | HolodexTabEntry;

export type DiscordTabEntry = DiscordTabReport & {
    type: 'discord';
    tabId: number;
};

export type TabEntry = SourceTabEntry | DiscordTabEntry;

/** Source tab id -> Discord tab ids it is currently scrolling. */
export type SourceSyncSessions = Record<string, number[]>;

export type ManualSyncEntry = {
    currentDateTime: string;
    anchorRealTime: number;
    isPaused: boolean;
};

export type ManualSyncInformation = {
    currentDateTime: string;
    isPaused: boolean;
};

export type ManualSyncUpdate = {
    currentDateTime?: string;
    isPaused?: boolean;
};

/** The slice of registry state that survives a service worker restart. */
export type RegistryState = {
    tabs: Record<string, TabEntry>;
    syncSessions: SourceSyncSessions;
    manualSyncs: Record<string, ManualSyncEntry>;
    /**
     * Source tab id -> the offset the user tuned for it.
     *
     * Kept apart from the tab entry because it has to outlive it: a reloaded
     * content script re-registers with its source's default and would otherwise
     * discard the tuning. It is dropped only when the tab closes.
     */
    sourceOffsets: Record<string, number>;
};

/* -------------------------------------------------------------------------- */
/* Content script -> background                                                */
/* -------------------------------------------------------------------------- */

export type ContentMessage =
    | {
          type: 'update_source_tab';
          report: SourceTabReport;
          timestamp: string | null;
      }
    | { type: 'update_discord_tab'; report: DiscordTabReport }
    | { type: 'unregister_tab' }
    | { type: 'video_timeupdate'; timestamp: string | null };

/* -------------------------------------------------------------------------- */
/* Background -> content script                                                */
/* -------------------------------------------------------------------------- */

export type SourceContentMessage = {
    type: 'options_updated';
    offset: number;
};

export type SourceOptionsResponse = { timestamp: string | null };

export type DiscordContentMessage = {
    type: 'video_timeupdate';
    timestamp: string;
};

/* -------------------------------------------------------------------------- */
/* Popup <-> background                                                        */
/* -------------------------------------------------------------------------- */

export type TabContext = { kind: SourceId | 'discord' | 'other' };

export type SourceTabInformationBase = {
    id: number;
    status: SourceTabStatus;
    error: string | null;
    syncingDiscordTabIds: number[];
    options: SourceSyncOptions;
};

export type YouTubeTabInformation = SourceTabInformationBase & {
    type: 'youtube';
    metadata: SerializedYouTubeMetadata | null;
    missingTimeSeconds: number | null;
};

export type SpwnTabInformation = SourceTabInformationBase & {
    type: 'spwn';
    metadata: SerializedSpwnMetadata | null;
};

export type HolodexTabInformation = SourceTabInformationBase & {
    type: 'holodex';
    metadata: SerializedHolodexMetadata | null;
};

export type SourceTabInformation =
    | YouTubeTabInformation
    | SpwnTabInformation
    | HolodexTabInformation;

export type YouTubeTabInformationValid = Omit<
    YouTubeTabInformation,
    'metadata'
> & {
    metadata: SerializedYouTubeMetadata;
};

export type SpwnTabInformationValid = Omit<SpwnTabInformation, 'metadata'> & {
    metadata: SerializedSpwnMetadata;
};

export type HolodexTabInformationValid = Omit<
    HolodexTabInformation,
    'metadata'
> & {
    metadata: SerializedHolodexMetadata;
};

export type SourceTabInformationValid =
    | YouTubeTabInformationValid
    | SpwnTabInformationValid
    | HolodexTabInformationValid;

export type SyncOwner =
    | { kind: 'source'; sourceTabId: number }
    | { kind: 'manual' }
    | null;

export type DiscordTab = {
    id: number;
    error: string | null;
    syncOwner: SyncOwner;
} & (
    | {
          status: 'active'; // available for syncing, or is already syncing
          serverName: string | null;
          channelName: string;
      }
    | {
          status: 'error';
          serverName: string | null;
          channelName: string | null;
      }
    | {
          status: 'invalid'; // not in a syncable channel page
          serverName: string | null;
          channelName: null;
      }
);

export type DiscordTabInformation = {
    id: number;
    channelName: string | null;
    syncOwner: SyncOwner;
};

export type PopupRequest =
    | { type: 'get_tab_context'; tabId: number }
    | { type: 'get_source_tab_information'; tabId: number }
    | { type: 'get_source_tabs' }
    | { type: 'get_discord_tabs' }
    | { type: 'get_discord_tab_information'; tabId: number }
    | { type: 'get_playback_timestamp'; tabId: number }
    | { type: 'start_source_sync'; sourceTabId: number; discordTabId: number }
    | { type: 'stop_source_sync'; sourceTabId: number; discordTabId: number }
    | {
          type: 'update_source_sync_options';
          sourceTabId: number;
          options: Partial<SourceSyncOptions>;
      }
    | { type: 'start_manual_sync'; discordTabId: number }
    | { type: 'stop_manual_sync'; discordTabId: number }
    | {
          type: 'update_manual_sync';
          discordTabId: number;
          update: ManualSyncUpdate;
      }
    | { type: 'get_manual_sync'; tabId: number };

export type PlaybackTimestampResponse = { timestamp: string | null };
