---
name: fcp-rough-cut
description: Build rough cuts, remove silence, animate and retime clips, and add B-roll, markers, or subtitles to Final Cut Pro timelines via FCP AI Kit.
---

1. Ask for an exported FCPXML file or FCPXML bundle, the target project, and the edit intent if any is missing.
2. Run `fcp_inspect_timeline` and identify the project index and primary storyline item indices. Use `fcp_list_assets` to check media paths when needed.
3. For silence removal, preview with `fcp_detect_silence` and confirm the threshold, minimum duration, and padding against the edit intent. Use `fcp_remove_silence` for an automated pass.
4. Use `fcp_extract_rough_cut` for a keep list or `fcp_cut_and_trim` for a batch of edits. Batch operation indices refer to the state after the previous operation. Use seconds from the visible clip start for clip-relative ranges and seconds from project start for project-relative ranges.
5. Use `fcp_set_speed` with a rate or source-duration segments, then inspect the updated project timing before timed overlays or animation. Use `fcp_animate_clips` for presets or custom keyframes timed from each clip's visible start.
6. Add B-roll with `fcp_add_broll` at project-relative seconds. Use a free positive lane and keep lane 1 available for subtitles when needed. Add markers, subtitles, or transitions with their dedicated tools.
7. Use each output path as the next input. Save to a new file unless the editor has asked for an in-place edit. Run `fcp_validate_fcpxml` and inspect the result before calling `fcp_import_to_fcp`. Report output paths, validation warnings, and edits that need review.
8. Use live controls when explicitly requested. Use `fcp_live_status` first, and have the editor verify the active timeline and selection before keyboard-driven edits.
