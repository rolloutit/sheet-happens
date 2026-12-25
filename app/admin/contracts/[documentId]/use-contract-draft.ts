"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ContractLanguage } from "@/src/lib/contracts";
import type { ContractForEditing, ContractTexts } from "@/src/server/contracts";
import { saveContractAction } from "../actions";

export type Draft = {
  content: ContractTexts;
  issuedOn: string;
  checkLanguage: ContractLanguage | null;
};
export type SaveState = {
  status: "saved" | "unsaved" | "saving" | "failed" | "conflict";
  message?: string;
};

const AUTOSAVE_DELAY = 1000;

const draftOf = ({ content, issuedOn, checkLanguage }: Draft): Draft => ({
  content,
  issuedOn,
  checkLanguage,
});
const fromContract = (contract: ContractForEditing) =>
  draftOf({
    content: contract.content,
    issuedOn: contract.values.issuedOn,
    checkLanguage: contract.checkLanguage,
  });

/**
 * The text being edited, saved by itself a second after the last change. Saves go one after the
 * other, each from the revision the one before it made, so a slow one can never win over a later one.
 */
export function useContractDraft(contract: ContractForEditing) {
  const documentId = contract.id;
  const [draft, setDraft] = useState<Draft>(() => fromContract(contract));
  const [save, setSave] = useState<SaveState>({ status: "saved" });
  const latest = useRef(draft);
  const revision = useRef(contract.revision);
  const dirty = useRef(false);
  const blocked = useRef(false);
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Resolves when everything typed so far is stored, or with false when it cannot be. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    while (running.current) await running.current;
    if (blocked.current) return false;
    if (!dirty.current) return true;

    dirty.current = false;
    setSave({ status: "saving" });
    const attempt = saveContractAction({
      documentId,
      revision: revision.current,
      ...latest.current,
    })
      .catch(() => null)
      .then((result) => {
        running.current = null;
        if (result?.status === "success") {
          revision.current = result.data.revision;
          setSave({ status: dirty.current ? "unsaved" : "saved" });
          return true;
        }
        dirty.current = true;
        // Saving again would put this copy over somebody else's.
        blocked.current = result?.code === "conflict";
        setSave({
          status: blocked.current ? "conflict" : "failed",
          message: result?.message,
        });
        return false;
      });
    running.current = attempt;
    return attempt;
  }, [documentId]);

  const change = useCallback(
    (part: Partial<Draft>) => {
      latest.current = { ...latest.current, ...part };
      dirty.current = true;
      setDraft(latest.current);
      if (blocked.current) return;
      setSave({ status: "unsaved" });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_DELAY);
    },
    [flush],
  );

  /** Takes over what the server has now, dropping what is on the screen. */
  const reset = useCallback((next: ContractForEditing) => {
    if (timer.current) clearTimeout(timer.current);
    latest.current = fromContract(next);
    revision.current = next.revision;
    dirty.current = false;
    blocked.current = false;
    setDraft(latest.current);
    setSave({ status: "saved" });
  }, []);

  /** For a draft that is about to be deleted. */
  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    dirty.current = false;
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current || running.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      // Leaving within the app: the last second of typing is still on its way.
      if (dirty.current) void flush();
    };
  }, [flush]);

  const getRevision = useCallback(() => revision.current, []);

  return { draft, save, change, flush, reset, stop, getRevision };
}
