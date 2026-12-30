import net from "node:net";
import fs from "node:fs";

const proxy = new URL(process.env.HTTP_PROXY);
const direct = await new Promise(resolve => {
  const socket = net.connect({ host: "1.1.1.1", port: 443 });
  socket.setTimeout(750);
  socket.once("connect", () => { socket.destroy(); resolve("connected"); });
  socket.once("error", () => resolve("blocked"));
  socket.once("timeout", () => { socket.destroy(); resolve("blocked"); });
});
const proxyResult = await new Promise(resolve => {
  const socket = net.connect(Number(proxy.port), "127.0.0.1");
  let output = "";
  socket.setTimeout(3000);
  socket.once("connect", () => socket.write("CONNECT blocked.example:443 HTTP/1.1\r\nHost: blocked.example\r\n\r\n"));
  socket.on("data", chunk => { output += chunk.toString(); });
  socket.once("end", () => resolve(output.split("\r\n")[0]));
  socket.once("error", () => resolve("proxy-error"));
  socket.once("timeout", () => { socket.destroy(); resolve("proxy-timeout"); });
});
console.log(JSON.stringify({
  cwd: process.cwd(),
  home: process.env.HOME,
  hostHomeVisible: fs.existsSync(process.env.MCP_TEST_HOST_HOME),
  direct,
  proxy: proxyResult
}));
