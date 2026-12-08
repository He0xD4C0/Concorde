<!--
  Built-in skill. Name and description are registered in code at
  packages/core/src/plugin/skill.ts. The body below becomes the skill's
  content.
-->

# Report a Concorde Issue

Use this skill when the user wants to report a Concorde issue or bug. Your job
is to turn the user's problem into a useful report with standard
diagnostics plus the context needed to reproduce and resolve it.

## Workflow

1. Check the behavior against the bundled Concorde guide.
2. Collect the standard diagnostics below and ask only for missing reproduction details.
3. Prepare the report and give it to the user to share through their support channel.

## Standard Diagnostics

The runtime diagnostics snapshot at the end of this skill already has most of
these values. Use them, and only run commands for values it marks unavailable or
that the user says differ, for example when the bug is in another install.

Collect these values when possible:

- Concorde version: run `concorde --version`.
- Client: the TUI, the desktop app, `concorde run`, the web app, or a server
  started with `concorde serve`.
- Model and provider: the provider and model ID in use when the problem
  happened, if the problem involves a model.
- Operating system: run `uname -a` on Unix-like systems, or `ver` on Windows.
- Terminal: inspect `$TERM`, `$TERM_PROGRAM`, `$COLORTERM`, and any obvious
  terminal app context the user provides.
- Shell: inspect `$SHELL` on Unix-like systems, or `%COMSPEC%`/`$ComSpec` on
  Windows when relevant.
- Install/channel context: include whether this appears to be local, dev, beta,
  or release if the version output or environment reveals it.
- Active plugins: the snapshot lists plugins from opencode config only. Also
  check `plugins` in `~/.config/opencode/cli.json` for terminal plugins, and
  local plugin files under `.opencode/plugin/` or `.opencode/plugins/`. Record
  plugin names and versions, and note if plugin status could not be determined.

If a diagnostic command fails, include `Unavailable` with the reason instead of
guessing.

## Logs

On desktop, use Help > Export logs. For a standalone Core, check the log directory
in the diagnostics snapshot. Include only the lines around the failure. Redact
private paths or credentials before sharing.

## User-Specific Context

Capture the details that make the issue actionable:

- What the user was trying to do.
- What happened.
- What the user expected to happen.
- Reproduction steps, ideally minimal and numbered.
- Relevant logs, stack traces, screenshots, terminal output, or config snippets.
- Whether the issue is reproducible consistently, intermittently, or only once.
- Recent changes that may be related, such as updating Concorde, changing
  config, installing a plugin, changing terminal, or switching workspace.
- Workarounds tried and whether they helped.

Include only what helps someone reproduce or fix the bug. Issues are public.
Redact tokens, API keys, authorization headers, private URLs, usernames in paths,
and project-specific confidential data unless the user explicitly says it is
safe. Do not include prompts, conversation text, or file contents unless they are
needed to reproduce the bug and the user agrees.

## Issue Format

Use this exact structure unless the repository issue template requires
otherwise:

```markdown
## Summary

<!-- One or two sentences describing the bug and impact. -->

## Environment

- Concorde version: <!-- value or Unavailable: reason -->
- Client: <!-- TUI, desktop, run, web, or serve -->
- Model and provider: <!-- provider/model, or Not relevant -->
- OS: <!-- value or Unavailable: reason -->
- Terminal: <!-- value or Unavailable: reason -->
- Shell: <!-- value or Unavailable: reason -->
- Install/channel: <!-- value or Unavailable: reason -->
- Active plugins: <!-- list, none found, or Unavailable: reason -->

## Reproduction

1. <!-- step -->
2. <!-- step -->
3. <!-- step -->

## Expected Behavior

<!-- What should have happened. -->

## Actual Behavior

<!-- What happened instead. Include exact errors when available. -->

## Additional Context

<!-- Log excerpt, config snippets, screenshots, frequency, workarounds, related issues. -->
```

Keep the title short and searchable. Prefer the form:

```text
<area>: <specific failure or symptom>
```

Examples: `tui: skills dialog crashes outside location provider`,
`cli: local service config writes release filename`.
