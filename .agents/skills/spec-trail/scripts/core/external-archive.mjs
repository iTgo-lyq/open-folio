import { recordsAt } from "./repository.mjs";
import { closedRecord } from "./routing.mjs";
import { validateChange } from "./state-schema.mjs";
import { parseTaskOrder } from "./task-order.mjs";
import { verifyDocumentPreviews } from "../prototype/hooks.mjs";

export function externalArchive(documents, id, records = recordsAt(documents, documents.commit, id), codeGit) {
  const rows = records.filter((record) => record.id === id);
  const record = rows[0];
  const state = record?.state;
  if (rows.length !== 1 || record.error || !record.archived || state?.id !== id ||
      validateChange(state).length || !closedRecord(state, record.directory) || !state.closure.archive.codeCommit ||
      (state.size === "xlarge" ? !state.children?.length : !Object.keys(state.tasks).length))
    throw Error("Change " + id + " requires a valid completed document archive with a fixed code commit.");
  const live = documents.git(["ls-tree", documents.commit, "--", "changes/" + id]);
  if (live) throw Error("Change " + id + " has a live directory alongside its archive.");
  let plan;
  if (state.size === "medium" || state.size === "large")
    plan = documents.git(["show", documents.commit + ":" + record.directory + "/plan.md"]);
  if (!["valid", "not-applicable"].includes(parseTaskOrder(state, plan).status))
    throw Error("Change " + id + " has an invalid archived Plan.");
  verifyDocumentPreviews(documents, record, codeGit);
  return record;
}
