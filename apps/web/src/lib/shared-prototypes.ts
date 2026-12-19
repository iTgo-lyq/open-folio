import type { PrototypesIndex } from "./model.ts";

export type SharedPrototypes = {
  snapshotId: string;
  capturedAt: string;
  projectName: string;
  integrationBranch: string;
  docBranch: string;
  docCommit: string | null;
  prototypes: PrototypesIndex;
  spacePath?: string;
  refreshed?: boolean;
};
