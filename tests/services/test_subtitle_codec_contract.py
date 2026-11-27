import math

import pytest

from backend.contracts import load_contract
from backend.models.subtitle_contracts import SubtitleSegment
from backend.utils.subtitle_codec import format_srt_time, parse_srt, serialize_srt
from backend.utils.subtitle_parser import SubtitleParser
from backend.utils.subtitle_writer import SubtitleWriter

CONTRACT = load_contract("subtitle-codec-contract.json")


@pytest.mark.parametrize("case", CONTRACT["timestamps"])
def test_timestamp_contract(case):
    assert format_srt_time(case["seconds"]) == case["expected"]
    assert SubtitleWriter.format_timestamp(case["seconds"]) == case["expected"]


@pytest.mark.parametrize("case", CONTRACT["parsing"], ids=lambda case: case["id"])
def test_parsing_contract(case):
    assert [segment.model_dump() for segment in parse_srt(case["input"])] == case["expected"]
    assert SubtitleParser.parse_srt(case["input"]) == parse_srt(case["input"])


def test_file_adapters_preserve_multiline_text_and_long_timestamps(tmp_path):
    case = CONTRACT["serialization"]
    segments = [SubtitleSegment.model_validate(segment) for segment in case["segments"]]
    assert serialize_srt(segments) == case["expected"]
    target = tmp_path / "long.srt"
    assert SubtitleWriter.save_srt(segments, str(target)) == str(target)
    assert target.read_text(encoding="utf-8") == case["expected"]
    assert [s.text for s in parse_srt(case["expected"])] == [s.text for s in segments]
    vtt = tmp_path / "sample.vtt"
    vtt.write_text(CONTRACT["parsing"][2]["input"], encoding="utf-8")
    converted = SubtitleParser.process_vtt_file(vtt)
    assert converted is not None
    assert [s.model_dump() for s in parse_srt(converted.read_text(encoding="utf-8"))] == CONTRACT["parsing"][2]["expected"]


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf])
def test_nonfinite_timestamp_is_rejected(value):
    with pytest.raises(ValueError, match="finite"):
        format_srt_time(value)
