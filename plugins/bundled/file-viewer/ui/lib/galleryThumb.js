import { view } from "@cf/view";
import { ImageFailure, REFUSED_HINT, refused, THUMB_EDGE, thumbMime, thumbSize } from "./thumbs.js";
/**
 * ThumbStore's load: an image's thumbnail as an address for <img>. The file's address is the
 * daemon's, another origin than this page's, so a canvas that drew it would be tainted: the
 * bytes come by fetch, and the decode is of them. The full file and its full decode exist only
 * while this runs; what a tile keeps is at most THUMB_EDGE px on a side.
 */
export async function loadThumb(path, signal) {
    const stat = await view.read("file.stat", { path }, { signal });
    if (!stat.ok)
        throw refused(stat.code, stat.error) ? new ImageFailure(REFUSED_HINT) : new Error(stat.error);
    const info = stat.data;
    if (!info.exists)
        throw new ImageFailure("Not found");
    if (info.dir)
        throw new ImageFailure("A folder");
    if (info.media !== "image" || !info.url)
        throw new ImageFailure("Not an image");
    // An SVG has no pixels to hold and no size to trust: its own address shows it.
    if (info.mime === "image/svg+xml")
        return info.url;
    const response = await fetch(info.url, { signal });
    if (!response.ok)
        throw new Error(`${String(response.status)} ${response.statusText}`);
    return shrink(await response.blob(), info.mime ?? "");
}
/** Frees what loadThumb made: an object URL. A file's own address is not this page's to free. */
export function freeThumb(url) {
    if (url.startsWith("blob:"))
        URL.revokeObjectURL(url);
}
async function encode(canvas, mime) {
    return new Promise((resolve) => { canvas.toBlob(resolve, mime, 0.85); });
}
/** An object URL for the image at thumbnail size, or for the image itself when it is small in pixels already. What will not decode is an ImageFailure. */
async function shrink(bytes, mime) {
    const source = URL.createObjectURL(bytes);
    const img = new Image();
    img.src = source;
    try {
        await img.decode();
    }
    catch {
        URL.revokeObjectURL(source);
        throw new ImageFailure("Cannot decode");
    }
    const size = thumbSize(img.naturalWidth, img.naturalHeight, THUMB_EDGE);
    if (!size)
        return source;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    ctx?.drawImage(img, 0, 0, size.width, size.height);
    const blob = ctx ? await encode(canvas, thumbMime(mime || bytes.type)) : null;
    // The browser can let go of the decode now; a canvas it could not encode keeps the source.
    canvas.width = 0;
    if (!blob)
        return source;
    img.src = "";
    URL.revokeObjectURL(source);
    return URL.createObjectURL(blob);
}
