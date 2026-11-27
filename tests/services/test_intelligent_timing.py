import math

import pytest
from pydantic import ValidationError

from backend.models.subtitle_contracts import SubtitleSegment
from backend.services.translator.intelligent_timing import map_intelligent_timing
from backend.services.translator.translation_models import IntelligentTranslationResponse


@pytest.mark.parametrize("fraction", [-.5, 0, 1.5, math.nan, math.inf])
def test_intelligent_response_rejects_invalid_time_fractions(fraction):
    with pytest.raises(ValidationError):
        IntelligentTranslationResponse.model_validate({"segments": [{"text": "translation", "time_percentage": fraction}]})


@pytest.mark.parametrize("segments", [[], [{"text": "   ", "time_percentage": 1}]])
def test_intelligent_response_requires_nonempty_translation(segments):
    with pytest.raises(ValidationError):
        IntelligentTranslationResponse.model_validate({"segments": segments})


def test_intelligent_timeline_rounding_is_positive_contiguous_and_bounded():
    response = IntelligentTranslationResponse.model_validate({"segments": [
        {"text": str(index), "time_percentage": fraction} for index, fraction in enumerate([.00001, .5, .49999])
    ]})
    source = [SubtitleSegment(id="1", start=2, end=2.004, text="source")]
    segments = map_intelligent_timing(response, source, "English")
    assert segments[0].start == 2 and segments[-1].end == 2.004
    assert all(segment.end > segment.start for segment in segments)
    assert all(first.end == second.start for first, second in zip(segments, segments[1:]))
    with pytest.raises(ValueError, match="Too many"):
        map_intelligent_timing(response, [SubtitleSegment(id="1", start=0, end=.001, text="short")], "English")
