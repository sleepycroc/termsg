import { Static, Text, useApp } from "ink";
import { useEffect, useSyncExternalStore } from "react";
import { assertNever } from "../core/types.ts";
import { InputLine } from "./InputLine.tsx";
import type { Line, Session } from "./session.ts";

function LineView({ line }: { readonly line: Line }) {
  switch (line.tone) {
    case "plain":
      return <Text>{line.text}</Text>;
    case "heading":
      return <Text bold>{line.text}</Text>;
    case "dim":
      return <Text dimColor>{line.text}</Text>;
    case "input":
      return <Text color="cyan">{line.text}</Text>;
    default:
      return assertNever(line.tone);
  }
}

export function App({ session }: { readonly session: Session }) {
  const snapshot = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot(),
  );
  const { exit } = useApp();

  useEffect(() => {
    if (snapshot.quit) exit();
  }, [snapshot.quit, exit]);

  return (
    <>
      <Static items={[...snapshot.lines]}>
        {(line) => <LineView key={line.id} line={line} />}
      </Static>
      {snapshot.loading ? <Text dimColor>불러오는 중…</Text> : null}
      <InputLine
        prompt={snapshot.prompt}
        row={snapshot.loading ? 1 : 0}
        onSubmit={(text) => session.submit(text)}
        onQuit={() => exit()}
      />
    </>
  );
}
