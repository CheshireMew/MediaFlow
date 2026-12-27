import {
  DEFAULT_TRANSLATION_TARGET_LANGUAGE,
  TRANSLATION_TARGET_LANGUAGES,
} from "../../contracts/generatedTranslationTargetLanguages";
import type { TranslationTargetLanguage } from "../../contracts/generatedTranslationTargetLanguages";

export {
  DEFAULT_TRANSLATION_TARGET_LANGUAGE,
  TRANSLATION_TARGET_LANGUAGES,
};
export type { TranslationTargetLanguage };

const TRANSLATION_TARGET_LANGUAGE_VALUES = new Set<string>(
  TRANSLATION_TARGET_LANGUAGES.map(({ value }) => value),
);

export function isTranslationTargetLanguage(
  value: unknown,
): value is TranslationTargetLanguage {
  return typeof value === "string" && TRANSLATION_TARGET_LANGUAGE_VALUES.has(value);
}

export function normalizeTranslationTargetLanguage(
  value: unknown,
): TranslationTargetLanguage {
  return isTranslationTargetLanguage(value)
    ? value
    : DEFAULT_TRANSLATION_TARGET_LANGUAGE;
}

export function getTranslationTargetLanguageSuffix(
  targetLanguage: TranslationTargetLanguage,
): string {
  return TRANSLATION_TARGET_LANGUAGES.find(({ value }) => value === targetLanguage)!.suffix;
}

export function getTranslationTargetLanguageBySuffix(
  suffix: string,
): TranslationTargetLanguage | null {
  return TRANSLATION_TARGET_LANGUAGES.find((language) => language.suffix === suffix)
    ?.value ?? null;
}

export function parseTranslationStem(stem: string) {
  const version = stem.match(/ \(\d+\)$/)?.[0] ?? "";
  const base = stem.slice(0, stem.length - version.length);
  const upper = base.toUpperCase();
  const language = TRANSLATION_TARGET_LANGUAGES.find(({ suffix }) => upper.endsWith(suffix.toUpperCase()));
  const suffix = language?.suffix ?? (upper.endsWith("_PR") ? "_PR" : "");
  return {
    language: language?.value ?? null,
    sourceStem: suffix ? base.slice(0, -suffix.length) + version : stem,
  };
}

export function getTranslationTargetLanguageFromPath(path?: string | null): TranslationTargetLanguage | null {
  return path ? parseTranslationStem(path.replace(/\.(srt|vtt|ass|ssa)$/i, "")).language : null;
}
