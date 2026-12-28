export const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
