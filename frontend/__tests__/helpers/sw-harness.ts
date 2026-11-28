import vm from 'node:vm';

export type FetchResult = Response | 'passthrough';
type Handler = (event: unknown) => void;

export interface ServiceWorkerHarness {
  dispatchFetch(request: Request): Promise<FetchResult>;
  dispatchInstall(): Promise<void>;
  dispatchActivate(): Promise<void>;
  dispatchMessage(data: unknown): void;
  caches: FakeCaches;
  fetchMock: { calls: Request[]; impl: (req: Request) => Promise<Response> };
  skipWaitingCalls: number;
  claimCalls: number;
}

type Fetcher = (input: Request | string) => Promise<Response>;

class FakeCache {
  constructor(private fetcher: Fetcher) {}
  store = new Map<string, Response>();
  private key(r: Request | string) {
    return typeof r === 'string' ? new URL(r, 'https://x.invalid').pathname + new URL(r, 'https://x.invalid').search : new URL(r.url).pathname + new URL(r.url).search;
  }
  async match(r: Request | string) {
    return this.store.get(this.key(r))?.clone();
  }
  async put(r: Request | string, res: Response) {
    this.store.set(this.key(r), res);
  }
  // Mirrors Cache.addAll: fetch everything, reject (storing nothing) if any response is not ok.
  async addAll(rs: string[]) {
    const responses = await Promise.all(rs.map((r) => this.fetcher(r)));
    const bad = responses.find((res) => !res.ok);
    if (bad) throw new TypeError(`addAll: bad response status ${bad.status}`);
    rs.forEach((r, i) => this.store.set(this.key(r), responses[i]));
  }
}

export class FakeCaches {
  caches = new Map<string, FakeCache>();
  constructor(private fetcher: Fetcher) {}
  async open(name: string) {
    let c = this.caches.get(name);
    if (!c) {
      c = new FakeCache(this.fetcher);
      this.caches.set(name, c);
    }
    return c;
  }
  async match(r: Request | string) {
    for (const c of this.caches.values()) {
      const m = await c.match(r);
      if (m) return m;
    }
    return undefined;
  }
  async keys() {
    return [...this.caches.keys()];
  }
  async delete(name: string) {
    return this.caches.delete(name);
  }
}

export function loadServiceWorker(
  source: string,
  { origin }: { origin: string },
): ServiceWorkerHarness {
  const handlers: Record<string, Handler[]> = {};
  const caches = new FakeCaches((input) => fetchStub(input));
  const harness = {
    caches,
    fetchMock: {
      calls: [] as Request[],
      impl: async (_req: Request): Promise<Response> => new Response('network'),
    },
    skipWaitingCalls: 0,
    claimCalls: 0,
  } as unknown as ServiceWorkerHarness;

  const self = {
    location: new URL(origin),
    addEventListener: (type: string, fn: Handler) => {
      (handlers[type] ??= []).push(fn);
    },
    skipWaiting: () => {
      harness.skipWaitingCalls++;
      return Promise.resolve();
    },
    clients: {
      claim: () => {
        harness.claimCalls++;
        return Promise.resolve();
      },
    },
  };
  const fetchStub: Fetcher = async (input) => {
    const req = typeof input === 'string' ? new Request(new URL(input, origin)) : input;
    harness.fetchMock.calls.push(req);
    return harness.fetchMock.impl(req);
  };

  const context = vm.createContext({
    self,
    caches,
    fetch: fetchStub,
    URL,
    Request,
    Response,
    Promise,
    console,
  });
  vm.runInContext(source, context);

  async function lifecycle(type: string) {
    const waits: Promise<unknown>[] = [];
    for (const h of handlers[type] ?? []) {
      h({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    await Promise.all(waits);
  }

  harness.dispatchInstall = () => lifecycle('install');
  harness.dispatchActivate = () => lifecycle('activate');
  harness.dispatchMessage = (data) => {
    for (const h of handlers.message ?? []) h({ data });
  };
  harness.dispatchFetch = async (request) => {
    let responded: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    for (const h of handlers.fetch ?? []) {
      h({
        request,
        respondWith: (p: Promise<Response> | Response) => {
          responded = Promise.resolve(p);
        },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
    }
    if (!responded) return 'passthrough';
    const res = await responded;
    await Promise.all(waits);
    return res;
  };
  return harness;
}
