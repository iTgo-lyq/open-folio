import { createHash } from "node:crypto";

/** @param {{providerId: string, instanceId: string, repositoryId: string}} repository */
export function repositoryKey({ providerId, instanceId, repositoryId }) {
  return createHash("sha256")
    .update(JSON.stringify([providerId, instanceId, repositoryId]))
    .digest("hex");
}
