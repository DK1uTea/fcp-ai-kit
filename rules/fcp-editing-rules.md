# Final Cut Pro editing rules

- Work from FCPXML first. Use `fcp_inspect_timeline` instead of loading raw XML into the conversation.
- Use zero-based project and primary storyline indices. Batch related edits and keep intermediate output paths.
- Use `fcp_set_speed` before edits that depend on project timing. Use clip-relative seconds for `fcp_animate_clips` keyframes and project-relative seconds for `fcp_add_broll` placements.
- Choose a free B-roll lane. The subtitle tool uses lane 1. B-roll audio is muted by default.
- Use the source timeline as a reference, and request in-place edits only with the editor's approval.
- Validate before import. Review missing media, timing warnings, and references on the target Mac.
- Leave final pacing, transition choice, audio mixing, and visual polish to the editor.
