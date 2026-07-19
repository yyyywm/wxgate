import type http from "node:http";

export async function withListeningServer(
  server: http.Server,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server has no address");
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
  }
}
