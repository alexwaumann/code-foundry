import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { AudioLines, FileAudio, FileVideo, Folder, Maximize, Minimize, Pause, Play, TriangleAlert, Volume1, Volume2, VolumeX } from "@cf/icons";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Slider, Tip } from "@cf/ui";
import { useDraft, useSharedPreference } from "@cf/view";
import { errorOutcome, formatTime, initialPlayer, mediaDetails, player, playbackOf, playerKeyAction, PLAYBACK, RATES, rateLabel, rangesOf, SEEK_STEP, toggledMute, VOLUME_STEP, withVolume } from "../media.js";
import { homeShort } from "../paths.js";
import { State } from "../states.js";
import { open } from "../useAct.js";
/** Where a paused video is put to show its first frame: WebKit paints it black until it decodes one, which loading only the metadata stops short of. */
const FIRST_FRAME = 0.001;
/** Volume, mute and speed, one choice for every tab of the viewer. */
function usePlayback() {
    const [saved, save] = useSharedPreference("playback", PLAYBACK);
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
function Player({ file, content, onDetails, onBroken, onRetry, onProblem }) {
    const video = file.media === "video";
    const url = content.url;
    const [state, dispatch] = useReducer(player, initialPlayer);
    const media = useRef(null);
    const [root, setRoot] = useState(null);
    // Where to go on once the next address's metadata is in.
    const resume = useRef(null);
    // Where the reader was when the tab was last drawn: Refresh and a hidden tab go back there, paused.
    const [left, setLeft] = useDraft("at", 0);
    const leftAt = useRef(left);
    // The address the player asked another for: when that one fails too, it is not asked again.
    const asked = useRef("");
    const drag = useRef(null);
    const [playback, change] = usePlayback();
    const fullscreen = useFullscreen(root);
    const canFullscreen = video && fullscreen.available;
    useEffect(() => {
        const el = media.current;
        if (!el || !url)
            return;
        if (resume.current === null && el.readyState >= HTMLMediaElement.HAVE_METADATA)
            resume.current = { at: el.currentTime, play: !el.paused };
        el.src = url;
        dispatch({ type: "source" });
    }, [url]);
    // Gone (the tab closed or hidden, or Refresh): stop, let go of the connection, and keep the place.
    useEffect(() => {
        const el = media.current;
        return () => {
            if (!el)
                return;
            if (el.readyState >= HTMLMediaElement.HAVE_METADATA && !el.ended)
                setLeft(el.currentTime);
            el.pause();
            el.removeAttribute("src");
            el.load();
        };
    }, [setLeft]);
    useEffect(() => {
        const el = media.current;
        if (!el)
            return;
        el.volume = playback.volume;
        el.muted = playback.muted;
        // A load puts playbackRate back to the default, so both.
        el.defaultPlaybackRate = playback.rate;
        el.playbackRate = playback.rate;
    }, [playback.volume, playback.muted, playback.rate]);
    useEffect(() => {
        if (state.facts)
            onDetails(mediaDetails(state.facts));
    }, [state.facts, onDetails]);
    const toggle = useCallback(() => {
        const el = media.current;
        if (!el?.getAttribute("src"))
            return;
        if (el.paused || el.ended)
            el.play().catch(() => undefined);
        else
            el.pause();
    }, []);
    const seekBy = (delta) => {
        const el = media.current;
        if (!el || !Number.isFinite(el.duration))
            return;
        const t = Math.min(el.duration, Math.max(0, el.currentTime + delta));
        el.currentTime = t;
        dispatch({ type: "seek", time: t });
    };
    const actions = {
        toggle,
        back: () => seekBy(-SEEK_STEP),
        forward: () => seekBy(SEEK_STEP),
        louder: () => change((p) => withVolume(p, p.volume + VOLUME_STEP)),
        quieter: () => change((p) => withVolume(p, p.volume - VOLUME_STEP)),
        mute: () => change(toggledMute),
        fullscreen: fullscreen.toggle,
    };
    const onKey = (e) => {
        const action = playerKeyAction(e.nativeEvent, canFullscreen);
        if (action === null)
            return;
        e.preventDefault();
        e.stopPropagation();
        actions[action]();
    };
    const onScrub = (v) => {
        const el = media.current;
        if (!el)
            return;
        if (drag.current === null) {
            drag.current = { play: !el.paused };
            el.pause();
        }
        dispatch({ type: "scrub", value: v });
        // The frame follows the thumb; audio seeks once, at the end.
        if (video) {
            if (typeof el.fastSeek === "function")
                el.fastSeek(v);
            else
                el.currentTime = v;
        }
    };
    const onScrubEnd = (v) => {
        const el = media.current;
        const was = drag.current;
        drag.current = null;
        if (!el)
            return;
        el.currentTime = v;
        dispatch({ type: "scrub", value: v });
        dispatch({ type: "scrubEnd" });
        if (was?.play)
            el.play().catch(() => undefined);
    };
    const events = {
        onLoadedMetadata: (e) => {
            const el = e.currentTarget;
            const r = resume.current ?? (leftAt.current > 0 ? { at: leftAt.current, play: false } : null);
            resume.current = null;
            leftAt.current = 0;
            if (r) {
                el.currentTime = Number.isFinite(el.duration) ? Math.min(r.at, el.duration) : r.at;
                if (r.play)
                    el.play().catch(() => undefined);
            }
            const v = el instanceof HTMLVideoElement ? el : null;
            if (!r && v && el.currentTime === 0)
                el.currentTime = FIRST_FRAME;
            dispatch({ type: "meta", facts: { duration: el.duration, width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0 } });
            dispatch({ type: "time", time: el.currentTime, ranges: rangesOf(el.buffered) });
        },
        onDurationChange: (e) => dispatch({ type: "duration", duration: e.currentTarget.duration }),
        onTimeUpdate: (e) => dispatch({ type: "time", time: e.currentTarget.currentTime, ranges: rangesOf(e.currentTarget.buffered) }),
        onProgress: (e) => dispatch({ type: "progress", ranges: rangesOf(e.currentTarget.buffered) }),
        onPlay: () => dispatch({ type: "play" }),
        onPause: () => dispatch({ type: "pause" }),
        onEnded: () => dispatch({ type: "ended" }),
        onError: (e) => {
            const el = e.currentTarget;
            // Only the address on the element now: letting go (src taken away) reports an error too.
            if (!el.getAttribute("src"))
                return;
            const outcome = errorOutcome(state.fresh, el.error?.code ?? 0);
            if (outcome === "ignore")
                return;
            if (outcome === "again" && asked.current !== url) {
                asked.current = url;
                resume.current ??= { at: state.time, play: state.playing };
                onBroken();
                return;
            }
            dispatch({ type: outcome === "unplayable" ? "unplayable" : "failed" });
        },
    };
    const reveal = _jsxs(Button, { size: "sm", variant: "outline", onClick: () => void open.finder(file.path).then((r) => { if (!r.ok)
            onProblem(r.error); }), children: [_jsx(Folder, {}), "Open in Finder"] });
    const blocked = state.status === "unplayable" || state.status === "failed";
    const what = video ? "video" : "audio";
    return _jsxs("div", { ref: setRoot, className: "player", tabIndex: 0, "data-kind": file.media, "data-status": state.status, "data-playing": state.playing || undefined, onKeyDown: onKey, children: [state.status === "unplayable" && _jsx(State, { icon: video ? FileVideo : FileAudio, title: `This ${what} format cannot be played here`, detail: homeShort(file.path, file.outsideHome), children: reveal }), state.status === "failed" && _jsx(State, { icon: TriangleAlert, title: `Cannot play the ${what}`, detail: "The connection to Code Foundry dropped while loading the file.", children: _jsxs("div", { className: "actions", children: [_jsx(Button, { size: "sm", variant: "outline", onClick: onRetry, children: "Retry" }), reveal] }) }), _jsx("div", { className: "stage", hidden: blocked, onClick: video ? toggle : undefined, children: video
                    ? _jsx("video", { ref: (el) => void (media.current = el), preload: "metadata", playsInline: true, "aria-label": file.path, ...events })
                    : _jsxs(_Fragment, { children: [_jsx("audio", { ref: (el) => void (media.current = el), preload: "metadata", "aria-label": file.path, ...events }), _jsx("div", { className: "tile", "data-playing": state.playing || undefined, children: _jsx(AudioLines, {}) }), _jsx("p", { className: "text-title", children: file.path.slice(file.path.lastIndexOf("/") + 1) })] }) }), !blocked && _jsx(Controls, { state: state, playback: playback, change: change, onToggle: toggle, onScrub: onScrub, onScrubEnd: onScrubEnd, onKey: onKey, fullscreen: canFullscreen ? fullscreen : null, portal: fullscreen.active ? root : null })] });
}
function Controls({ state, playback, change, onToggle, onScrub, onScrubEnd, onKey, fullscreen, portal }) {
    const duration = state.facts?.duration ?? Number.NaN;
    const known = Number.isFinite(duration) && duration > 0;
    const time = state.scrub ?? state.time;
    const pct = (x) => known ? Math.min(100, Math.max(0, x / duration * 100)) : 0;
    const silent = playback.muted || playback.volume === 0;
    const Speaker = silent ? VolumeX : playback.volume < 0.5 ? Volume1 : Volume2;
    const [dragging, setDragging] = useState(false);
    return _jsxs("div", { className: "controls", children: [_jsx(Tip, { label: state.playing ? "Pause" : "Play", children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": state.playing ? "Pause" : "Play", onClick: onToggle, children: state.playing ? _jsx(Pause, { className: "filled" }) : _jsx(Play, { className: "filled" }) }) }), _jsx("span", { className: "clock text-caption-sm", children: formatTime(time) }), _jsxs("div", { className: "scrubber", children: [_jsx("div", { className: "buffered", children: _jsx("div", { style: { width: `${pct(state.buffered)}%` } }) }), _jsx(Slider, { value: [Math.min(time, known ? duration : 0)], max: known ? duration : 1, step: 0.01, disabled: !known, thumbLabel: "Seek", trackClassName: "track", rangeClassName: "range", thumbClassName: "thumb", onValueChange: ([v]) => { if (v !== undefined)
                            onScrub(v); }, onValueCommit: ([v]) => { if (v !== undefined)
                            onScrubEnd(v); }, onKeyDown: onKey })] }), _jsx("span", { className: "clock text-caption-sm", children: known ? formatTime(duration) : "--:--" }), _jsxs(DropdownMenu, { modal: false, children: [_jsx(Tip, { label: "Playback speed", children: _jsx(DropdownMenuTrigger, { asChild: true, children: _jsx(Button, { variant: "ghost", size: "xs", className: "speed", "aria-label": `Playback speed ${rateLabel(playback.rate)}`, children: rateLabel(playback.rate) }) }) }), _jsx(DropdownMenuContent, { container: portal, side: "top", align: "end", children: _jsx(DropdownMenuRadioGroup, { value: String(playback.rate), onValueChange: (v) => {
                                const rate = RATES.find((r) => String(r) === v);
                                if (rate !== undefined)
                                    change((p) => ({ ...p, rate }));
                            }, children: RATES.map((r) => _jsx(DropdownMenuRadioItem, { value: String(r), children: rateLabel(r) }, r)) }) })] }), _jsxs("div", { className: "volume", "data-open": dragging || undefined, children: [_jsx(Tip, { label: silent ? "Unmute" : "Mute", children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": silent ? "Unmute" : "Mute", "aria-pressed": silent, onClick: () => change(toggledMute), children: _jsx(Speaker, {}) }) }), _jsx("div", { className: "volume-slider", children: _jsx(Slider, { value: [silent ? 0 : playback.volume], max: 1, step: 0.05, thumbLabel: "Volume", trackClassName: "track", rangeClassName: "range", thumbClassName: "thumb", onValueChange: ([v]) => { setDragging(true); if (v !== undefined)
                                change((p) => withVolume(p, v)); }, onValueCommit: () => setDragging(false) }) })] }), fullscreen && _jsx(Tip, { label: fullscreen.active ? "Exit full screen" : "Full screen", children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": fullscreen.active ? "Exit full screen" : "Full screen", onClick: fullscreen.toggle, children: fullscreen.active ? _jsx(Minimize, {}) : _jsx(Maximize, {}) }) })] });
}
/** The player in full screen, and the toggle. A refusal (no press first, the frame's policy) leaves things as they were. */
function useFullscreen(el) {
    const [available] = useState(fullscreenAllowed);
    const [active, setActive] = useState(false);
    useEffect(() => {
        const changed = () => setActive(el !== null && document.fullscreenElement === el);
        document.addEventListener("fullscreenchange", changed);
        return () => document.removeEventListener("fullscreenchange", changed);
    }, [el]);
    const toggle = useCallback(() => {
        if (!el)
            return;
        if (document.fullscreenElement === el)
            document.exitFullscreen().catch(() => undefined);
        else
            el.requestFullscreen().catch(() => undefined);
    }, [el]);
    return { available, active, toggle };
}
export const video = { id: "video", read: "address", shows: (file) => file.media === "video", fills: true, editor: false, Body: Player };
export const audio = { ...video, id: "audio", shows: (file) => file.media === "audio" };
