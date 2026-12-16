/**
 * Renders captured terminal bytes with xterm.js in a headless WebView. Each segment is written
 * after resizing the terminal to its size, so a capture can include a window resize.
 */

const PADDING_PX = 12;

export interface Segment {
  readonly cols: number;
  readonly rows: number;
  readonly bytes: Uint8Array;
}

export interface Rendered {
  readonly png: Blob;
  readonly text: string;
}

function page(): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/xterm.css"><script src="/xterm.js"></script>
<style>html,body{margin:0;background:#1e1e1e}#t{display:inline-block;padding:${PADDING_PX}px}</style>
</head><body><div id="t"></div></body></html>`;
}

export interface RenderOptions {
  /**
   * Show the scrollback too: the bytes are written again into a terminal as tall as the whole
   * buffer, so nothing scrolls off. xterm.js does not pull scrollback into view when it grows.
   */
  readonly fullHeight?: boolean;
}

function writeScript(segments: readonly Segment[], { fullHeight = false }: RenderOptions): string {
  const data = segments.map(({ cols, rows, bytes }) => ({
    cols,
    rows,
    base64: Buffer.from(bytes).toString("base64"),
  }));
  return `(async () => {
    const segments = ${JSON.stringify(data)};
    const replay = async (rowsOf) => {
      window.term?.dispose();
      const first = segments[0];
      window.term = new Terminal({ cols: first.cols, rows: rowsOf(first), fontSize: 14,
        scrollback: 10000, allowProposedApi: true,
        fontFamily: 'Menlo, "Apple SD Gothic Neo", monospace',
        theme: { background: "#1e1e1e" } });
      term.open(document.getElementById("t"));
      await document.fonts.ready;
      for (const s of segments) {
        term.resize(s.cols, rowsOf(s));
        await new Promise((done) => term.write(Uint8Array.fromBase64(s.base64), done));
      }
    };
    await replay((s) => s.rows);
    if (${String(fullHeight)}) {
      const tall = Math.max(term.rows, term.buffer.active.length);
      await replay(() => tall);
    }
    await new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)));
  })()`;
}

export async function render(
  segments: readonly Segment[],
  options: RenderOptions = {},
): Promise<Rendered> {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: {
      "/": new Response(page(), { headers: { "content-type": "text/html; charset=utf-8" } }),
      "/xterm.js": new Response(
        Bun.file(Bun.resolveSync("@xterm/xterm/lib/xterm.js", import.meta.dir)),
      ),
      "/xterm.css": new Response(
        Bun.file(Bun.resolveSync("@xterm/xterm/css/xterm.css", import.meta.dir)),
      ),
    },
  });
  const load = async (view: Bun.WebView) => {
    await view.navigate(server.url.href);
    await view.evaluate(writeScript(segments, options));
  };
  try {
    const size = await (async () => {
      await using probe = new Bun.WebView({ width: 2000, height: 4000 });
      await load(probe);
      return await probe.evaluate<{ width: number; height: number }>(
        `(() => { const r = document.getElementById("t").getBoundingClientRect();
          return { width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`,
      );
    })();
    await using view = new Bun.WebView(size);
    await load(view);
    const text = await view.evaluate<string>(
      `(() => { const b = term.buffer.active; const out = [];
        for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
        return out.join("\\n").trimEnd(); })()`,
    );
    return { png: await view.screenshot(), text };
  } finally {
    await server.stop(true);
  }
}
