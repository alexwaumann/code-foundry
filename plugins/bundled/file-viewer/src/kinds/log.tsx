import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { useDraft, VirtualList } from "@cf/view";
import { ansiLine, type AnsiRun, type AnsiStyle } from "../ansi.js";
import { countLines } from "../format.js";
import { filterCount, logDoc, pieces, plainText, shows, type LevelFilter, type LogDoc } from "../logDoc.js";
import { DEBUG, ERROR, INFO, LEVEL_NAMES, TRACE, WARN } from "../logLine.js";
import { endsIn, type BodyProps, type Content, type ControlsProps, type Kind } from "./kind.js";

const css = ({ color, background, bold, dim, italic, underline }: AnsiStyle) => ({
  color, background, fontWeight: bold ? 600 : undefined, opacity: dim ? 0.7 : undefined,
  fontStyle: italic ? "italic" : undefined, textDecoration: underline ? "underline" : undefined,
});

const styled = (runs: readonly AnsiRun[]) => runs.map((run, k) => run.style ? <span key={k} style={css(run.style)}>{run.text}</span> : run.text);

/** How near the end still counts as being there, in CSS pixels. */
const NEAR = 24;

/** The filter's choices in their order. One shows when its level has lines. Error has fatal lines too. */
const FILTERS = [["all", "All"], [INFO, "Info"], [WARN, "Warn"], [ERROR, "Error"], [DEBUG, "Debug"], [TRACE, "Trace"]] as const;

/** One line. A `.log`'s has columns for its time and level, and its fields are dimmed. */
function Row({ doc, line }: { doc: LogDoc; line: number }) {
  const raw = doc.raw[line]!;
  if (!doc.structured) return <code>{styled(ansiLine(raw))}{"\n"}</code>;
  const view = doc.view(line);
  const level = (LEVEL_NAMES[doc.levels[line]!] ?? "").toLowerCase();
  const { time } = view;
  return <div className="log-row" data-level={level || undefined}>
    {doc.timeCols > 0 && <span className="log-time" style={{ width: `${doc.timeCols}ch` }}>
      {time && (time.short === time.full ? time.short : <Tip label={time.full}><span>{time.short}</span></Tip>)}
    </span>}
    {doc.leveled && <span className="log-level">{doc.own[line] ? LEVEL_NAMES[doc.levels[line]!] : ""}</span>}
    <code>{pieces(view, view.asWritten && raw !== view.text ? ansiLine(raw) : []).map((piece, k) =>
      piece.role || piece.run ? <span key={k} className={piece.role && `log-${piece.role}`} style={piece.run?.style && css(piece.run.style)}>{piece.text}</span> : piece.text)}{"\n"}</code>
  </div>;
}

/** What a row says, for ⌘F: what it draws. */
function rowText(doc: LogDoc, line: number): string {
  if (!doc.structured) return doc.plain[line]!;
  const view = doc.view(line);
  return [view.time?.short, doc.own[line] ? LEVEL_NAMES[doc.levels[line]!] : "", view.text.slice(view.from)].filter(Boolean).join(" ");
}

/** The last part of a file that something writes to. A reader at its end stays there, and one who
 * left it further up comes back to that place, which the app keeps. */
function Log({ content, wrap, onCopy, structured }: BodyProps & { structured: boolean }) {
  const doc = logDoc(content.text, structured);
  const [picked] = useDraft<LevelFilter>("level", "all");
  // A level that went with a new read leaves the filter on All.
  const filter = doc.leveled && filterCount(doc, picked) > 0 ? picked : "all";
  const keys = useMemo(() => doc.raw.flatMap((_, i) => shows(doc, i, filter) ? [String(i)] : []), [doc, filter]);
  useEffect(() => { onCopy(() => plainText(doc)); return () => onCopy(null); }, [doc, onCopy]);
  const [stays, setStays] = useDraft("atEnd", true);
  const atEnd = useRef(stays);
  const put = useRef(0);
  const look = () => {
    const now = innerHeight + scrollY >= document.documentElement.scrollHeight - NEAR;
    if (now !== atEnd.current) setStays(now);
    atEnd.current = now;
  };
  const end = () => {
    // Further up than it was put: the reader scrolled, and the event for it is still to come.
    if (scrollY < put.current) look();
    if (!atEnd.current) return;
    window.scrollTo(0, document.documentElement.scrollHeight);
    put.current = scrollY;
  };
  useLayoutEffect(end, [keys, wrap]);
  useEffect(() => {
    // Rows take their height once they are drawn, which moves the end.
    const sizes = new ResizeObserver(end);
    sizes.observe(document.body);
    addEventListener("scroll", look);
    return () => { sizes.disconnect(); removeEventListener("scroll", look); };
  }, []);
  return <>
    {!wrap && <div className="widest" aria-hidden="true"><Row doc={doc} line={doc.widest} /></div>}
    <div className="log-edge" />
    <VirtualList className={wrap ? "log wraps" : "log"} label="Log" items={keys} estimateSize={20}
      getText={(key) => rowText(doc, Number(key))} renderItem={(key) => <Row doc={doc} line={Number(key)} />} />
    <div className="log-edge" />
  </>;
}

/** The levels a `.log` has, with how many lines each, to show one of them. */
function Levels({ content }: ControlsProps) {
  const doc = logDoc(content.text, true);
  const [picked, setPicked] = useDraft<LevelFilter>("level", "all");
  if (!doc.leveled) return null;
  const filter = filterCount(doc, picked) > 0 ? picked : "all";
  return <RadioGroup variant="segmented" size="sm" aria-label="Show level" value={filter} onValueChange={setPicked}>
    {FILTERS.filter(([level]) => filterCount(doc, String(level)) > 0).map(([level, name]) =>
      <RadioGroupChoice key={level} value={String(level)}>{name}<span className="count">{/* Read as "Warn 2"; the choice's gap is what shows. */" " + filterCount(doc, String(level)).toLocaleString("en-US")}</span></RadioGroupChoice>)}
  </RadioGroup>;
}

const lines = ({ text, whole }: Content) => whole ? countLines(text) : `the last ${countLines(text)}`;

/** A `.log`: each line's time, level and fields, and terminal colours. */
export const log: Kind = { id: "log", look: "Rendered", read: "end", shows: endsIn("log"), wraps: true, meta: lines, Controls: Levels, controlsBelow: true,
  Body: (props) => <Log {...props} structured /> };

/** Terminal output that something writes to: its colours, and nothing in the text read as more. */
export const output: Kind = { id: "output", look: "Rendered", read: "end", shows: endsIn("out", "ansi"), wraps: true, meta: lines,
  Body: (props) => <Log {...props} structured={false} /> };

/** Terminal output kept in a text file: one with colours in it, found by them. */
export const terminal: Kind = { ...output, id: "terminal", read: "text", shows: () => false, meta: ({ text }) => countLines(text),
  sniff: (text, file) => text.includes("\x1b[") && /(?:^|\/)[^./]+$|\.te?xt$/i.test(file.path) };
