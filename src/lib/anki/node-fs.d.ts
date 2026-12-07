// Tests read the .apkg fixtures from disk; the app itself never imports Node modules.
declare module 'node:fs' {
  export function readFileSync(path: URL): Uint8Array<ArrayBuffer>;
}
