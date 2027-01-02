export type TransitionKey = 'cut' | 'fade' | 'slide_left' | 'slide_up' | 'wipe' | 'zoom_dip';

export interface TransitionMeta {
  key: TransitionKey;
  label: string;
  short: string;
  badgeClass: string;
}

export interface EditorClip {
  id: string;
  start: number;
  end: number;
  speed: number;
  label: string;
  transitionAfter: TransitionKey;
  thumbUrl: string;
}

export interface DraftCutStatus {
  status: string;
  publishId?: string;
  uploadedAt?: string;
}

export interface DurationCopy {
  caption: string;
  hashtags: string;
}

export interface PostItem {
  id: string;
  index: number;
  account: string;
  displayName: string;
  videoFilename: string;
  caption: string;
  hashtags: string;
  captionsByDuration?: Partial<Record<'short' | 'normal' | 'long', DurationCopy>>;
  driveFileId?: string;
  shortDriveFileId?: string;
  normalDriveFileId?: string;
  longDriveFileId?: string;
  posted?: boolean;
  postedByDuration?: Partial<Record<'short' | 'normal' | 'long', boolean>>;
  draftStatus?: string;
  publishId?: string;
  draftStatuses?: Record<string, DraftCutStatus>;
  editorClips?: EditorClip[];
  editorDirty?: boolean;
  editorSavedAt?: string;
}

export interface ThumbnailItem {
  id: string;
  index: number;
  account: string;
  displayName: string;
  filename: string;
  imageUrl: string;
  downloadUrl: string;
  used?: boolean;
}

export interface Product {
  id?: string;
  slug: string;
  _docId: string | null;
  ownerId?: string;
  name: string;
  language?: string;
  videoFolderId?: string;
  thumbFolderId?: string;
  used?: boolean;
  posts: PostItem[];
  thumbnails: ThumbnailItem[];
  updatedAt?: string;
}

export interface CatalogPreviewResponse {
  products: Product[];
  editorSlugs: string[];
  ownerEmailConfigured: boolean;
}

export interface EditorPlanEntry {
  clips: EditorClip[];
}

export interface EditorPlanConfig {
  productSlug?: string;
  proxyDriveFileId: string;
  proxyDuration?: number;
  plans: Record<string, EditorPlanEntry>;
}

export interface TikTokAccountStatus {
  account: string;
  displayName: string;
  connected: boolean;
  hasRefreshToken: boolean;
  expiresAt: number;
  updatedAt: string;
}

export interface TikTokStatusPayload {
  ok: boolean;
  hasClientCredentials: boolean;
  authorizeUrl?: string;
  authorizeUrls?: Record<string, string>;
  callbackUrl?: string;
  connectedCount: number;
  totalAccounts: number;
  accounts: TikTokAccountStatus[];
}

export interface DurationCut {
  key: 'short' | 'normal' | 'long';
  label: string;
  fileId: string;
}

export interface FirebaseAppletConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
  firestoreDatabaseId: string;
}

export type StoryboardSettingKey =
  | 'match_thumbnail'
  | 'cozy_desk'
  | 'sunlit_cafe'
  | 'minimalist_counter';

export interface SavedStoryboardReference {
  index: number;
  kind: 'thumbnail' | 'upload';
  slug: string | null;
  filename: string;
  mimeType: string;
  imageUrl: string;
}

export type StoryboardReferencePayload =
  | {
      kind: 'thumbnail';
      slug: string;
      filename: string;
      label?: string;
    }
  | {
      kind: 'upload';
      mimeType: string;
      base64: string;
      filename?: string;
    }
  | {
      kind: 'saved_ref';
      jobId: string;
      refIndex: number;
      filename?: string;
      mimeType?: string;
    };

export interface StoryboardSceneItem {
  number: string;
  timestamp: string;
  flowRange: string;
  title: string;
  visualDescription: string;
  shot: string;
  angle: string;
  action: string;
  transition: string;
  flowScenePrompt: string;
}

export interface SavedSceneItem {
  sceneId: string;
  name: string;
  summary: string;
  mimeType: string;
  originalFilename: string;
  cleanImageUrl: string;
  warning: string | null;
  createdAt: string | null;
}

export interface StoryboardGenerateRequest {
  jobId?: string;
  productSlug?: string;
  productName?: string;
  sceneCount: number;
  durationSec: number;
  setting: StoryboardSettingKey;
  sceneId?: string | null;
  notes?: string;
  generateCleanHero?: boolean;
  references: StoryboardReferencePayload[];
}

export interface StoryboardJob {
  ok: boolean;
  jobId: string;
  productSlug: string;
  productName: string;
  productTitle: string;
  sceneCount: number;
  durationSec: number;
  setting: StoryboardSettingKey;
  sceneId?: string | null;
  sceneName?: string | null;
  generateCleanHero: boolean;
  notes?: string;
  references?: SavedStoryboardReference[];
  status: 'generating' | 'completed' | 'failed';
  step: string;
  stepMessage: string;
  scenes: StoryboardSceneItem[];
  flowPrompt: string;
  storyboardPrompt: string;
  cleanHeroImageUrl: string | null;
  cleanHeroMimeType: string;
  cleanSceneImageUrl?: string | null;
  cleanSceneMimeType?: string;
  storyboardImageUrl: string | null;
  storyboardMimeType: string;
  storyboardModel: string | null;
  lastAdjustment?: string | null;
  adjustmentSummary?: string | null;
  warning: string | null;
  error: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  generatedAt: string | null;
}

export interface StoryboardAdjustRequest {
  jobId: string;
  adjustment: string;
}

export type StoryboardGenerateResponse = StoryboardJob;

