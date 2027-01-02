import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";

interface Item { id: string; status: string; speedMbps: number; progress: number }
interface QueueModule {
  queue: { items: Item[]; activeIds: string[]; activeById: Map<string, Item> };
  bindQueue(host: object): void;
  listenToQueue(): Promise<unknown>;
  deleteQueueItem(item: Item): Promise<void>;
}

const item = (id: string, status = "queued"): Item & { track: object } => ({ id, status, speedMbps: 0, progress: 0, track: { title: id, artist: "" } });

/** A queue whose engine events, clock and timers are in the hands of the test. */
async function load(host: object = {}) {
  let clock = 0;
  let timers: { at: number; run: () => void }[] = [];
  const handlers: ((event: unknown) => void)[] = [];
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  const window = {
    addEventListener() {}, clearTimeout() {},
    setTimeout: (run: () => void, ms = 0) => timers.push({ at: clock + ms, run }),
    __TAURI_INTERNALS__: {
      transformCallback: (handler: (event: unknown) => void) => handlers.push(handler) - 1,
      invoke: async (command: string, args: { event: string; handler: number }) => {
        if (command === "plugin:event|listen") listeners.set(args.event, handlers[args.handler]);
        return 1;
      },
    },
  };
  const mod = await loadModule<QueueModule>("src/queue.ts", () => null, { window, performance: { now: () => clock } });
  mod.bindQueue({ onProgress() {}, ...host });
  await mod.listenToQueue();
  const send = (jobId: string, stage: string, progress: number, speedMbps = 0) =>
    listeners.get("download-progress")!({ payload: { jobId, stage, progress, speedMbps } });
  const wait = (ms: number) => {
    const until = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) break;
      const next = timers.shift()!;
      clock = next.at;
      next.run();
    }
    clock = until;
  };
  const start = (...ids: string[]) => {
    const items = ids.map((id) => item(id));
    mod.queue.items.push(...items);
    mod.queue.activeIds = ids;
    for (const it of items) mod.queue.activeById.set(it.id, it);
    return items;
  };
  /** What the pill in the header adds up. */
  const total = () => mod.queue.items.filter((it) => it.status === "running").reduce((sum, it) => sum + it.speedMbps, 0);
  return { mod, send, wait, start, total };
}

test("a file that is downloaded and waits for a converter adds no speed", async () => {
  const { send, start, total } = await load();
  start("a", "b", "c");
  send("a", "downloading", 40, 12);
  send("b", "downloading", 79.2, 300);
  send("c", "downloading", 20, 5);
  assert.equal(total(), 317);
  send("b", "downloading", 80, 300);
  assert.equal(total(), 17);
  send("a", "converting", 85);
  assert.equal(total(), 5);
});

test("a speed without news is over, also when the last event of a download was dropped", async () => {
  const { send, wait, start, total } = await load();
  start("a", "b");
  send("a", "downloading", 79.2, 300);
  send("b", "downloading", 10, 4);
  for (let i = 0; i < 10; i++) {
    wait(500);
    send("b", "downloading", 10 + i, 4);
  }
  assert.equal(total(), 4);
  wait(3000);
  assert.equal(total(), 0);
});

test("a card goes only when the host has removed its file", async () => {
  const toasts: string[] = [];
  let answer: () => Promise<boolean> = async () => false;
  const { mod } = await load({ onDeleteItem: () => answer(), showToast: (text: string) => { toasts.push(text); } });
  const it = item("a", "done");
  mod.queue.items.push(it);
  await mod.deleteQueueItem(it);
  assert.equal(mod.queue.items.length, 1);
  answer = async () => { throw new Error("locked"); };
  await mod.deleteQueueItem(it);
  assert.equal(mod.queue.items.length, 1);
  assert.equal(toasts.length, 1);
  answer = async () => true;
  await mod.deleteQueueItem(it);
  assert.equal(mod.queue.items.length, 0);
});

interface FolderItem extends Item {
  outputDir: string; outputPath?: string; playlistTitle: string | null; createPlaylistSubfolder: boolean;
  source?: { url: string; reasons: string[]; confirmed: boolean }; stage?: string; track: object;
}
interface FullQueueModule {
  queue: { items: FolderItem[]; unresumed: FolderItem[]; batches: { id: string; title: string; outputDir: string }[]; paused: boolean; activeIds: string[]; activeById: Map<string, FolderItem> };
  bindQueue(host: object): void;
  restoreQueue(): Promise<void>;
  renameQueueFolder(oldDir: string, newDir: string): void;
  retryAll(): void;
  restoreNeedsCheck(itemId: string, source: object): boolean;
}

