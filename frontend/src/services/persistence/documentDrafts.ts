const commits = new Set<() => void>();

export function registerDocumentDraft(commit: () => void) {
  commits.add(commit);
  return () => { commits.delete(commit); };
}

export function commitDocumentDrafts() {
  for (const commit of [...commits]) commit();
}
