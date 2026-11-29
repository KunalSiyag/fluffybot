/**
 * Brings the window back to a server it left for the local one because that server stopped answering, once it answers
 * again: until then the person would see the local server's bots and models without noticing.
 */
export function createRemoteReturn({
  stillLocal,
  originOf,
  probe,
  back,
  intervalMs = 30_000,
  giveUpMs = 24 * 60 * 60_000,
  now = Date.now,
  every = setInterval,
  cancel = clearInterval,
}) {
  let timer = null;
  let watching = null;
  let checking = false;

  const stop = () => {
    if (timer) cancel(timer);
    timer = null;
    watching = null;
  };

  const check = async () => {
    if (!watching || checking) return;
    if (!stillLocal() || now() - watching.since > giveUpMs) return stop();
    const origin = originOf(watching.id);
    if (!origin) return stop();
    checking = true;
    try {
      if (!(await probe(origin)) || !watching || !stillLocal()) return;
      const id = watching.id;
      stop();
      await back(id);
    } finally {
      checking = false;
    }
  };

  return {
    /** Watches `remote` ({ id }) from now on, replacing any server watched before. */
    start(remote) {
      stop();
      watching = { id: remote.id, since: now() };
      timer = every(() => void check(), intervalMs);
      timer?.unref?.();
    },
    stop,
    check,
    watching: () => watching?.id ?? null,
  };
}
