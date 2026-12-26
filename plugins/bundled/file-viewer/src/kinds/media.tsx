import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { AudioLines, FileAudio, FileVideo, Folder, Maximize, Minimize, Pause, Play, TriangleAlert, Volume1, Volume2, VolumeX } from "@cf/icons";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Slider, Tip } from "@cf/ui";
import { useDraft, useSharedPreference } from "@cf/view";
import { errorOutcome, formatTime, initialPlayer, mediaDetails, player, playbackOf, playerKeyAction, PLAYBACK, RATES, rateLabel, rangesOf, SEEK_STEP, toggledMute, VOLUME_STEP, withVolume, type PlayerAction, type Playback } from "../media.js";
import { homeShort } from "../paths.js";
import { State } from "../states.js";
import { open } from "../useAct.js";
import type { BodyProps, Kind } from "./kind.js";

/** Where a paused video is put to show its first frame: WebKit paints it black until it decodes one, which loading only the metadata stops short of. */
const FIRST_FRAME = 0.001;

/** Volume, mute and speed, one choice for every tab of the viewer. */
function usePlayback(): [Playback, (change: (p: Playback) => Playback) => void] {
  const [saved, save] = useSharedPreference<Playback>("playback", PLAYBACK);
  const playback = playbackOf(saved);
  return [playback, useCallback((change) => save((p) => change(playbackOf(p))), [save])];
}

/** Whether the page may put an element in full screen: the frame it is in has to allow it. */
const fullscreenAllowed = () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";

/**
 * A video or audio file under our own controls, the same in every theme: play, the scrubber
 * with what is loaded, the time, speed, volume and full screen where the frame allows it, and
 * the keys for them while the keyboard is in the player. Two tabs of one file play on their
 * own; volume, mute and speed are shared. An address that ends (Code Foundry restarted) is
 * asked for again and it plays on from where it was; a file WebKit cannot decode says so.
 */
