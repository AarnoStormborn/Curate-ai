import { useCallback, useEffect, useState } from "react";
import type { Annotation, AnnotationInput } from "@curate-ai/shared";
import { createAnnotation, deleteAnnotation, fetchAnnotations, updateAnnotation } from "../api.js";

export interface Notes {
  items: Annotation[];
  loading: boolean;
  /** Last failed action, shown by the panel. */
  error: string | null;
  add: (input: Omit<AnnotationInput, "documentId">) => Promise<Annotation | null>;
  edit: (id: string, patch: { bodyMd?: string; color?: string }) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export function useAnnotations(docId: string): Notes {
  const [items, setItems] = useState<Annotation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    fetchAnnotations(docId, ctl.signal)
      .then(setItems)
      .catch((e: unknown) => { if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't load notes."); })
      .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    return () => ctl.abort();
  }, [docId]);

  const fail = (what: string): null => { setError(`Couldn't ${what}. Try again.`); return null; };

  const add = useCallback(async (input: Omit<AnnotationInput, "documentId">) => {
    setError(null);
    try {
      const a = await createAnnotation({ ...input, documentId: docId });
      setItems((xs) => [...xs, a]);
      return a;
    } catch { return fail("save that"); }
  }, [docId]);

  const edit = useCallback(async (id: string, patch: { bodyMd?: string; color?: string }) => {
    setError(null);
    try {
      const a = await updateAnnotation(id, patch);
      setItems((xs) => xs.map((x) => (x.id === id ? a : x)));
    } catch { fail("update that"); }
  }, []);

  const remove = useCallback(async (id: string) => {
    setError(null);
    try {
      await deleteAnnotation(id);
      setItems((xs) => xs.filter((x) => x.id !== id && x.parentId !== id));
    } catch { fail("delete that"); }
  }, []);

  return { items, loading, error, add, edit, remove };
}
