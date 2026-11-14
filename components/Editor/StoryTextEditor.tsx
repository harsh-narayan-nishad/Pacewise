"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { documentToBookFiles } from "@/lib/flipreader/docToBook";
import { setPendingFiles } from "@/lib/flipreader/handoff";
import { EditorView } from "@/components/Editor/EditorView";
import { DocumentStore } from "@/lib/editor/persistence/DocumentStore";
import { EditorPrefsRepository } from "@/lib/editor/persistence/EditorPrefs";
import { PageSettings, RichDocument } from "@/lib/editor/model/RichDocument";
import { sessionManager } from "@/lib/session/composition";
import { createDefaultKeyValueStore } from "@/lib/session/storage/KeyValueStore";

export interface StoryTextEditorProps {
  /** Starting content; when omitted an unsaved draft for `draftSlot` is recovered. */
  initial?: RichDocument | null;
  draftSlot: string;
  onChange(doc: RichDocument): void;
  placeholder?: string;
  /** Only the page to write on, without the toolbars (see EditorView `bare`). */
  bare?: boolean;
  /** Show the "Book" button: opens the document in the flip book as pages (same as Apply in the flip book's editor). */
  bookButton?: boolean;
}

/**
 * Composition root of the text feature: builds the per-user DocumentStore
 * from the ACTIVE user's session namespace. `SessionBoundary` remounts the
 * tree on user change, so this is evaluated again for the new user — no
 * stale cross-user store can survive.
 */
export function StoryTextEditor({ bookButton, ...props }: StoryTextEditorProps): React.ReactElement {
  const router = useRouter();
  const deps = React.useMemo(() => {
    const kv = createDefaultKeyValueStore();
    const ns = sessionManager.active().namespace;
    return { store: new DocumentStore(kv, ns), prefs: new EditorPrefsRepository(kv, ns) };
  }, []);
  const sendToBook = React.useCallback(
    async (pageEl: HTMLElement, opts: { title: string; aspect: number; background?: string; page?: PageSettings }) => {
      const { files, docs } = await documentToBookFiles(pageEl, opts);
      if (files.length === 0) throw new Error("There is nothing to put in the book yet.");
      // the same hand-off the search bar's upload uses: the flip book opens straight onto these pages
      // (each page keeps its document content, so it can be edited again in the page preview)
      setPendingFiles(files, docs);
      router.push("/flipbook");
    },
    [router]
  );
  return <EditorView store={deps.store} prefsRepo={deps.prefs} {...props} onSendToBook={bookButton ? sendToBook : undefined} />;
}

/** The autosaved draft for a slot, if any (e.g. a page of the flip book being written when the page was refreshed). */
export function loadEditorDraft(slot: string): RichDocument | null {
  return new DocumentStore(createDefaultKeyValueStore(), sessionManager.active().namespace).loadDraft(slot);
}

/** Drops the autosaved draft for a slot (call after the story is created/saved). */
export function clearEditorDraft(slot: string): void {
  new DocumentStore(createDefaultKeyValueStore(), sessionManager.active().namespace).clearDraft(slot);
}
