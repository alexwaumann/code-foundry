import { jsx as _jsx } from "react/jsx-runtime";
import { useState } from "react";
import { FileVideo } from "@cf/icons";
import { State } from "../states.js";
function Player({ file, content, onBroken }) {
    const [failed, setFailed] = useState("");
    if (failed === content.url)
        return _jsx(State, { icon: FileVideo, title: "This format cannot be played here", detail: file.path });
    const props = { src: content.url, controls: true, onError: () => { setFailed(content.url); onBroken(); } };
    return _jsx("div", { className: "player", children: file.media === "video" ? _jsx("video", { ...props }) : _jsx("audio", { ...props }) });
}
export const video = { id: "video", read: "address", shows: (file) => file.media === "video", fills: true, Body: Player };
export const audio = { ...video, id: "audio", shows: (file) => file.media === "audio" };
