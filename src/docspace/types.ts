export type PortalUserType = "owner" | "admin" | "room_admin" | "user" | "guest";

export type RoomType =
  | "editing_room"
  | "custom_room"
  | "filling_forms_room"
  | "public_room"
  | "virtual_data_room"
  | "ai_room";

export type ShareRole =
  | "none"
  | "room_owner"
  | "room_manager"
  | "content_creator"
  | "editing"
  | "fill_forms"
  | "review"
  | "comment"
  | "read"
  | "custom_filter"
  | "restrict";

export type UploadConflictStrategy = "duplicate" | "overwrite" | "skip";

export type AsyncOperationType =
  | "move"
  | "copy"
  | "delete"
  | "archive_zip"
  | "restore"
  | "purge"
  | "empty_trash"
  | "bulk_download"
  | "room_template"
  | "duplicate"
  | "mark_as_read"
  | "reassign_data"
  | "remove_user_data";

export type WorkspaceSectionId =
  | "overview"
  | "my"
  | "share"
  | "recent"
  | "favorites"
  | "templates"
  | "defaulttemplates"
  | "trash"
  | "rooms"
  | "archive"
  | "forms"
  | "aiagents"
  | "accounts"
  | "settings"
  | "devtools"
  | "profile";

export interface PortalCapabilities {
  isPaidSeat: boolean;
  hasPersonalSpace: boolean;
  canManagePortal: boolean;
  canManageAllUsers: boolean;
  canManageOwnGuests: boolean;
  canManageGroups: boolean;
  canCreateRooms: boolean;
  canCreatePortalLinks: boolean;
}

export interface EntryCapabilities {
  canRead: boolean;
  canDownload: boolean;
  canCreateContent: boolean;
  canEditExisting: boolean;
  canFillForms: boolean;
  canReview: boolean;
  canComment: boolean;
  canCustomFilter: boolean;
  canDeleteContent: boolean;
  canManageAcl: boolean;
  canManageRoom: boolean;
}

export interface BootstrapStatus {
  isInitialized: boolean;
  portalTitle: string;
  brandName: string;
  defaultLocale: string;
  tfaMode: string;
  logoUrl?: string;
  timezoneName?: string;
  allowExternalShare?: boolean;
  allowMemberInvitations?: boolean;
  cspAllowedOrigins?: string[];
}

export interface UserProfile {
  id: string;
  username: string;
  phone?: string;
  email: string;
  displayName: string;
  portalType: PortalUserType;
  status: string;
  activationStatus: string;
  quotaBytes: number;
  avatarColor: string;
  avatarDataUrl?: string;
  isTotpEnabled: boolean;
  capabilities: PortalCapabilities;
  createdAt: string;
  updatedAt: string;
}

export interface LoginResult {
  requiresTfa: boolean;
  tfaChallengeToken?: string;
  requiresTfaSetup?: boolean;
  tfaSetupToken?: string;
  otpAuthUri?: string;
  secretBase32?: string;
  backupCodes?: string[];
  accessToken?: string;
  sessionId?: string;
  expiresAt?: string;
  isDowngradedToUser?: boolean;
  user?: UserProfile;
}

export interface BreadcrumbNode {
  id: string;
  title: string;
  folderType: string;
  level: number;
  canCreateContent?: boolean;
}

export interface FolderEntry {
  id: string;
  parentId?: string;
  folderType: string;
  rootFolderType: string;
  rootRoomId?: string;
  rootRoomType?: string;
  locationPath?: string;
  ownerId: string;
  updatedBy?: string;
  title: string;
  description: string;
  foldersCount: number;
  filesCount: number;
  usedBytes: number;
  isFavorite: boolean;
  isPinned?: boolean;
  logoColor?: string;
  coverImageUrl?: string;
  effectiveRole: ShareRole;
  capabilities: EntryCapabilities;
  createdAt: string;
  updatedAt: string;
}

export interface FileEntry {
  id: string;
  folderId: string;
  rootFolderType: string;
  rootRoomId?: string;
  rootRoomType?: string;
  locationPath?: string;
  ownerId: string;
  updatedBy?: string;
  title: string;
  ext: string;
  mimeType: string;
  componentKind: "writer" | "et" | "wpp" | "pdf" | "binary";
  currentVersion: number;
  versionGroup: number;
  sizeBytes: number;
  blobSha256: string;
  isFavorite: boolean;
  isTemplate: boolean;
  isLocked?: boolean;
  lockedBy?: string;
  isCustomFilter?: boolean;
  isSkipped?: boolean;
  isFormFillingStarted?: boolean;
  formTemplateFileId?: string;
  shareLinkToken?: string;
  shareRequiresPassword?: boolean;
  effectiveRole: ShareRole;
  capabilities: EntryCapabilities;
  createdAt: string;
  updatedAt: string;
}

