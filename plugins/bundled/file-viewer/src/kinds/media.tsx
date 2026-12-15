import { useState } from "react";
import { FileVideo } from "@cf/icons";
import { State } from "../states.js";
import type { BodyProps, Kind } from "./kind.js";

function Player({ file, content, onBroken }: BodyProps) {
  const [failed, setFailed] = useState("");
  if (failed === content.url) return <State icon={FileVideo} title="This format cannot be played here" detail={file.path} />;
  const props = { src: content.url, controls: true, onError: () => { setFailed(content.url); onBroken(); } };
  return <div className="player">{file.media === "video" ? <video {...props} /> : <audio {...props} />}</div>;
}

export const video: Kind = { id: "video", read: "address", shows: (file) => file.media === "video", fills: true, Body: Player };
export const audio: Kind = { ...video, id: "audio", shows: (file) => file.media === "audio" };
