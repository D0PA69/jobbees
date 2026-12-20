declare module 'bun:sqlite' {
  export class Statement<ReturnType = unknown> {
    get(...params: unknown[]): ReturnType | null;
    all(...params: unknown[]): ReturnType[];
    run(...params: unknown[]): { changes: number; lastInsertRowid: number };
  }

  export class Database {
    constructor(filename?: string, options?: { create?: boolean; readonly?: boolean });
    exec(sql: string): void;
    query<ReturnType = unknown>(sql: string): Statement<ReturnType>;
    transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
    close(): void;
  }
}

declare module 'bun:test' {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>, timeout?: number): void;
  export function beforeAll(fn: () => void | Promise<void>, timeout?: number): void;
  export function afterAll(fn: () => void | Promise<void>, timeout?: number): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function expect(value: unknown, customMessage?: string): {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toContain(item: unknown): void;
    toMatch(re: RegExp): void;
    toBeGreaterThan(n: number): void;
    toBeGreaterThanOrEqual(n: number): void;
    toBeLessThan(n: number): void;
    toBeLessThanOrEqual(n: number): void;
    toHaveLength(n: number): void;
    not: {
      toBe(expected: unknown): void;
      toContain(item: unknown): void;
      toBeNull(): void;
      toBeUndefined(): void;
      toMatch(re: RegExp): void;
    };
  };
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Buffer;
  export function createHash(algorithm: string): {
    update(data: string | Buffer, encoding?: string): { digest(encoding?: string): any };
  };
  export function scrypt(
    password: string | Buffer,
    salt: string | Buffer,
    keylen: number,
    options: { N?: number; r?: number; p?: number; maxmem?: number },
    callback: (err: Error | null, derivedKey: Buffer) => void
  ): void;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare module 'node:fs' {
  export interface DirentEntry {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function existsSync(path: string): boolean;
  export function statSync(path: string): { isDirectory(): boolean };
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: Uint8Array | string): void;
  export function unlinkSync(path: string): void;
  export function readdirSync(path: string, options: { withFileTypes: true }): DirentEntry[];
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:path' {
  export function dirname(p: string): string;
  export function extname(p: string): string;
  export function basename(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare const process: {
  env: Record<string, string | undefined>;
  argv: string[];
  cwd(): string;
  exit(code?: number): never;
  on(event: string, listener: () => void): void;
};

declare const Bun: {
  serve(options: {
    port: number;
    hostname?: string;
    fetch(req: Request): Response | Promise<Response>;
  }): { port: number; hostname: string; stop(closeActive?: boolean): void };
  file(path: string): Blob;
  sleep(ms: number): Promise<void>;
  spawn(cmd: string[], opts?: Record<string, unknown>): { kill(): void; exited: Promise<number> };
};