const inFolder = (id: string, more: Partial<FolderItem> = {}): FolderItem => ({
  ...item(id), outputDir: "C:\\Music", playlistTitle: null, createPlaylistSubfolder: false, ...more,
});

/** A queue that records what it asks of the engine. */
async function loadFull() {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const mod = await loadModule<FullQueueModule>("src/queue.ts", (command, args) => {
    calls.push({ command, args });
    return command === "load_queue" ? [null, null] : 1;
  });
  mod.bindQueue({ showToast() {}, onStart() {}, onIdle() {}, onFailed() {}, concurrency: () => 2 });
  return { mod, calls };
}

const settle = () => new Promise((done) => setTimeout(done, 20));

test("the queue follows a renamed collection folder and saves the full list", async () => {
  const { mod, calls } = await loadFull();
  await mod.restoreQueue();
  mod.queue.items.push(
    inFolder("a", { playlistTitle: "Old: Mix", createPlaylistSubfolder: true }),
    inFolder("b", { outputDir: "c:/music/Old_ Mix", status: "done", outputPath: "C:\\Music\\Old_ Mix\\b.mp3" }),
    inFolder("c", { playlistTitle: "Old: Mix" }), // no folder of its own: the title is only a tag
    inFolder("d", { outputDir: "C:\\Music\\Old_ Mix 2" }),
  );
  mod.queue.unresumed.push(inFolder("e", { playlistTitle: "Old: Mix", createPlaylistSubfolder: true }));
  mod.queue.batches.push({ id: "batch-1", title: "Old: Mix", outputDir: "C:\\Music" });
  mod.queue.items[0].status = "error";
  (mod.queue.items[0] as FolderItem & { batchId: string }).batchId = "batch-1";

  mod.renameQueueFolder("C:\\Music\\Old_ Mix", "C:\\Music\\New");
  await settle();

  const [a, b, c, d] = mod.queue.items;
  assert.equal(a.playlistTitle, "New");
  assert.equal(mod.queue.unresumed[0].playlistTitle, "New");
  assert.equal(b.outputDir, "C:\\Music\\New");
  assert.equal(b.outputPath, "C:\\Music\\New\\b.mp3");
  assert.equal(c.playlistTitle, "Old: Mix");
  assert.equal(d.outputDir, "C:\\Music\\Old_ Mix 2");
  assert.equal(mod.queue.batches[0].title, "New");
  const saved = calls.filter((call) => call.command === "save_queue").at(-1)!;
  assert.match(String(saved.args.base), /"playlistTitle":"New"/);
});

test("Retry all on a paused queue ends the pause and starts downloading", async () => {
  const { mod, calls } = await loadFull();
  mod.queue.paused = true;
  mod.queue.items.push(inFolder("a", { status: "error" }), inFolder("b", { status: "canceled" }));
  mod.retryAll();
  await settle();
  assert.equal(mod.queue.paused, false);
  assert.deepEqual(calls.find((call) => call.command === "set_queue_paused")?.args, { paused: false });
  assert.ok(calls.some((call) => call.command === "start_download"));
});

test("an undone Replace puts the track back to be checked", async () => {
  const { mod } = await loadFull();
  const before = { url: "u1", reasons: ["live version"], confirmed: false };
  mod.queue.items.push(inFolder("a", { status: "done", source: { url: "u2", reasons: [], confirmed: true } }));
  assert.equal(mod.restoreNeedsCheck("a", before), true);
  assert.deepEqual(mod.queue.items[0].source, before);
  assert.equal(mod.restoreNeedsCheck("gone", before), false);
});

test("a running card knows whether it downloads or converts", async () => {
  const { send, start, mod } = await load();
  const [a] = start("a") as (Item & { stage?: string })[];
  send("a", "downloading", 20, 3);
  assert.equal(a.stage, "downloading");
  send("a", "converting", 88);
  assert.equal(a.stage, "converting");
  assert.equal(mod.queue.items[0].speedMbps, 0);
});
