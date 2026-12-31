/** Runs modules of the window in Node: every element is a stand-in that takes any call, and `invoke` is answered by the test. Every call loads a fresh copy. */
import { buildSync } from "esbuild";

type Answer = (command: string, args: Record<string, unknown>) => unknown;

function standIn(): unknown {
  const own = new Map<PropertyKey, unknown>();
  return new Proxy(function () {}, {
    get: (_, key) => {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return () => [][Symbol.iterator]();
      if (key === "then") return undefined;
      if (!own.has(key)) own.set(key, standIn());
      return own.get(key);
    },
    set: (_, key, value) => { own.set(key, value); return true; },
    apply: () => standIn(),
  });
}

let loaded = 0;

/** `globals` replace the stand-ins, for a module that needs a real answer from the page. */
export async function loadModule<T>(entry: string, answer: Answer, globals: Record<string, unknown> = {}): Promise<T> {
  const { outputFiles } = buildSync({ entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "browser", logLevel: "error" });
  const window = {
    addEventListener() {}, setTimeout, clearTimeout,
    __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => answer(command, args), transformCallback: () => 1, convertFileSrc: (path: string, scheme: string) => `http://${scheme}.localhost/${path}` },
  };
  Object.assign(globalThis, { window, document: standIn(), localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, ...globals });
  return await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}#${++loaded}`) as T;
}