export interface FolderListing {
  currentFolder?: FolderEntry;
  breadcrumbs: BreadcrumbNode[];
  folders: FolderEntry[];
  files: FileEntry[];
}

export interface FileVersionRecord {
  fileId: string;
  version: number;
  versionGroup: number;
  isCurrent: boolean;
  sizeBytes: number;
  blobSha256: string;
  comment: string;
  createdBy: string;
  createdAt: string;
}

export interface LinkOptions {
  title: string;
  isInternal: boolean;
  hasPassword: boolean;
  expiresAt?: string;
  isDenyDownload: boolean;
}

export interface ExternalLinkRecord {
  id: string;
  entryType: "folder" | "file";
  entryId: string;
  isPrimary: boolean;
  linkToken: string;
  shareRole: ShareRole;
  options: LinkOptions;
  grantedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubjectGrantDetail {
  id: string;
  subjectType: "user" | "group";
  subjectId: string;
  displayName: string;
  account: string;
  avatarColor: string;
  shareRole: ShareRole;
  updatedAt: string;
}

export interface RoomInviteLinkRecord {
  roomId: string;
  linkToken: string;
  shareRole: ShareRole;
  options: {
    maxUseCount: number;
    currentUseCount: number;
    expiresAt?: string;
  };
}

export interface MetadataFieldOption {
  id: string;
  label: string;
}

export interface MetadataFieldDef {
  id: string;
  templateId: string;
  name: string;
  description: string;
  fieldType: "string" | "date" | "number" | "single_choice" | "multi_choice";
  options: MetadataFieldOption[];
  sortOrder: number;
}

export interface MetadataTemplateDef {
  id: string;
  name: string;
  description: string;
  isVisible: boolean;
  fields: MetadataFieldDef[];
  createdAt: string;
}

export interface EntryMetadataBundle {
  templateId: string;
  templateName: string;
  isCascade: boolean;
  sourceFolderId?: string;
  fields: MetadataFieldDef[];
  values: Record<string, string | number | string[]>;
}

export interface RoomGroupRecord {
  id: string;
  name: string;
  icon: string;
  sectionKind: "rooms" | "forms";
  roomIds: string[];
  createdAt: string;
}

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  additions: string[];
}

export interface RoomLifetimeConfig {
  enabled: boolean;
  periodDays: number;
}

export interface RoomSettingsView {
  roomId: string;
  title: string;
  description: string;
  roomType: string;
  ownerId: string;
  logoColor: string;
  coverImageUrl?: string;
  quotaBytes: number;
  isDenyDownload: boolean;
  isPinned: boolean;
  watermark?: WatermarkConfig;
  lifetime?: RoomLifetimeConfig;
}

export interface VDRIndexedEntry {
  indexNumber: string;
  entryType: "folder" | "file";
  entryId: string;
  title: string;
  sizeBytes: number;
}

export interface ReorderItemSpec {
  entryType: "folder" | "file";
  entryId: string;
  sortOrder: number;
}

export interface AsyncOperationRecord {
  id: string;
  opType: string;
  status: "created" | "pending" | "queued" | "running" | "completed" | "failed" | "cancelled";
  progress: number;
  resultUrl: string;
  errorText: string;
  isConsumed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkUploadTaskView {
  id: string;
  fileName: string;
  progressPercent: number;
  status: "uploading" | "completed" | "failed" | "cancelled";
  errorMessage?: string;
  onCancel?: () => void;
}

export interface EditorPermissions {
  edit: boolean;
  download: boolean;
  print: boolean;
  copy: boolean;
  review: boolean;
  comment: boolean;
  fillForms: boolean;
  modifyFilter: boolean;
  modifyContentControl: boolean;
  protect: boolean;
}

export interface EditorOpenConfig {
  fileId: string;
  folderId?: string;
  canCreateInFolder?: boolean;
  isSubmitOnly?: boolean;
  title: string;
  ext?: string;
  mimeType?: string;
  sizeBytes?: number;
  updatedAt?: string;
  componentKind: "writer" | "et" | "wpp" | "pdf" | "binary";
  currentVersion: number;
  versionGroup: number;
  docKey: string;
  docSubmitKey?: string;
  mode: "edit" | "view";
  isQuotaDegradedReadOnly: boolean;
  isLocked?: boolean;
  lockedBy?: string;
  isLockedByOther: boolean;
  isCustomFilterMode: boolean;
  watermarkText?: string;
  permissions: EditorPermissions;
}
