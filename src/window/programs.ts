import { spawn } from "node:child_process";

/**
 * Run `command` with `args`, giving it `input`, and resolve once it has ended well. Rejects with
 * what it printed as an error. The command is no shell line, so nothing in `args` has a meaning
 * of its own.
 */
export function run(command: string, args: string[], input: string | Buffer = ""): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(errors.trim() || `${command}: ${code}`));
      }
    });
    // A command that ends without reading its input is judged by how it ends.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Open a web address in the user's browser. */
export async function openAddress(url: string, platform = process.platform): Promise<void> {
  switch (platform) {
    case "darwin":
      return run("open", [url]);
    case "win32":
      return run("rundll32", ["url.dll,FileProtocolHandler", url]);
    default:
      return run("xdg-open", [url]);
  }
}

/** Put `text` on the clipboard. Resolves whether that worked. */
export async function copyText(text: string, platform = process.platform): Promise<boolean> {
  const commands: Partial<Record<NodeJS.Platform, [string, ...string[]][]>> = {
    darwin: [["pbcopy"]],
    win32: [["clip"]]
  };
  const others: [string, ...string[]][] = [["wl-copy"], ["xclip", "-selection", "clipboard"]];
  // `clip` takes text beyond ASCII only as UTF-16 that begins with its mark.
  const input = platform === "win32" ? Buffer.from(`\uFEFF${text}`, "utf16le") : text;
  for (const [command, ...args] of commands[platform] ?? others) {
    try {
      // eslint-disable-next-line no-await-in-loop -- The next one only if this one is not there.
      await run(command, args, input);
      return true;
    } catch {
      // Not installed, or not for this kind of desktop.
    }
  }
  return false;
}
