import { api } from "./api";

/** The Builder keeps only the id of the draft you're working on in the browser. */
export const DRAFT_KEY = "embody-admin-draft";

/** Opens the Builder on a published app's edit draft (made from its live version when there is none). */
export async function openEditor(deploymentId: string) {
  const { draftId } = await api.edit(deploymentId);
  localStorage.setItem(DRAFT_KEY, draftId);
  window.location.hash = "#/builder";
}
