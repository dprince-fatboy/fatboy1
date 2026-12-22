// Notifications this phone has received, kept at the top of the page until closed.

/** Also written by the service worker, in src/sw.ts. */
interface NewsItem { title: string; body: string; tag: string; at: number }

/** After this they're more confusing than useful. */
const KEEP_MS = 2 * 86_400_000;

export function mountNews(box: HTMLElement, base: string, ago: (ms: number) => string) {
  if (!("caches" in window) || !("serviceWorker" in navigator)) return;
  const address = `${location.origin}${base}/news`;
  const read = async (): Promise<NewsItem[]> => {
    const kept = await (await caches.open("news")).match(address);
    const list = (await kept?.json().catch(() => [])) as NewsItem[] | undefined;
    return (list ?? []).filter((n) => Date.now() - n.at < KEEP_MS);
  };

  async function close(gone: (n: NewsItem) => boolean) {
    // Read again, since another may have arrived meanwhile.
    const list = await read();
    await (await caches.open("news")).put(address, new Response(JSON.stringify(list.filter((n) => !gone(n)))));
    const reg = await navigator.serviceWorker.getRegistration(base);
    for (const n of (await reg?.getNotifications()) ?? []) if (list.some((x) => x.tag === n.tag && gone(x))) n.close();
    await show();
  }

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, props: Partial<HTMLElementTagNameMap[K]> = {}) =>
    Object.assign(document.createElement(tag), { textContent: text }, props);

  async function show() {
    const list = (await read()).sort((x, y) => y.at - x.at);
    box.replaceChildren(...list.map((n) => {
      const card = make("div", "", { className: "news" }), words = make("div", "");
      words.append(make("strong", n.title), make("p", n.body), make("small", ago(n.at)));
      const x = make("button", "✕", { type: "button", onclick: () => void close((o) => o.tag === n.tag && o.at === n.at) });
      x.setAttribute("aria-label", `Close: ${n.title}`);
      card.append(words, x);
      return card;
    }));
    const newest = list[0]?.at ?? 0;
    if (list.length > 1) box.append(make("button", "Close all", { type: "button", className: "all", onclick: () => void close((o) => o.at <= newest) }));
    box.hidden = !list.length;
  }

  const update = () => { if (!document.hidden) show().catch((e) => console.warn("News:", e)); };
  document.addEventListener("visibilitychange", update);
  navigator.serviceWorker.addEventListener("message", update);
  update();
}
