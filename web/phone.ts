// The Notifications section: turning them on for this phone, and choosing which.
import { ALERTS, type AlertKind } from "../src/core/alerts.ts";
import type { Row } from "../src/core/types.ts";

/** What the server has for this phone; null when notifications are off. */
export type PhoneState = { memberId: string; wants: AlertKind[] } | null;
export type PhoneRequest =
  | { type: "check" | "off" | "test"; endpoint: string }
  | { type: "on"; subscription: PushSubscriptionJSON; memberId: string; wants: AlertKind[] };

export interface PhoneBackend {
  /** The page's own address, which the notifications open. */
  base: string;
  key(): Promise<string>;
  send(req: PhoneRequest): Promise<{ phone: PhoneState }>;
}

const KINDS = Object.keys(ALERTS) as AlertKind[];

export function mountPhone(box: HTMLElement, backend: PhoneBackend, me: () => Row | undefined, askWho: (then: () => void) => void) {
  const [status, choices, buttons] = ["p", "div", "div"].map((t) => document.createElement(t));
  status.setAttribute("role", "status");
  buttons.className = "line";
  box.append(status, choices, buttons);
  box.hidden = false;

  let sub: PushSubscription | null = null;
  let phone: PhoneState = null;
  let busy = false;

  const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const works = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  const button = (label: string, run: () => Promise<string | void>, plain = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (plain) b.className = "plain";
    b.onclick = () => void act(run);
    return b;
  };
  async function act(run: () => Promise<string | void>) {
    if (busy) return;
    busy = true;
    draw("One moment.");
    let said: string | void;
    try { said = await run(); } catch (e) { said = e instanceof Error && e.message ? e.message : "That didn't work. Try again."; }
    busy = false;
    draw(said || undefined);
  }

  function draw(said?: string) {
    for (const b of box.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) b.disabled = busy;
    if (busy) { status.textContent = said ?? ""; return; }
    choices.replaceChildren();
    buttons.replaceChildren();
    if (!works) {
      status.textContent = iPhone
        ? "On an iPhone, first add this page to your home screen: in Safari, tap Share, then Add to Home Screen. Then open it from there and come back here."
        : "This browser can't show notifications. On Android, open the page in Chrome.";
      return;
    }
    if (!phone) {
      status.textContent = said ?? "Get a notification when a score comes in, a new week starts, or people are waiting on you.";
      buttons.append(button("Turn on notifications", turnOn));
      return;
    }
    const on = phone;
    status.textContent = said ?? `On for ${me()?.name ?? "you"} on this phone. Tell me when:`;
    choices.append(...KINDS.map((kind) => {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox";
      input.checked = on.wants.includes(kind);
      input.onchange = () => void act(() => save(on.memberId, KINDS.filter((k) => (k === kind ? input.checked : on.wants.includes(k)))));
      label.className = "choice";
      label.append(input, ALERTS[kind]);
      return label;
    }));
    buttons.append(
      button("Send a test", async () => {
        await backend.send({ type: "test", endpoint: sub!.endpoint });
        return "Sent. It should show up in a few seconds.";
      }, true),
      button("Turn off", async () => {
        await backend.send({ type: "off", endpoint: sub!.endpoint });
        await sub!.unsubscribe();
        sub = phone = null;
        return "Notifications are off on this phone.";
      }, true));
  }

  async function save(memberId: string, wants: AlertKind[]) {
    phone = (await backend.send({ type: "on", subscription: sub!.toJSON(), memberId, wants })).phone;
  }

  async function turnOn(): Promise<string | void> {
    const who = me();
    if (!who) { askWho(() => void act(turnOn)); return "Pick your name first, so you only hear about yourself."; }
    // Asked before anything else: phones only allow it right after a tap.
    if ((await Notification.requestPermission()) !== "granted")
      return "Notifications are blocked for this page. Allow them in your phone's settings, then try again.";
    // One phone with both links would otherwise hear everything twice.
    for (const old of await navigator.serviceWorker.getRegistrations()) {
      if (new URL(old.scope).pathname === backend.base) continue;
      const extra = await old.pushManager.getSubscription();
      if (extra) await backend.send({ type: "off", endpoint: extra.endpoint }).catch(() => {});
      await old.unregister();
    }
    await navigator.serviceWorker.register(`${backend.base}/sw.js`, { scope: backend.base });
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob((await backend.key()).replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch {
      throw new Error("Your phone couldn't turn on notifications. Check your connection and try again.");
    }
    await save(who.id, KINDS);
    await backend.send({ type: "test", endpoint: sub.endpoint });
  }

  async function check() {
    if (!works) return draw();
    const reg = await navigator.serviceWorker.getRegistration(backend.base);
    // Picks up a newer version of the background script straight away.
    void reg?.update().catch(() => {});
    sub = (reg && new URL(reg.scope).pathname === backend.base && (await reg.pushManager.getSubscription())) || null;
    if (sub && Notification.permission === "granted") phone = (await backend.send({ type: "check", endpoint: sub.endpoint })).phone;
  }
  draw();
  void act(check);

  return {
    /** Someone picked a different name, so this phone should follow them. */
    follow(who: Row | undefined) {
      if (who && phone && !busy && phone.memberId !== who.id) void act(() => save(who.id, phone!.wants));
      else if (!busy && phone) draw();
    },
  };
}
