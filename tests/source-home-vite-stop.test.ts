import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";

it("keeps the renderer server available while the source-home starter handles SIGTERM", async () => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { createServer } from "vite";
    const server = await createServer({
      configFile: false,
      root: "src/renderer",
      logLevel: "silent",
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await server.listen();
    const { port } = server.httpServer.address();
    process.on("SIGTERM", async () => {
      try {
        const response = await fetch("http://127.0.0.1:" + port + "/");
        process.send({ status: response.status, html: (await response.text()).includes("<html") });
        await server.close();
        process.exit(0);
      } catch (error) {
        console.error(error);
        process.exit(1);
      }
    });
    process.send("ready");
  `,
    ],
    {
      cwd: process.cwd(),
      env: { ...process.env, NODE_ENV_ELECTRON_VITE: "development", CI: "true" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  let error = "";
  if (!child.stderr) {
    child.kill("SIGKILL");
    throw new Error("The renderer server has no error stream");
  }
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    error += text;
  });
  try {
    expect((await once(child, "message"))[0]).toBe("ready");
    const response = once(child, "message");
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const result = await Promise.race([
      response.then(([message]) => ({ message })),
      exited.then(([code, signal]) => ({ code, signal })),
    ]);
    expect(result, error).toEqual({ message: { status: 200, html: true } });
    expect((await exited)[0], error).toBe(0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
});
