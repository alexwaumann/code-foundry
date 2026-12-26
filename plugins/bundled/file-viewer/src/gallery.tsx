import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement, type RefObject } from "react";
import { ArrowLeft, ImageOff } from "@cf/icons";
import { Tip } from "@cf/ui";
import { useFileUrl, type GalleryImage } from "@cf/view";
import { IconButton } from "./buttons.js";
import { followNav, framesNear, moveNav, singleKey, startNav, stripScroll } from "./galleryMoves.js";
import { freeThumb, loadThumb } from "./galleryThumb.js";
import { fileName } from "./paths.js";
import { State } from "./states.js";
import { REFUSED_HINT, refused, ThumbStore, type Thumb } from "./thumbs.js";

/** What names an image: its caption, else its file's name. */
const label = (image: GalleryImage) => image.caption || fileName(image.path);

/** A filmstrip frame's width and the gap between them, as in ui/style.css. */
const FILM_WIDTH = 64;
const FILM_GAP = 8;

/**
 * A Gallery tab: the images a thread or an artifact shows, as a grid that opens one image over a
 * filmstrip, as the app's own gallery does (gui/frontend/src/components/gallery). `open` is the
 * path the tab keeps, null for the grid. The page goes by index, so that the second of two copies
 * of one file is a place of its own; the path only says where to start, and where to go when
 * another than this page changes it.
 */
export function Gallery({ title, images, open, onOpen }: { title: string; images: readonly GalleryImage[]; open: string | null; onOpen: (path: string | null) => void }) {
  const paths = useMemo(() => images.map((image) => image.path), [images]);
  // The thumbnails live as long as the page's instance: another instance is other images.
  const store = useMemo(() => new ThumbStore(loadThumb, freeThumb), []);
  useEffect(() => () => { store.clear(); }, [store]);
  const [nav, setNav] = useState(() => startNav(paths, open));
  const next = followNav(nav, paths, open);
  if (next !== nav) setNav(next);
  const at = next.at;
  // The tile to bring into view and give the keyboard when the grid comes back, and where it was scrolled to.
  const [reveal, setReveal] = useState<number | null>(null);
  const offset = useRef(0);
  const go = (index: number | null) => {
    const path = index === null ? null : paths[index] ?? null;
    setNav((n) => moveNav(n, index, path));
    onOpen(path);
  };
  const show = (index: number) => go(index);
  if (images.length === 0) return <main className="fills"><State icon={ImageOff} title="No images" /></main>;
  if (at !== null && images[at]) {
    return <Single title={title} images={images} at={at} store={store} onMove={show} onClose={() => {
      setReveal(at);
      go(null);
    }} />;
  }
  return <Grid title={title} images={images} store={store} offset={offset} reveal={reveal} onOpen={(index) => {
    offset.current = window.scrollY;
    // An image opened by hand ends the last reveal, or a grid that comes back for another reason would replay it.
    setReveal(null);
    show(index);
  }} />;
}

/**
 * The images as tiles, as many columns as fit and two at least. The page scrolls; a tile holds
 * its thumbnail, and draws it, only while it is near the view, so that 200 of them hold a few
 * screens of pictures at a time. It comes back where it was, with the keyboard on the image
 * just seen.
 */
function Grid({ title, images, store, offset, reveal, onOpen }: { title: string; images: readonly GalleryImage[]; store: ThumbStore; offset: RefObject<number>; reveal: number | null; onOpen: (index: number) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    window.scrollTo(0, offset.current);
    if (reveal === null) return;
    const tile = list.current?.querySelector<HTMLElement>(`[data-index="${String(reveal)}"]`);
    tile?.scrollIntoView({ block: "nearest" });
    tile?.focus({ preventScroll: true });
  }, [offset, reveal]);
  return <main>
    {/* The tab has the title already. */}
    <p className="gallery-count text-caption">{images.length === 1 ? "1 image" : `${String(images.length)} images`}</p>
    <ul ref={list} className="gallery-grid" aria-label={title}>
      {images.map((image, i) => <Tile key={i} image={image} index={i} store={store} onOpen={onOpen} />)}
    </ul>
  </main>;
}

/** One tile: the image's thumbnail, opening it, over its caption. A failed tile names its file itself, so its line is only for a caption. */
function Tile({ image, index, store, onOpen }: { image: GalleryImage; index: number; store: ThumbStore; onOpen: (index: number) => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const near = useNear(box, "100% 0px");
  const thumb = useThumb(store, image.path, near);
  const name = label(image);
  const line = thumb.state === "failed" ? image.caption : name;
  return <li>
    <button ref={box} type="button" className="gallery-tile" data-index={index} data-state={thumb.state}
      aria-label={thumb.state === "failed" ? `${name}: ${thumb.reason}` : name} onClick={() => onOpen(index)}>
      <Face thumb={thumb} image={image} drawn={near} named />
    </button>
    {line && <Tip label={line} whenTruncated><p className="text-caption">{line}</p></Tip>}
  </li>;
}

/**
 * One image large over the filmstrip. It takes the keyboard when it opens and after every move,
 * from the box itself: a filmstrip button the arrows scroll away would take the keys with it.
 * Only while the page has the keyboard already: one that opens on an image after a re-open or
 * a reload leaves it where the user is.
 */
function Single({ title, images, at, store, onMove, onClose }: { title: string; images: readonly GalleryImage[]; at: number; store: ThumbStore; onMove: (index: number) => void; onClose: () => void }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => { if (document.hasFocus()) root.current?.focus({ preventScroll: true }); }, []);
  const move = (index: number) => {
    onMove(index);
    root.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const next = singleKey(e.key, at, images.length);
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (next === "grid") onClose();
    else move(next);
  };
  const image = images[at]!;
  const name = label(image);
  return <main className="fills gallery-single" ref={root} tabIndex={-1} onKeyDown={onKeyDown} aria-label={title}>
    <header><div className="row">
      <IconButton icon={ArrowLeft} label="Back to grid" onClick={onClose} />
      <Tip label={name} whenTruncated><strong className="text-body path">{name}</strong></Tip>
      <span className="text-caption-sm">{`${String(at + 1)} of ${String(images.length)}`}</span>
    </div></header>
    <Full key={image.path} image={image} store={store} />
    <Filmstrip images={images} at={at} store={store} onPick={move} />
  </main>;
}

