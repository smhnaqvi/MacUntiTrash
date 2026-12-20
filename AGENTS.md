# SpaceGlance design and implementation

Apply these instructions to product design and UI work in SpaceGlance. Keep unrelated engineering work scoped. Follow explicit user directions and preserve existing work. Respond in the user's language and keep app copy consistent with the existing English interface.

## Understand the task before drawing

- Identify who is using the screen, the question they need answered, their next action and a measurable sign of success. Inspect the current flow in the running app or an isolated fixture. Record friction with specific examples and distinguish observations from assumptions.
- For a redesign, use the relevant design skills at each stage. Use UI UX Designer for flows and critique, UI UX Pro Max for design exploration, frontend-design for UI implementation and Impeccable for visual refinement when available. Respect the existing React, TypeScript, Tauri and macOS architecture.
- Research before proposing a direction. Read the relevant Apple Human Interface Guidelines and inspect actual screenshots or demos of at least three relevant Mac products. Consider Finder, Disk Utility, System Settings, DaisyDisk, Raycast and CleanMyMac. Choose references for the task at hand. Search snippets alone do not count as visual research.
- Link each public source, describe the specific interaction or visual detail observed, explain what fits SpaceGlance and what to leave out. Be explicit about references you could not inspect. Keep private screenshots, code, paths and personal data local. Use synthetic examples for external research and mockups.

## Show the design before implementation

- For new screens and substantial redesigns, show at least two high-fidelity visual alternatives before changing product code. Use the same realistic data and window size so differences are easy to judge. Vary the interaction or information hierarchy. Color swaps and ASCII sketches alone are insufficient.
- Show the surrounding window, the primary task and the most difficult state. Explain interaction steps, discoverability, trade-offs, accessibility and implementation cost. Recommend one direction with a reason tied to the user goal. Wait for the user's visual choice before implementation unless they explicitly delegate it. Reuse an approved direction for routine refinements.
- For a whole-app redesign, map the main journeys and use one representative flow to validate the direction before extending it to the other screens. Keep the approved mockup available for comparison.

## Design for a Mac storage utility

- Aim for a distinctive, calm, crafted interface. Put originality into one useful detail such as how a storage comparison connects to the selected folder. Avoid repeated decorative cards, generic dashboard layouts, gratuitous gradients, oversized headings and ornamental motion.
- Use consistent semantic tokens for system type, spacing, alignment, separators, surfaces, color, focus and motion. Reuse components. Align comparable numbers and units, preserve useful path endings and make full paths accessible. Keep rows stable as selection and values change.
- Lead with the answer. Reveal technical explanations on demand. Use a dialog only when it serves the task. Keep related actions together and label them with their actual effect. Use restrained emphasis and clear everyday language.
- Keep folder size, scan coverage, total disk capacity and available space distinct. Show when results were captured. Preserve partial-scan warnings and read-only boundaries. Never promise reclaimed space from allocated bytes.
- For Scan Coverage, make it immediately clear which folder was measured, how much was counted and what was skipped. Compare an inline disclosure with a compact detail view. Treat zero skips, partial coverage, unavailable data and saved results separately. Keep volume-wide data in the disk overview unless needed for a specific decision.
- Preserve familiar Mac interactions, keyboard navigation, visible focus, focus return, VoiceOver names and reduced motion. Provide accessible alternatives to pointer-only actions. Never make a destructive operation the default action.

## Verify and refine

- Test in the background with isolated fixtures. Keep the user's focus, files, permissions and active sessions intact. Avoid uploading private material or invoking real Trash operations.
- Check the minimum window (680 × 420), default (960 × 680) and wide (1440 × 900) in light and dark appearances. Include long paths, mixed writing directions, large numbers, empty, loading, partial, error, disabled and saved states where relevant.
- Exercise actual pointer and keyboard flows, accessibility actions and screen-reader behavior when available. Check scrolling, clipping, layout shifts, contrast, text readability, action visibility and navigation latency. Use the project's existing test tools and verify the runner version.
- Capture real rendered screenshots, compare them against the chosen design, fix discrepancies and retest. Present before and after evidence. Report build results, observed visual behavior, measurements and unverified cases separately. Passing automated tests alone does not establish visual quality.
