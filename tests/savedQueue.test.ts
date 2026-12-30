import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";

const item = (id: string, status = "queued") => ({ id, status, track: { title: id, artist: "" }, progress: 0, speedMbps: 0 });
const saved = JSON.stringify({ stamp: "s1", batches: [], covers: [], items: [item("bg-4"), item("bg-7"), item("bg-9")] });
const state = JSON.stringify({ stamp: "s1", gone: ["bg-7"], status: { "bg-9": { status: "error", error: "x" } }, batches: [] });

interface QueueModule {
  queue: { items: { id: string }[]; unresumed: { id: string }[]; seq: number };
  restoreQueue(): Promise<void>;
}

async function restore(before: { id: string }[] = []) {
  const saves: { base: string | null; state: string }[] = [];
  const mod = await loadModule<QueueModule>("src/queue.ts", (command, args) => {
    if (command === "load_queue") return [saved, state];
    if (command === "save_queue") saves.push(args as (typeof saves)[number]);
    return 1;
  });
  mod.queue.items.push(...before);
  await mod.restoreQueue();
  await new Promise((done) => setTimeout(done, 20));
  return { queue: mod.queue, saves };
}

test("a restored queue keeps its ids and is not written to the disk again", async () => {
  const { queue, saves } = await restore();
  assert.deepEqual(queue.unresumed.map((it) => it.id), ["bg-4"]);
  assert.deepEqual(queue.items.map((it) => it.id), ["bg-9"]);
  assert.equal(queue.seq, 10);
  assert.deepEqual(saves, []);
});

test("a restored item gives way when its id was taken before the queue was read", async () => {
  const { queue, saves } = await restore([item("bg-4")]);
  const ids = [...queue.unresumed, ...queue.items].map((it) => it.id);
  assert.deepEqual(ids, ["bg-10", "bg-9", "bg-4"]);
  assert.equal(saves.length, 1);
  assert.ok(saves[0].base);
});
