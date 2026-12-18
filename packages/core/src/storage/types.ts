export interface MediaCredentialStatus {
  configured: boolean;
  missingKeys: string[];
  invalidKeys: string[];
  primaryEnvPath: string;
  hint?: string;
}

export interface MediaObjectInfo {
  key: string;
  url: string;
  size: number;
  contentType?: string;
  etag?: string;
  lastModified?: string;
}

export interface MediaUploadOptions {
  key: string;
  body: Uint8Array;
  contentType: string;
  overwrite: boolean;
}

export interface MediaStorageAdapter {
  readonly provider: string;
  checkCredentials(): MediaCredentialStatus;
  publicUrlFor(key: string): string;
  upload(opts: MediaUploadOptions): Promise<MediaObjectInfo>;
  info(key: string): Promise<MediaObjectInfo | null>;
  list(prefix: string): Promise<MediaObjectInfo[]>;
}
