import { useEffect, useState } from "react";
/** The time, for an age that goes on while the page is open. */
export function useNow() {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const tick = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(tick);
    }, []);
    return now;
}