function Player({ file, content, onDetails, onBroken, onRetry, onProblem }: BodyProps) {
  const video = file.media === "video";
  const url = content.url;
  const [state, dispatch] = useReducer(player, initialPlayer);
  const media = useRef<HTMLMediaElement | null>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  // Where to go on once the next address's metadata is in.
  const resume = useRef<{ at: number; play: boolean } | null>(null);
  // Where the reader was when the tab was last drawn: Refresh and a hidden tab go back there, paused.
  const [left, setLeft] = useDraft<number>("at", 0);
  const leftAt = useRef(left);
  // The address the player asked another for: when that one fails too, it is not asked again.
  const asked = useRef("");
  const drag = useRef<{ play: boolean } | null>(null);
  const [playback, change] = usePlayback();
  const fullscreen = useFullscreen(root);
  const canFullscreen = video && fullscreen.available;

  useEffect(() => {
    const el = media.current;
    if (!el || !url) return;
    if (resume.current === null && el.readyState >= HTMLMediaElement.HAVE_METADATA) resume.current = { at: el.currentTime, play: !el.paused };
    el.src = url;
    dispatch({ type: "source" });
  }, [url]);

  // Gone (the tab closed or hidden, or Refresh): stop, let go of the connection, and keep the place.
  useEffect(() => {
    const el = media.current;
    return () => {
      if (!el) return;
      if (el.readyState >= HTMLMediaElement.HAVE_METADATA && !el.ended) setLeft(el.currentTime);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [setLeft]);

  useEffect(() => {
    const el = media.current;
    if (!el) return;
    el.volume = playback.volume;
    el.muted = playback.muted;
    // A load puts playbackRate back to the default, so both.
    el.defaultPlaybackRate = playback.rate;
    el.playbackRate = playback.rate;
  }, [playback.volume, playback.muted, playback.rate]);

  useEffect(() => {
    if (state.facts) onDetails(mediaDetails(state.facts));
  }, [state.facts, onDetails]);

  const toggle = useCallback(() => {
    const el = media.current;
    if (!el?.getAttribute("src")) return;
    if (el.paused || el.ended) el.play().catch(() => undefined);
    else el.pause();
  }, []);
  const seekBy = (delta: number) => {
    const el = media.current;
    if (!el || !Number.isFinite(el.duration)) return;
    const t = Math.min(el.duration, Math.max(0, el.currentTime + delta));
    el.currentTime = t;
    dispatch({ type: "seek", time: t });
  };
  const actions: Record<PlayerAction, () => void> = {
    toggle,
    back: () => seekBy(-SEEK_STEP),
    forward: () => seekBy(SEEK_STEP),
    louder: () => change((p) => withVolume(p, p.volume + VOLUME_STEP)),
    quieter: () => change((p) => withVolume(p, p.volume - VOLUME_STEP)),
    mute: () => change(toggledMute),
    fullscreen: fullscreen.toggle,
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const action = playerKeyAction(e.nativeEvent, canFullscreen);
    if (action === null) return;
    e.preventDefault();
    e.stopPropagation();
    actions[action]();
  };

  const onScrub = (v: number) => {
    const el = media.current;
    if (!el) return;
    if (drag.current === null) {
      drag.current = { play: !el.paused };
      el.pause();
    }
    dispatch({ type: "scrub", value: v });
    // The frame follows the thumb; audio seeks once, at the end.
    if (video) {
      if (typeof el.fastSeek === "function") el.fastSeek(v);
      else el.currentTime = v;
    }
  };
  const onScrubEnd = (v: number) => {
    const el = media.current;
    const was = drag.current;
    drag.current = null;
    if (!el) return;
    el.currentTime = v;
    dispatch({ type: "scrub", value: v });
    dispatch({ type: "scrubEnd" });
    if (was?.play) el.play().catch(() => undefined);
  };

  const events = {
    onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget;
      const r = resume.current ?? (leftAt.current > 0 ? { at: leftAt.current, play: false } : null);
      resume.current = null;
      leftAt.current = 0;
      if (r) {
        el.currentTime = Number.isFinite(el.duration) ? Math.min(r.at, el.duration) : r.at;
        if (r.play) el.play().catch(() => undefined);
      }
      const v = el instanceof HTMLVideoElement ? el : null;
      if (!r && v && el.currentTime === 0) el.currentTime = FIRST_FRAME;
      dispatch({ type: "meta", facts: { duration: el.duration, width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0 } });
      dispatch({ type: "time", time: el.currentTime, ranges: rangesOf(el.buffered) });
    },
    onDurationChange: (e: SyntheticEvent<HTMLMediaElement>) => dispatch({ type: "duration", duration: e.currentTarget.duration }),
    onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => dispatch({ type: "time", time: e.currentTarget.currentTime, ranges: rangesOf(e.currentTarget.buffered) }),
    onProgress: (e: SyntheticEvent<HTMLMediaElement>) => dispatch({ type: "progress", ranges: rangesOf(e.currentTarget.buffered) }),
    onPlay: () => dispatch({ type: "play" }),
    onPause: () => dispatch({ type: "pause" }),
    onEnded: () => dispatch({ type: "ended" }),
    onError: (e: SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget;
      // Only the address on the element now: letting go (src taken away) reports an error too.
      if (!el.getAttribute("src")) return;
      const outcome = errorOutcome(state.fresh, el.error?.code ?? 0);
      if (outcome === "ignore") return;
      if (outcome === "again" && asked.current !== url) {
        asked.current = url;
        resume.current ??= { at: state.time, play: state.playing };
        onBroken();
        return;
      }
      dispatch({ type: outcome === "unplayable" ? "unplayable" : "failed" });
    },
  };

  const reveal = <Button size="sm" variant="outline" onClick={() => void open.finder(file.path).then((r) => { if (!r.ok) onProblem(r.error); })}><Folder />Open in Finder</Button>;
  const blocked = state.status === "unplayable" || state.status === "failed";
  const what = video ? "video" : "audio";

  return <div ref={setRoot} className="player" tabIndex={0} data-kind={file.media} data-status={state.status} data-playing={state.playing || undefined} onKeyDown={onKey}>
    {state.status === "unplayable" && <State icon={video ? FileVideo : FileAudio} title={`This ${what} format cannot be played here`} detail={homeShort(file.path, file.outsideHome)}>{reveal}</State>}
    {state.status === "failed" && <State icon={TriangleAlert} title={`Cannot play the ${what}`} detail="The connection to Code Foundry dropped while loading the file.">
      <div className="actions"><Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>{reveal}</div>
    </State>}
    <div className="stage" hidden={blocked} onClick={video ? toggle : undefined}>
      {video
        ? <video ref={(el) => void (media.current = el)} preload="metadata" playsInline aria-label={file.path} {...events} />
        : <>
          <audio ref={(el) => void (media.current = el)} preload="metadata" aria-label={file.path} {...events} />
          <div className="tile" data-playing={state.playing || undefined}><AudioLines /></div>
          <p className="text-title">{file.path.slice(file.path.lastIndexOf("/") + 1)}</p>
        </>}
    </div>
    {!blocked && <Controls state={state} playback={playback} change={change} onToggle={toggle} onScrub={onScrub} onScrubEnd={onScrubEnd} onKey={onKey}
      fullscreen={canFullscreen ? fullscreen : null} portal={fullscreen.active ? root : null} />}
  </div>;
}

interface ControlsProps {
  state: ReturnType<typeof player>;
  playback: Playback;
  change: (change: (p: Playback) => Playback) => void;
  onToggle: () => void;
  onScrub: (v: number) => void;
  onScrubEnd: (v: number) => void;
  /** The player's keys, for the scrubber: its Left and Right seek by the player's step. */
  onKey: (e: KeyboardEvent<HTMLElement>) => void;
  fullscreen: { active: boolean; toggle: () => void } | null;
  /** Where the speed menu goes: the player in full screen (nothing else is drawn then). */
  portal: HTMLElement | null;
}

function Controls({ state, playback, change, onToggle, onScrub, onScrubEnd, onKey, fullscreen, portal }: ControlsProps) {
  const duration = state.facts?.duration ?? Number.NaN;
  const known = Number.isFinite(duration) && duration > 0;
  const time = state.scrub ?? state.time;
  const pct = (x: number) => known ? Math.min(100, Math.max(0, x / duration * 100)) : 0;
  const silent = playback.muted || playback.volume === 0;
  const Speaker = silent ? VolumeX : playback.volume < 0.5 ? Volume1 : Volume2;
  const [dragging, setDragging] = useState(false);
  return <div className="controls">
    <Tip label={state.playing ? "Pause" : "Play"}>
      <Button variant="ghost" size="icon-xs" className="icon" aria-label={state.playing ? "Pause" : "Play"} onClick={onToggle}>{state.playing ? <Pause className="filled" /> : <Play className="filled" />}</Button>
    </Tip>
    <span className="clock text-caption-sm">{formatTime(time)}</span>
    <div className="scrubber">
      <div className="buffered"><div style={{ width: `${pct(state.buffered)}%` }} /></div>
      <Slider value={[Math.min(time, known ? duration : 0)]} max={known ? duration : 1} step={0.01} disabled={!known} thumbLabel="Seek"
        trackClassName="track" rangeClassName="range" thumbClassName="thumb"
        onValueChange={([v]) => { if (v !== undefined) onScrub(v); }} onValueCommit={([v]) => { if (v !== undefined) onScrubEnd(v); }} onKeyDown={onKey} />
    </div>
    <span className="clock text-caption-sm">{known ? formatTime(duration) : "--:--"}</span>
    <DropdownMenu modal={false}>
      <Tip label="Playback speed">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="xs" className="speed" aria-label={`Playback speed ${rateLabel(playback.rate)}`}>{rateLabel(playback.rate)}</Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent container={portal} side="top" align="end">
        <DropdownMenuRadioGroup value={String(playback.rate)} onValueChange={(v) => {
          const rate = RATES.find((r) => String(r) === v);
          if (rate !== undefined) change((p) => ({ ...p, rate }));
        }}>
          {RATES.map((r) => <DropdownMenuRadioItem key={r} value={String(r)}>{rateLabel(r)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    {/* The slider opens beside the speaker while the pointer or the keyboard is there, and through a drag. Inline, so that it works in full screen. */}
    <div className="volume" data-open={dragging || undefined}>
      <Tip label={silent ? "Unmute" : "Mute"}>
        <Button variant="ghost" size="icon-xs" className="icon" aria-label={silent ? "Unmute" : "Mute"} aria-pressed={silent} onClick={() => change(toggledMute)}><Speaker /></Button>
      </Tip>
      <div className="volume-slider">
        <Slider value={[silent ? 0 : playback.volume]} max={1} step={0.05} thumbLabel="Volume" trackClassName="track" rangeClassName="range" thumbClassName="thumb"
          onValueChange={([v]) => { setDragging(true); if (v !== undefined) change((p) => withVolume(p, v)); }} onValueCommit={() => setDragging(false)} />
      </div>
    </div>
    {fullscreen && <Tip label={fullscreen.active ? "Exit full screen" : "Full screen"}>
      <Button variant="ghost" size="icon-xs" className="icon" aria-label={fullscreen.active ? "Exit full screen" : "Full screen"} onClick={fullscreen.toggle}>{fullscreen.active ? <Minimize /> : <Maximize />}</Button>
    </Tip>}
  </div>;
}

/** The player in full screen, and the toggle. A refusal (no press first, the frame's policy) leaves things as they were. */
function useFullscreen(el: HTMLElement | null) {
  const [available] = useState(fullscreenAllowed);
  const [active, setActive] = useState(false);
  useEffect(() => {
    const changed = () => setActive(el !== null && document.fullscreenElement === el);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [el]);
  const toggle = useCallback(() => {
    if (!el) return;
    if (document.fullscreenElement === el) document.exitFullscreen().catch(() => undefined);
    else el.requestFullscreen().catch(() => undefined);
  }, [el]);
  return { available, active, toggle };
}

export const video: Kind = { id: "video", read: "address", shows: (file) => file.media === "video", fills: true, editor: false, Body: Player };
export const audio: Kind = { ...video, id: "audio", shows: (file) => file.media === "audio" };
