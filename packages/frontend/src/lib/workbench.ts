import type { LibraryEntry, Workbench } from "@curate-ai/shared";

const when = (e: LibraryEntry): string => e.lastReadAt ?? e.savedAt;

/**
 * Builds the desk from the library alone. Used while the server has no /workbench endpoint:
 * what needs reading history (days read, last highlight, which pages are read) is left out, not invented.
 */
export function workbenchFromLibrary(entries: LibraryEntry[]): Workbench {
  const reading = entries.filter((e) => e.status === "reading").sort((a, b) => when(b).localeCompare(when(a)));
  const [first, ...rest] = reading;
  return {
    resume: first
      ? { documentId: first.documentId, title: first.title, authors: [], percent: first.percent, pagesRead: [], pageCount: null, lastPage: null, lastHighlight: null }
      : null,
    alsoOpen: rest.slice(0, 5).map((e) => ({ documentId: e.documentId, title: e.title, percent: e.percent })),
    counts: {
      unread: entries.filter((e) => e.status === "unread").length,
      reading: reading.length,
      finished: entries.filter((e) => e.status === "finished").length,
    },
    minutesPerDay: [],
    streakDays: 0,
    olderNote: null,
  };
}
