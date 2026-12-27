import net from "node:net";

export function parseOptionalPort(value: string | undefined, name: string) {
  if (!value?.trim()) {
    return null;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid ${name}: ${value}`);
  }
  return port;
}

function isPortAvailable(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, host, () => {
      server.close(() => resolve(true));
    });
  });
}

function allocatePort(host: string) {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not resolve an available port.")));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

export async function resolvePort({ host, requestedPort, defaultPort, strictName }: {
  host: string;
  requestedPort: number | null;
  defaultPort: number | null;
  strictName: string;
}): Promise<number> {
  if (requestedPort !== null) {
    if (!(await isPortAvailable(host, requestedPort))) {
      throw new Error(`${strictName} ${requestedPort} is already in use.`);
    }
    return requestedPort;
  }

  if (defaultPort && (await isPortAvailable(host, defaultPort))) {
    return defaultPort;
  }

  return allocatePort(host);
}
