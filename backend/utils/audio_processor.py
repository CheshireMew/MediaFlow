"""Compatibility names for the focused audio services; no processing implementation."""
from backend.services.asr.audio_preparation import AsrAudioPreparer
from backend.services.audio_silence import SilenceAnalyzer
from backend.services.audio_slicing import AudioSlicer
from backend.services.video.media_prober import MediaProber


class AudioProcessor:
    get_audio_duration = staticmethod(MediaProber.get_duration)
    parse_silence_intervals = staticmethod(SilenceAnalyzer.parse_silence_intervals)
    _run_silence_detection = staticmethod(SilenceAnalyzer._run_silence_detection)
    detect_silence = staticmethod(SilenceAnalyzer.detect_silence)
    calculate_split_points = staticmethod(SilenceAnalyzer.calculate_split_points)
    split_audio_physically = staticmethod(AudioSlicer.split_audio_physically)
    build_audio_chunk_ranges = staticmethod(AudioSlicer.build_audio_chunk_ranges)
    decode_audio_range = staticmethod(AudioSlicer.decode_audio_range)
    extract_segment = staticmethod(AudioSlicer.extract_segment)
    prepare_for_transcription = staticmethod(AsrAudioPreparer.prepare_for_transcription)
    _measure_stereo_phase = staticmethod(AsrAudioPreparer._measure_stereo_phase)
    _is_strongly_antiphase = staticmethod(AsrAudioPreparer._is_strongly_antiphase)
