import "@testing-library/jest-dom";

// jsdom has no matchMedia. Tests start on a wide screen and narrow it by
// replacing this.
window.matchMedia ??= ((query: string) => ({
  matches: true,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;
