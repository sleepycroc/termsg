# termsg

termsg puts your messengers (KakaoTalk, Instagram, Discord, Slack, SMS/iMessage and email) into one terminal UI.
Output stacks up line by line like a coding-agent TUI, and a single input line at the bottom sends messages,
picks chats and runs `/` commands.

## Development

Requires [Bun](https://bun.sh) 1.4.2.

```sh
bun install
bun run start --help   # run the CLI
bun run start --demo   # try the terminal UI with demo chats
bun run check          # lint, format check, typecheck and tests
bun run fmt            # format the code
```

PR evidence for the terminal UI: `bun scripts/qa/terminal-capture.ts --out <dir> --line /카톡 -- bun src/main.ts --demo`
runs the command in a real PTY, types each `--line`, and writes `terminal.png` and `terminal.txt`.

Git conventions: [docs/contributing/git](docs/contributing/git/)
