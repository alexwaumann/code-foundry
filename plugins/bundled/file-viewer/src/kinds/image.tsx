import { endsIn, type BodyProps, type Kind } from "./kind.js";

function Picture({ file, content, onDetails, onBroken }: BodyProps) {
  return <div className="picture"><img src={content.url} alt={file.path} onError={onBroken}
    onLoad={({ currentTarget: img }) => onDetails(`${img.naturalWidth} × ${img.naturalHeight}`)} /></div>;
}

export const image: Kind = { id: "image", read: "address", shows: (file) => file.media === "image", fills: true, Body: Picture };
export const svg: Kind = { ...image, id: "svg", shows: endsIn("svg"), look: "Image", language: "xml" };
