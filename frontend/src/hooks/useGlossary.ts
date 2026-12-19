import { useTranslatorStore } from "../stores/translatorStore";
import { glossaryService } from "../services/domain";
import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useRef, useState } from "react";

export const useGlossary = () => {
  const { glossary, setGlossary } = useTranslatorStore(useShallow((state) => ({
    glossary: state.glossary,
    setGlossary: state.setGlossary,
  })));

  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const requestId = useRef(0);
  const inFlight = useRef<ReturnType<typeof glossaryService.listTerms> | null>(null);
  const readGlossary = useCallback(async (reusePending = false) => {
    const request = ++requestId.current;
    setLoading(true);
    setLoadFailed(false);
    const read = reusePending && inFlight.current ? inFlight.current : glossaryService.listTerms();
    inFlight.current = read;
    try {
      const terms = await read;
      if (request === requestId.current) setGlossary(terms);
    } catch {
      if (request === requestId.current) setLoadFailed(true);
    } finally {
      if (inFlight.current === read) inFlight.current = null;
      if (request === requestId.current) setLoading(false);
    }
  }, [setGlossary]);
  const refreshGlossary = useCallback(() => readGlossary(), [readGlossary]);

  useEffect(() => {
    void readGlossary(true);
    return () => { requestId.current += 1; };
  }, [readGlossary]);

  const addTerm = async (source: string, target: string) => {
    await glossaryService.addTerm({ source, target });
    await refreshGlossary();
  };

  const deleteTerm = async (id: string) => {
    await glossaryService.deleteTerm(id);
    await refreshGlossary();
  };

  return {
    glossary,
    loading,
    loadFailed,
    refreshGlossary,
    addTerm,
    deleteTerm,
  };
};
