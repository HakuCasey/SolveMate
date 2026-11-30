import { useCallback, useState } from "react";
import type {
  ReadingSelection,
  MaterialLocation,
  ReadingProgress,
} from "@solvemate/contracts";
import {
  updateReadingDocument,
  updateReadingContextPages,
  updateReadingPosition,
  rememberReadingLocation,
  type ReadingChange,
  type ReadingDocumentState,
  type ReadingPositionState,
  type ReadingState,
} from "./state";

/** 阅读现场由应用层持有，阅读器卸载只释放 DOM 和 PDF 渲染资源。 */
export function useReadingState(initial?: ReadingState) {
  const [state, setState] = useState<ReadingState>(
    initial
      ? { ...initial, contextPages: initial.contextPages ?? {} }
      : {
          positions: {},
          documents: {},
          references: {},
          contextPages: {},
        },
  );
  const updatePosition = useCallback(
    (key: string, change: ReadingChange<ReadingPositionState>) =>
      setState((previous) => updateReadingPosition(previous, key, change)),
    [],
  );
  const updateDocument = useCallback(
    (key: string, change: ReadingChange<ReadingDocumentState>) =>
      setState((previous) => updateReadingDocument(previous, key, change)),
    [],
  );
  const updateContextPages = useCallback(
    (key: string, pages: number[] | null) =>
      setState((previous) => updateReadingContextPages(previous, key, pages)),
    [],
  );
  const rememberLocation = useCallback(
    (location: ReadingSelection | MaterialLocation) =>
      setState((previous) => rememberReadingLocation(previous, location)),
    [],
  );
  const restoreProgress = useCallback((progress: ReadingProgress) => {
    setState((previous) => ({
      ...previous,
      positions: { ...progress.positions, ...previous.positions },
      documents: { ...progress.documents, ...previous.documents },
    }));
  }, []);
  return {
    state,
    updatePosition,
    updateDocument,
    updateContextPages,
    rememberLocation,
    restoreProgress,
  };
}
