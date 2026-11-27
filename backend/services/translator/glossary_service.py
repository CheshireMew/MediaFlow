import json
import threading
import uuid
from pathlib import Path
from typing import List, Optional

from loguru import logger

from backend.config import settings
from backend.models.application_errors import ApplicationError
from backend.models.glossary_contracts import GlossaryTerm
from backend.utils.atomic_files import write_json_atomic


class GlossaryService:
    def __init__(self, file_path: Path | None = None):
        self._file_path = file_path or settings.USER_DATA_DIR / "glossary.json"
        self._lock = threading.RLock()
        # One-way upgrade for non-Electron entry points. The old file is retained
        # as recovery evidence; every subsequent read and write uses only the new path.
        legacy = settings.RUNTIME_DIR / "data" / "glossary.json"
        if file_path is None and not self._file_path.exists() and legacy.is_file():
            self._save_terms(self._read_terms(legacy))
        self.terms: List[GlossaryTerm] = self._load_terms()

    def _load_terms(self) -> List[GlossaryTerm]:
        if not self._file_path.exists():
            return []
        return self._read_terms(self._file_path)

    @staticmethod
    def _read_terms(path: Path) -> List[GlossaryTerm]:
        try:
            with path.open("r", encoding="utf-8") as f:
                data = json.load(f)
                if not isinstance(data, list):
                    raise ValueError("Glossary must contain a list of terms")
                return [GlossaryTerm(**item) for item in data]
        except Exception as exc:
            raise ApplicationError(
                "The glossary could not be read. Its original file has been preserved.",
                code="glossary_read_failed",
            ) from exc

    def _save_terms(self, terms: List[GlossaryTerm]):
        try:
            write_json_atomic(self._file_path, [term.model_dump(mode="json") for term in terms], checkpoint=None)
        except Exception as exc:
            raise ApplicationError(
                "The glossary could not be saved. No changes were committed; please retry.",
                code="glossary_save_failed",
            ) from exc

    def list_terms(self) -> List[GlossaryTerm]:
        with self._lock:
            return [term.model_copy(deep=True) for term in self.terms]

    def add_term(self, source: str, target: str, note: Optional[str] = None, category: str = "general") -> GlossaryTerm:
        term = GlossaryTerm(
            id=str(uuid.uuid4()),
            source=source,
            target=target,
            note=note,
            category=category
        )
        with self._lock:
            next_terms = [*self.terms, term]
            self._save_terms(next_terms)
            self.terms = next_terms
        logger.info(f"Added glossary term: {source} -> {target}")
        return term.model_copy(deep=True)

    def update_term(self, term_id: str, updates: dict) -> Optional[GlossaryTerm]:
        with self._lock:
            for index, term in enumerate(self.terms):
                if term.id == term_id:
                    updated = GlossaryTerm.model_validate({**term.model_dump(), **updates, "id": term_id})
                    next_terms = list(self.terms)
                    next_terms[index] = updated
                    self._save_terms(next_terms)
                    self.terms = next_terms
                    return updated.model_copy(deep=True)
        return None

    def delete_term(self, term_id: str) -> bool:
        with self._lock:
            next_terms = [term for term in self.terms if term.id != term_id]
            if len(next_terms) < len(self.terms):
                self._save_terms(next_terms)
                self.terms = next_terms
                return True
        return False

    def get_relevant_terms(self, text: str) -> List[GlossaryTerm]:
        """
        Simple keyword matching to find terms relevant to the provided text.
        Case-insensitive matching.
        """
        relevant = []
        text_lower = text.lower()
        for term in self.list_terms():
            if term.source.lower() in text_lower:
                relevant.append(term)
        return relevant

