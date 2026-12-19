export function showWarningsOn(show: (text: string) => void): () => void {
  const before = process.listeners("warning"), shown = new Set<string>();
  const onScreen = (warning: Error): void => {
    if (shown.has(warning.message)) return;
    shown.add(warning.message);
    show(warning.message);
  };
  process.removeAllListeners("warning");
  process.on("warning", onScreen);
  return () => {
    process.off("warning", onScreen);
    for (const listener of before) process.on("warning", listener);
  };
}
