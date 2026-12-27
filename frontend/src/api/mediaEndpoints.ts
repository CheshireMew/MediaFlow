import { request } from "./http";
import type {
  AnalyzeResult,
  GlossaryTerm,
  GlossaryDeleteResponse,
  TranscribeSegmentRequest,
  TranscribeSegmentResponse,
  TranslationRequest,
  ImmediateTranslationResponse,
} from "../types/api";

export const mediaEndpoints = {
  transcribeSegment: (payload: TranscribeSegmentRequest, options?: { signal?: AbortSignal }) => {
    return request<TranscribeSegmentResponse>("/transcribe/segment", {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }, 1_800_000);
  },

  translateSegments: (payload: TranslationRequest, options?: { signal?: AbortSignal }) => {
    return request<ImmediateTranslationResponse>("/translate/segment", {
      method: "POST",
      body: JSON.stringify(payload),
      signal: options?.signal,
    }, 1_800_000);
  },

  analyzeUrl: (url: string) => {
    return request<AnalyzeResult>("/analyze/", {
      method: "POST",
      body: JSON.stringify({ url }),
    }, 90_000);
  },

  listGlossaryTerms: () => {
    return request<GlossaryTerm[]>("/glossary/");
  },

  addGlossaryTerm: (term: {
    source: string;
    target: string;
    note?: string;
    category?: string;
  }) => {
    return request<GlossaryTerm>("/glossary/", {
      method: "POST",
      body: JSON.stringify(term),
    });
  },

  deleteGlossaryTerm: (termId: string) => {
    return request<GlossaryDeleteResponse>(`/glossary/${termId}`, {
      method: "DELETE",
    });
  },
};
