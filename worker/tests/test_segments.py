from vial_worker.segments import TimeSegment, build_time_segments


def test_build_time_segments_for_10_min_video() -> None:
    segments = build_time_segments(600.0, segment_duration_seconds=120)
    assert segments == [
        TimeSegment(index=0, start_seconds=0.0, end_seconds=120.0),
        TimeSegment(index=1, start_seconds=120.0, end_seconds=240.0),
        TimeSegment(index=2, start_seconds=240.0, end_seconds=360.0),
        TimeSegment(index=3, start_seconds=360.0, end_seconds=480.0),
        TimeSegment(index=4, start_seconds=480.0, end_seconds=600.0),
    ]


def test_build_time_segments_with_remainder_and_unknown_duration() -> None:
    segments = build_time_segments(612.5, segment_duration_seconds=120)
    assert len(segments) == 6
    assert segments[-1] == TimeSegment(index=5, start_seconds=600.0, end_seconds=612.5)

    unknown = build_time_segments(None, segment_duration_seconds=120)
    assert unknown == [TimeSegment(index=0, start_seconds=0.0, end_seconds=None)]
