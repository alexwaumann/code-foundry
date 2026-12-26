import { useLayoutEffect, useRef, useState } from "react";
export function useWidth() {
    const ref = useRef(null);
    const [width, measure] = useState(0);
    useLayoutEffect(() => {
        const node = ref.current;
        const resize = () => measure(node.clientWidth);
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    return [ref, width];
}
