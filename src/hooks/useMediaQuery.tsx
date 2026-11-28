import { useEffect, useState } from "react";

/**
 * Wide enough for the side panel to sit beside the conversation. Below it the
 * panel covers the conversation (`lg:` in the layout's grid columns).
 */
export const WIDE_LAYOUT = "(min-width: 1024px)";

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    setMatches(media.matches);

    const listener = (e: MediaQueryListEvent) => setMatches(e.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [query]);

  return matches;
}