/** The image at full size: the only full one the gallery holds. Its thumbnail stands in while it loads, so moving through images does not flash. */
function Full({ image, store }: { image: GalleryImage; store: ThumbStore }) {
  const address = useFileUrl({ path: image.path });
  const thumb = useThumb(store, image.path, true);
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (address.error || broken) {
    const hidden = refused(address.code, address.error);
    const title = thumb.state === "failed" && !hidden ? thumb.reason : broken ? "Cannot decode" : "Cannot read";
    return <State icon={ImageOff} title={title} detail={hidden ? `${String(address.error)}. ${REFUSED_HINT}.` : address.error || image.path} />;
  }
  return <div className="picture">
    {!loaded && thumb.state === "ready" && <img src={thumb.url} alt="" />}
    {address.data && <img src={address.data.url} alt={label(image)} hidden={!loaded} onLoad={() => setLoaded(true)}
      onError={() => { setBroken(true); address.onError(); }} />}
  </div>;
}

/**
 * The images in a row under the one showing, keeping that one in view. A frame draws its
 * thumbnail while it is within a strip's width of the view: the frames are all one size, so
 * which those are follows from where the strip is scrolled.
 */
function Filmstrip({ images, at, store, onPick }: { images: readonly GalleryImage[]; at: number; store: ThumbStore; onPick: (index: number) => void }) {
  const strip = useRef<HTMLOListElement>(null);
  const [view, setView] = useState({ scroll: 0, width: 0 });
  const measure = useCallback(() => {
    const el = strip.current;
    if (el) setView((v) => v.scroll === el.scrollLeft && v.width === el.clientWidth ? v : { scroll: el.scrollLeft, width: el.clientWidth });
  }, []);
  useLayoutEffect(() => {
    const el = strip.current;
    const frame = el?.querySelector<HTMLElement>(`[data-index="${String(at)}"]`);
    if (el && frame) el.scrollLeft = stripScroll(el.scrollLeft, el.clientWidth, frame.offsetLeft, frame.offsetWidth, FILM_GAP);
    measure();
  }, [at, measure]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, [measure]);
  const [first, last] = framesNear(view.scroll, view.width, FILM_WIDTH, FILM_GAP);
  return <ol ref={strip} className="gallery-strip" aria-label="Images" onScroll={measure}>
    {images.map((image, i) => <Frame key={i} image={image} index={i} current={i === at} near={i >= first && i <= last} store={store} onPick={onPick} />)}
  </ol>;
}

function Frame({ image, index, current, near, store, onPick }: { image: GalleryImage; index: number; current: boolean; near: boolean; store: ThumbStore; onPick: (index: number) => void }) {
  const drawn = near || current;
  const thumb = useThumb(store, image.path, drawn);
  const name = label(image);
  const button: ReactElement = <button type="button" className="gallery-frame" data-index={index} aria-label={name}
    aria-current={current || undefined} onClick={() => onPick(index)}><Face thumb={thumb} image={image} drawn={drawn} /></button>;
  // The one showing is named above it.
  return <li>{current ? button : <Tip label={name}>{button}</Tip>}</li>;
}

/** What fills a tile or a frame: the picture, nothing while it loads, or the failure. `named` says it in words, with the file's name, where there is room. */
function Face({ thumb, image, drawn, named = false }: { thumb: Thumb; image: GalleryImage; drawn: boolean; named?: boolean }) {
  if (thumb.state === "ready") return drawn ? <img src={thumb.url} alt="" decoding="async" draggable={false} /> : null;
  if (thumb.state === "loading") return null;
  return <span className="gallery-failed"><ImageOff aria-hidden />{named && <>
    <span className="name text-caption">{fileName(image.path)}</span>
    <span className="reason text-caption-sm">{thumb.reason}</span>
  </>}</span>;
}

/** The thumbnail of the image at path, held (and so loaded) while `wanted`. */
function useThumb(store: ThumbStore, path: string, wanted: boolean): Thumb {
  const subscribe = useCallback((listener: () => void) => store.subscribe(path, listener), [store, path]);
  const thumb = useSyncExternalStore(subscribe, () => store.peek(path));
  useEffect(() => wanted ? store.hold(path) : undefined, [store, path, wanted]);
  return thumb;
}

/**
 * Whether the element is in the page's view or `margin` from it. The document is the root by
 * name: the page is framed by another origin, and the view of an implicit root takes no margin there.
 */
function useNear(ref: RefObject<Element | null>, margin: string): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setNear(last.isIntersecting);
    }, { root: document, rootMargin: margin });
    seen.observe(el);
    return () => seen.disconnect();
  }, [ref, margin]);
  return near;
}
