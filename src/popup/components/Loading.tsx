import { useEffect, useState } from 'react';

/**
 * Short enough to feel immediate, long enough that a fast refetch does not flash
 * a spinner.
 */
const APPEAR_DELAY_MS = 25;

export function Loading() {
    const [isVisible, setIsVisible] = useState(false);

    function showAfterDelay() {
        const timer = setTimeout(() => setIsVisible(true), APPEAR_DELAY_MS);

        return () => clearTimeout(timer);
    }

    useEffect(showAfterDelay, []);

    if (!isVisible) {
        return null;
    }

    return (
        <div
            className="flex items-center justify-center gap-1 py-16 h-full"
            role="status"
        >
            <span className="sr-only">Loading</span>
            {[0, 150, 300].map((staggerMs) => (
                <span
                    key={staggerMs}
                    aria-hidden
                    className="size-2 rounded-full bg-foreground motion-safe:animate-dot"
                    style={{ animationDelay: `${staggerMs}ms` }}
                />
            ))}
        </div>
    );
}
