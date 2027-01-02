import { spawn } from 'node:child_process';

/** Opens a file with the program the system chooses for it. Never throws. */
export function openFile(path: string): void {
  // No shell on any system, so nothing in the path is read as a command. explorer.exe opens a file as a double click does.
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [path], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // no program to open it: the path was printed
  }
}

/** Opens a web address in the person's browser. Never throws: the caller prints the address too. */
export function openInBrowser(url: string): void {
  // explorer.exe loses an address with a query, so Windows asks its protocol handler. No shell on any system.
  const [cmd, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] as const : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]] as const;
  try {
    const child = spawn(cmd, [...args], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // no program to open it: the address was printed
  }
}

/** Whether a person can be shown a browser here: a terminal, and not a CI run. */
export function canOpen(tty: boolean, env: NodeJS.ProcessEnv): boolean {
  return tty && !(env.CI !== undefined && env.CI !== '' && env.CI !== 'false' && env.CI !== '0');
}
