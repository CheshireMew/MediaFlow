from dataclasses import dataclass
from typing import List, Optional

from pydantic import BaseModel, Field, field_validator

from backend.models.subtitle_contracts import SubtitleSegment


class ProviderUnavailable(RuntimeError):
    """A service failure cannot be repaired by changing the input format."""


class TranslatorSegment(BaseModel):
    id: str = Field(..., description="Original subtitle ID - must match input exactly")
    source_text: str = Field(..., description="Original source subtitle text - must match input exactly")
    text: str = Field(..., description="Translated text")


class IntelligentSegment(BaseModel):
    """Segment for intelligent mode (N-to-M mapping)."""

    text: str = Field(..., min_length=1, description="Translated and potentially merged/split text")
    time_percentage: float = Field(..., gt=0, le=1, allow_inf_nan=False,
                                   description="Positive fraction of the total time block, up to 1.0")

    @field_validator("text")
    @classmethod
    def require_text(cls, value):
        if not value.strip():
            raise ValueError("Translated text must not be empty")
        return value


class TranslationResponse(BaseModel):
    """Standard 1-to-1 translation response."""

    segments: List[TranslatorSegment] = Field(..., description="Translated segments - count and IDs MUST match input exactly")


class IntelligentTranslationResponse(BaseModel):
    """Intelligent N-to-M translation response."""

    segments: List[IntelligentSegment] = Field(..., min_length=1, description="List of semantic segments. Number of segments can differ from input.")


@dataclass
class TranslationOutcome:
    segments: List[SubtitleSegment]
    cacheable: bool


@dataclass(frozen=True)
class TranslationBatch:
    index: int
    segments: List[SubtitleSegment]
    context_before: Optional[List[SubtitleSegment]]
