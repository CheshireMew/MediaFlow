from backend.utils.subtitle_parser import SubtitleParser


def test_vtt_conversion_preserves_adjacent_cues_without_blank_lines(tmp_path):
    vtt_path = tmp_path / "adjacent.vtt"
    vtt_path.write_bytes((
        "WEBVTT\r\n\r\n"
        "00:01.000 --> 00:02.000\r\nFirst line\r\n"
        "00:03.000 --> 00:04.000 align:start\r\nSecond line\r\n"
    ).encode("utf-8"))
    converted = SubtitleParser.process_vtt_file(vtt_path)
    assert converted is not None
    segments = SubtitleParser.parse_srt(converted.read_text(encoding="utf-8"))
    assert [(segment.start, segment.end, segment.text) for segment in segments] == [
        (1.0, 2.0, "First line"),
        (3.0, 4.0, "Second line"),
    ]


def test_clean_subtitles_skips_digits(tmp_path):
    """
    Test BUG: Subtitle text that is just a digit gets skipped.
    """
    vtt_content = """WEBVTT

1
00:00:01.000 --> 00:00:02.000
123

2
00:00:03.000 --> 00:00:04.000
Normal Text
"""
    vtt_path = tmp_path / "test.vtt"
    vtt_path.write_text(vtt_content, encoding='utf-8')
    
    SubtitleParser.process_vtt_file(vtt_path)
    
    srt_path = tmp_path / "test.srt"
    assert srt_path.exists()
    srt_content = srt_path.read_text(encoding='utf-8')
    
    # Check if '123' is in the SRT. 
    # Current BUG: it will be skipped because of line.isdigit() check.
    assert "123" in srt_content, "Subtitle text '123' was incorrectly skipped"

def test_clean_subtitles_missing_hours(tmp_path):
    """
    Test BUG: Timestamps without hours (MM:SS.mmm) are skipped.
    """
    vtt_content = """WEBVTT

00:01.000 --> 00:02.000
Short Video Text
"""
    vtt_path = tmp_path / "short.vtt"
    vtt_path.write_text(vtt_content, encoding='utf-8')
    
    SubtitleParser.process_vtt_file(vtt_path)
    
    srt_path = tmp_path / "short.srt"
    assert srt_path.exists()
    srt_content = srt_path.read_text(encoding='utf-8')
    
    assert "00:00:01,000" in srt_content or "00:01,000" in srt_content
    assert "Short Video Text" in srt_content
