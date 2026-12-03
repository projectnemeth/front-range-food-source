// AbortSignal.timeout is missing before Safari 16 (iPadOS 15 and older), where calling it
// throws a TypeError and leaves the screen stuck. Fall back to an AbortController.
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(
    () => controller.abort(new DOMException("Timed out", "TimeoutError")),
    ms,
  );
  return controller.signal;
}
